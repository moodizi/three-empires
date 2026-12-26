"""Build the renderer-ready map data in web/data/ from the authored data (definitions, ownership, trade, Natural Earth layers).

Outputs (all plain data, usable by any front-end, not just the browser):
  ids.bin       hi-res province raster, run-length encoded. u16 pairs (value, run). value 0 = sea, 0x8000 = land outside current scope, else province id.
  borders.json  smoothed province-to-province border polylines (map units), each tagged with the two ids it separates.
  basemap.json  coast (land rings), lakes, rivers, terrain-region polygons in map units.
  map.json      projection, raster meta, provinces, countries, ownership, regions.
  trade.json    candidate trade graph + placeholder demands.
Map units = pixels of the 1x authoring raster (x = (lon-LON_MIN)*PPD*KX, y = (LAT_MAX-lat)*PPD). The hi-res raster is SCALE x that.
Run:  python3 -I tools/build_web_data.py
"""
import json, os, sys, struct, collections
import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as ndi
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "geo"))
import project as P
import raster as R

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
OUT = os.path.join(ROOT, "web", "data")
SCALE = 2
OUTLAND = 0x8000
os.makedirs(OUT, exist_ok=True)
def jload(p): return json.load(open(os.path.join(ROOT, p)))
def jdump(name, obj):
    with open(os.path.join(OUT, name), "w") as f: json.dump(obj, f, separators=(",", ":"), ensure_ascii=False)

# ---------- 1. hi-res smoothed label raster ----------
ids1 = np.array(Image.open(os.path.join(ROOT, "data/provinces/province_ids.png")).convert("RGB")).astype(np.int32)
A1 = ids1[..., 0] * 256 + ids1[..., 1]
assert A1.shape == (P.H, P.W)
land1 = R.land_mask()
L1 = A1.copy(); L1[(A1 == 0) & land1] = OUTLAND       # 0 = sea
W2, H2 = P.W * SCALE, P.H * SCALE

def land_hi():
    """Vector land at SCALE x, minus large natural lakes (same rule as the 1x build)."""
    def draw(items_rings_list):
        m = Image.new("L", (W2, H2), 0); d = ImageDraw.Draw(m)
        return m, d
    def poly(mask_img, rings, fill_outer=255):
        d = ImageDraw.Draw(mask_img)
        for i, r in enumerate(rings):
            d.polygon([(x * SCALE, y * SCALE) for x, y in (P.px(*p) for p in r)], fill=fill_outer if i == 0 else 0)
    # draw each polygon into a temp image then OR, so overlapping polygons (island over mainland) never erase each other
    land = np.zeros((H2, W2), bool)
    for it in R.items("land"):
        pts = [[(x * SCALE, y * SCALE) for x, y in (P.px(*p) for p in r)] for r in it["rings"]]
        xs = [x for r in pts for x, _ in r]; ys = [y for r in pts for _, y in r]
        x0, y0 = max(0, int(min(xs)) - 1), max(0, int(min(ys)) - 1); x1, y1 = min(W2, int(max(xs)) + 2), min(H2, int(max(ys)) + 2)
        if x1 <= x0 or y1 <= y0: continue
        im = Image.new("L", (x1 - x0, y1 - y0), 0); d = ImageDraw.Draw(im)
        for i, r in enumerate(pts): d.polygon([(x - x0, y - y0) for x, y in r], fill=255 if i == 0 else 0)
        land[y0:y1, x0:x1] |= np.array(im) > 0
    for it in R.items("lakes"):
        if it.get("reservoir"): continue
        r = it["rings"][0]; xs = [p[0] for p in r]; ys = [p[1] for p in r]
        if (max(xs) - min(xs)) * (max(ys) - min(ys)) < 0.15: continue
        pts = [(x * SCALE, y * SCALE) for x, y in (P.px(*p) for p in r)]
        px_ = [p[0] for p in pts]; py_ = [p[1] for p in pts]
        x0, y0 = max(0, int(min(px_)) - 1), max(0, int(min(py_)) - 1); x1, y1 = min(W2, int(max(px_)) + 2), min(H2, int(max(py_)) + 2)
        if x1 <= x0 or y1 <= y0: continue
        im = Image.new("L", (x1 - x0, y1 - y0), 0); ImageDraw.Draw(im).polygon([(x - x0, y - y0) for x, y in pts], fill=255)
        land[y0:y1, x0:x1] &= ~(np.array(im) > 0)
    return land

M2 = land_hi()
labels = [int(v) for v in np.unique(L1) if v != 0]
best = np.full((H2, W2), -1.0, np.float32); lab = np.zeros((H2, W2), np.int32)
for p in labels:
    ys, xs = np.nonzero(L1 == p)
    pad = 5
    y0, y1 = max(0, ys.min() - pad), min(P.H, ys.max() + 1 + pad); x0, x1 = max(0, xs.min() - pad), min(P.W, xs.max() + 1 + pad)
    ind = ndi.gaussian_filter((L1[y0:y1, x0:x1] == p).astype(np.float32), 0.9)
    # upsample so that hi-res pixel centres sample the 1x field at the matching position
    hy = (np.arange((y1 - y0) * SCALE) + 0.5) / SCALE - 0.5; hx = (np.arange((x1 - x0) * SCALE) + 0.5) / SCALE - 0.5
    gy, gx = np.meshgrid(hy, hx, indexing="ij")
    up = ndi.map_coordinates(ind, [gy, gx], order=1, mode="nearest")
    sl = (slice(y0 * SCALE, y1 * SCALE), slice(x0 * SCALE, x1 * SCALE))
    better = up > best[sl]
    best[sl] = np.where(better, up, best[sl]); lab[sl] = np.where(better, p, lab[sl])
hi = np.where(M2 & (best > 0.02), lab, 0)
gap = M2 & (hi == 0)                                   # hi-res land that no label reached: take nearest label within 4 px else out-of-scope
if gap.any():
    d, (iy, ix) = ndi.distance_transform_edt(hi == 0, return_indices=True)
    near = hi[iy, ix]
    hi = np.where(gap & (d <= 4) & (near != 0), near, hi)
    hi = np.where(M2 & (hi == 0), OUTLAND, hi)
hi = hi.astype(np.uint16)
present = set(int(v) for v in np.unique(hi)) - {0, OUTLAND}
missing = [p for p in labels if p != OUTLAND and p not in present]
assert not missing, f"provinces lost in hi-res raster: {missing}"

def rle(a):
    flat = a.ravel(); change = np.flatnonzero(np.diff(flat)) + 1
    starts = np.concatenate([[0], change]); ends = np.concatenate([change, [flat.size]])
    out = bytearray()
    for s, e in zip(starts, ends):
        v = int(flat[s]); n = int(e - s)
        while n > 0:
            k = min(n, 65535); out += struct.pack("<HH", v, k); n -= k
    return bytes(out)
data = rle(hi)
open(os.path.join(OUT, "ids.bin"), "wb").write(data)
print(f"ids.bin {len(data)/1024:.0f} KB, raster {W2}x{H2}, {len(present)} provinces present")

# ---------- 2. borders (traced on the hi-res raster, simplified and smoothed) ----------
def dp(pts, tol):
    n = len(pts)
    if n < 3: return pts
    keep = np.zeros(n, bool); keep[0] = keep[-1] = True; stack = [(0, n - 1)]
    arr = np.array(pts, float)
    while stack:
        i, j = stack.pop()
        if j <= i + 1: continue
        a, b = arr[i], arr[j]; seg = b - a; L = np.hypot(*seg)
        seg_pts = arr[i + 1:j]
        d = np.hypot(*(seg_pts - a).T) if L == 0 else np.abs(seg[0] * (seg_pts[:, 1] - a[1]) - seg[1] * (seg_pts[:, 0] - a[0])) / L
        k = int(np.argmax(d))
        if d[k] > tol: keep[i + 1 + k] = True; stack += [(i, i + 1 + k), (i + 1 + k, j)]
    return [tuple(p) for p in arr[keep]]
def chaikin(pts, it=2, closed=False):
    for _ in range(it):
        if len(pts) < 3: return pts
        out = [] if closed else [pts[0]]
        rng = range(len(pts)) if closed else range(len(pts) - 1)
        for i in rng:
            p, q = pts[i], pts[(i + 1) % len(pts)]
            out.append((0.75 * p[0] + 0.25 * q[0], 0.75 * p[1] + 0.25 * q[1])); out.append((0.25 * p[0] + 0.75 * q[0], 0.25 * p[1] + 0.75 * q[1]))
        if not closed: out.append(pts[-1])
        pts = out
    return pts

H, W = hi.shape; Hi = hi.astype(np.int32)
segs = collections.defaultdict(list)       # (lo,hi) -> list of ((x0,y0),(x1,y1)) lattice segments
a, b = Hi[:, :-1], Hi[:, 1:]
ys, xs = np.nonzero(a != b)
for y, x in zip(ys, xs):
    p, q = int(a[y, x]), int(b[y, x])
    if (p == 0 and q == OUTLAND) or (q == 0 and p == OUTLAND): continue
    segs[(min(p, q), max(p, q))].append(((x + 1, y), (x + 1, y + 1)))
a, b = Hi[:-1, :], Hi[1:, :]
ys, xs = np.nonzero(a != b)
for y, x in zip(ys, xs):
    p, q = int(a[y, x]), int(b[y, x])
    if (p == 0 and q == OUTLAND) or (q == 0 and p == OUTLAND): continue
    segs[(min(p, q), max(p, q))].append(((x, y + 1), (x + 1, y + 1)))
borders = []
for (p, q), sl in segs.items():
    adj = collections.defaultdict(list)
    for u, v in sl: adj[u].append(v); adj[v].append(u)
    used = set()
    def walk(start):
        chain = [start]; cur = start; prev = None
        while True:
            nxt = None
            for w in adj[cur]:
                key = (min(cur, w), max(cur, w))
                if key not in used: used.add(key); nxt = w; break
            if nxt is None: break
            chain.append(nxt); prev, cur = cur, nxt
            if len(adj[cur]) != 2: break
        return chain
    for v in [v for v in adj if len(adj[v]) != 2]:
        while any((min(v, w), max(v, w)) not in used for w in adj[v]): borders.append((p, q, walk(v)))
    for v in list(adj):
        while any((min(v, w), max(v, w)) not in used for w in adj[v]): borders.append((p, q, walk(v)))
out_b = []; npts = 0
for p, q, ch in borders:
    closed = ch[0] == ch[-1] and len(ch) > 3
    pts = dp(ch, 0.7); pts = chaikin(pts, 2, closed)
    flat = []
    for x, y in pts: flat += [round(x / SCALE, 1), round(y / SCALE, 1)]
    npts += len(pts)
    # tags: b = other province id; b = 0 -> frontier with out-of-scope land; b = -1 -> coast (sea)
    if p == 0: out_b.append({"a": q, "b": -1, "pts": flat})
    elif q == OUTLAND: out_b.append({"a": p, "b": 0, "pts": flat})
    else: out_b.append({"a": p, "b": q, "pts": flat})
jdump("borders.json", {"format": "three-empires-borders", "version": 1, "units": "map units", "borders": out_b})
print(f"borders.json: {len(out_b)} polylines, {npts} points")

# ---------- 3. basemap vectors ----------
def u(pt): x, y = P.px(*pt); return [round(x, 1), round(y, 1)]
def flatten(r): return [c for p in r for c in u(p)]
land = [[flatten(r) for r in it["rings"]] for it in R.items("land")]
lakes = [{"rings": [flatten(it["rings"][0])], "reservoir": bool(it.get("reservoir")), "name": it.get("name") or ""} for it in R.items("lakes")]
lakes = [l for l in lakes if not l["reservoir"]]
rivers = [{"pts": flatten(it["pts"]), "rank": it.get("scalerank") or 9, "name": it.get("name") or ""} for it in R.items("rivers") if (it.get("scalerank") or 99) <= 8]
relief = {"desert": [], "mountain": [], "plateau": []}
for it in R.items("regions"):
    c = (it.get("featurecla") or "").lower()
    k = "desert" if "desert" in c else "mountain" if ("range" in c or "mtn" in c) else "plateau" if "plateau" in c else None
    if k: relief[k].append([flatten(r) for r in it["rings"]])
jdump("basemap.json", {"format": "three-empires-basemap", "version": 1, "units": "map units", "source": "Natural Earth 1:10m (modern geography, reference only)",
                       "land": land, "lakes": lakes, "rivers": rivers, "relief": relief})
print("basemap:", len(land), "land polys,", len(lakes), "lakes,", len(rivers), "rivers,", {k: len(v) for k, v in relief.items()})

# ---------- 4. map.json ----------
REGIONS = {"EUR": "Europe", "BYZ": "Byzantine core", "IND": "India and Ceylon", "LEV": "Levant, Egypt, Nile and Red Sea Africa", "CAS": "Central Asia",
           "CHN": "China", "KOR": "Korea", "IRN": "Iran", "ARB": "Arabia", "MAG": "Maghreb and Libya", "MES": "Mesopotamia", "CAU": "Caucasus",
           "PON": "Pontic steppe", "STE": "Mongolian and Manchurian steppe", "TIB": "Tibet", "SEA": "Southeast Asia fringe"}
defs = jload("data/provinces/definitions.json")["provinces"]; geo = jload("data/provinces/geometry.json")["provinces"]
countries = jload("data/countries.json")["countries"]; own = jload("data/scenarios/610/ownership.json")["ownership"]
lab_pt = {}
for p in present:
    ys, xs = np.nonzero(hi == p); pad = 2
    y0, y1, x0, x1 = max(0, ys.min() - pad), min(H2, ys.max() + 1 + pad), max(0, xs.min() - pad), min(W2, xs.max() + 1 + pad)
    m = np.pad(hi[y0:y1, x0:x1] == p, 1); dist = ndi.distance_transform_edt(m)[1:-1, 1:-1]
    iy, ix = np.unravel_index(int(np.argmax(dist)), dist.shape)
    lab_pt[p] = ([round((x0 + ix + 0.5) / SCALE, 1), round((y0 + iy + 0.5) / SCALE, 1)], round(float(dist[iy, ix]) / SCALE, 1))
provs = []
for d in defs:
    g = geo[str(d["id"])]
    cx, cy = P.px(*g["centroid"])
    provs.append({"id": d["id"], "key": d["key"], "name": d["name"], "region": d["region"], "terrain": d["terrain"], "seat": d["seat"], "basis": d["basis"],
                  "confidence": d["confidence"], "note": d["note"], "area_km2": g["area_km2"], "coastal": g["coastal"], "centroid": [round(cx, 1), round(cy, 1)], "label": lab_pt[d["id"]][0], "inradius": lab_pt[d["id"]][1],
                  "bbox": g["bbox"], "neighbors": {k: v["border_km"] for k, v in g["neighbors"].items()}})
jdump("map.json", {"format": "three-empires-map", "version": 1,
                   "projection": {"bounds": [P.LON_MIN, P.LAT_MIN, P.LON_MAX, P.LAT_MAX], "ppd": P.PPD, "kx": P.KX, "width": P.W, "height": P.H},
                   "raster": {"file": "ids.bin", "width": W2, "height": H2, "scale": SCALE, "encoding": "u16le pairs (value,run); 0=sea, 32768=out-of-scope land, else province id"},
                   "regions": REGIONS, "provinces": provs, "countries": countries, "ownership": {"scenario": "610", "records": own},
                   "basis_legend": {"P": "physical geography", "G": "political / administrative", "S": "settlement pattern", "T": "trade route"}})
tg = jload("data/trade/graph.json"); dem = jload("data/trade/demands_placeholder.json")
jdump("trade.json", {"graph": tg, "demands": dem})
print("OK web/data written")
