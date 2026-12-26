"""Ingest Natural Earth 1:10m GeoJSON into compact, bbox-clipped, simplified game geodata.

Usage: python3 tools/ingest_natural_earth.py SRC_DIR OUT_DIR
Reads whichever of these files exist in SRC_DIR (GeoJSON, names as in natural-earth-vector/geojson):
  ne_10m_land, ne_10m_minor_islands, ne_10m_lakes, ne_10m_lakes_europe,
  ne_10m_rivers_lake_centerlines, ne_10m_rivers_europe,
  ne_10m_populated_places_simple, ne_10m_geography_regions_polys
Writes OUT_DIR/{land,lakes,rivers,places,regions}.json, plus OUT_DIR/ingest_report.json.
Coordinates are rounded to 0.01 deg (~1 km). Nothing is invented: output only contains source features.
Property keys are matched case-insensitively (Natural Earth changed case between releases).
"""
import json, os, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "geo"))
from project import LON_MIN, LON_MAX, LAT_MIN, LAT_MAX

TOL = 0.015   # Douglas-Peucker tolerance, degrees
Q = 100       # quantisation: 0.01 deg

def dp(pts, tol):
    if len(pts) < 3: return pts
    keep = [False]*len(pts); keep[0] = keep[-1] = True
    stack = [(0, len(pts)-1)]
    while stack:
        a, b = stack.pop()
        (x1, y1), (x2, y2) = pts[a], pts[b]
        dx, dy = x2-x1, y2-y1; L = dx*dx+dy*dy
        mx, mi = -1.0, -1
        for i in range(a+1, b):
            x, y = pts[i]
            if L == 0: d = (x-x1)**2+(y-y1)**2
            else:
                t = max(0, min(1, ((x-x1)*dx+(y-y1)*dy)/L)); d = (x-(x1+t*dx))**2+(y-(y1+t*dy))**2
            if d > mx: mx, mi = d, i
        if mx > tol*tol: keep[mi] = True; stack += [(a, mi), (mi, b)]
    return [p for p, k in zip(pts, keep) if k]

def q(pts):
    out = []
    for x, y in pts:
        p = (round(x*Q)/Q, round(y*Q)/Q)
        if not out or out[-1] != p: out.append(p)
    return out

def clip_ring(ring):
    """Sutherland-Hodgman against the bbox rectangle."""
    def clip(pts, inside, inter):
        out = []
        for i in range(len(pts)):
            a, b = pts[i-1], pts[i]
            ia, ib = inside(a), inside(b)
            if ib:
                if not ia: out.append(inter(a, b))
                out.append(b)
            elif ia: out.append(inter(a, b))
        return out
    def ix(xv):  return lambda a, b: (xv, a[1]+(b[1]-a[1])*(xv-a[0])/(b[0]-a[0]))
    def iy(yv):  return lambda a, b: (a[0]+(b[0]-a[0])*(yv-a[1])/(b[1]-a[1]), yv)
    pts = list(ring[:-1]) if ring and ring[0] == ring[-1] else list(ring)
    for ins, it in ((lambda p: p[0] >= LON_MIN, ix(LON_MIN)), (lambda p: p[0] <= LON_MAX, ix(LON_MAX)),
                    (lambda p: p[1] >= LAT_MIN, iy(LAT_MIN)), (lambda p: p[1] <= LAT_MAX, iy(LAT_MAX))):
        if not pts: break
        pts = clip(pts, ins, it)
    return pts

def clip_line(line):
    """Liang-Barsky per segment; returns list of polylines."""
    out, cur = [], []
    def seg(a, b):
        x0, y0 = a; dx, dy = b[0]-a[0], b[1]-a[1]; t0, t1 = 0.0, 1.0
        for p, qv in ((-dx, x0-LON_MIN), (dx, LON_MAX-x0), (-dy, y0-LAT_MIN), (dy, LAT_MAX-y0)):
            if p == 0:
                if qv < 0: return None
            else:
                r = qv/p
                if p < 0:
                    if r > t1: return None
                    t0 = max(t0, r)
                else:
                    if r < t0: return None
                    t1 = min(t1, r)
        return (x0+t0*dx, y0+t0*dy), (x0+t1*dx, y0+t1*dy)
    for a, b in zip(line, line[1:]):
        s = seg(a, b)
        if s is None:
            if len(cur) > 1: out.append(cur)
            cur = []; continue
        if not cur: cur = [s[0]]
        cur.append(s[1])
        if s[1] != tuple(b):
            out.append(cur); cur = []
    if len(cur) > 1: out.append(cur)
    return out

def props(f):
    return {k.lower(): v for k, v in (f.get("properties") or {}).items()}

def polys(geom):
    if geom["type"] == "Polygon": return [geom["coordinates"]]
    if geom["type"] == "MultiPolygon": return geom["coordinates"]
    return []

def lines(geom):
    if geom["type"] == "LineString": return [geom["coordinates"]]
    if geom["type"] == "MultiLineString": return geom["coordinates"]
    return []

def conv_polys(features, keep=()):
    out = []
    for f in features:
        p = props(f)
        for poly in polys(f["geometry"]):
            rings = []
            for i, r in enumerate(poly):
                r = [tuple(c[:2]) for c in r]
                c = clip_ring(r)
                if len(c) < 3: 
                    if i == 0: break
                    continue
                c = q(dp(c + [c[0]], TOL))
                if len(c) >= 4: rings.append([list(x) for x in c])
                elif i == 0: break
            if rings: out.append({"rings": rings, **{k: p.get(k) for k in keep}})
    return out

def conv_lines(features, keep=()):
    out = []
    for f in features:
        p = props(f)
        for ln in lines(f["geometry"]):
            for seg in clip_line([tuple(c[:2]) for c in ln]):
                s = q(dp(seg, TOL))
                if len(s) >= 2: out.append({"pts": [list(x) for x in s], **{k: p.get(k) for k in keep}})
    return out


def pip(pt, rings):
    """Even-odd point-in-polygon across all rings (holes handled)."""
    x, y = pt; inside = False
    for r in rings:
        for (x1, y1), (x2, y2) in zip(r, r[1:]):
            if (y1 > y) != (y2 > y) and x < (x2-x1)*(y-y1)/(y2-y1)+x1: inside = not inside
    return inside

def mid(ring):
    xs = [p[0] for p in ring]; ys = [p[1] for p in ring]
    return ((min(xs)+max(xs))/2, (min(ys)+max(ys))/2)

def dedupe_lakes(base, sup):
    """Europe lake supplement overlaps the global lakes: drop a supplement lake if its name matches a global lake
    or its bbox-centre falls inside a global lake polygon. Returns (kept, dropped_names)."""
    names = {(b.get("name") or "").strip().lower() for b in base} - {""}
    kept, dropped = [], []
    for l in sup:
        n = (l.get("name") or "").strip().lower()
        c = mid(l["rings"][0])
        if (n and n in names) or any(pip(c, b["rings"]) for b in base):
            dropped.append(l.get("name")); continue
        kept.append(l)
    return kept, dropped

def seg_dist(p, a, b):
    dx, dy = b[0]-a[0], b[1]-a[1]; L = dx*dx+dy*dy
    t = 0 if L == 0 else max(0, min(1, ((p[0]-a[0])*dx+(p[1]-a[1])*dy)/L))
    return ((p[0]-a[0]-t*dx)**2+(p[1]-a[1]-t*dy)**2) ** 0.5

def dedupe_rivers(base, sup, tol=0.03, frac=0.8):
    """Drop a supplement polyline if >= frac of its vertices lie within tol deg of a global river segment."""
    cell = 0.25; grid = {}
    for b in base:
        for a, c in zip(b["pts"], b["pts"][1:]):
            for gx in range(int((min(a[0], c[0])-tol)//cell), int((max(a[0], c[0])+tol)//cell)+1):
                for gy in range(int((min(a[1], c[1])-tol)//cell), int((max(a[1], c[1])+tol)//cell)+1):
                    grid.setdefault((gx, gy), []).append((a, c))
    kept, dropped = [], []
    for r in sup:
        near = sum(1 for p in r["pts"] if any(seg_dist(p, a, c) <= tol for a, c in grid.get((int(p[0]//cell), int(p[1]//cell)), [])))
        (dropped if near/len(r["pts"]) >= frac else kept).append(r)
    return kept, [d.get("name") for d in dropped]

def load(src, name):
    path = os.path.join(src, name + ".geojson")
    if not os.path.exists(path): return None
    return json.load(open(path))["features"]

def main(src, out):
    os.makedirs(out, exist_ok=True)
    rep = {"bounds": [LON_MIN, LAT_MIN, LON_MAX, LAT_MAX], "inputs": {}, "outputs": {}}
    def gather(names, fn, keep):
        res = []
        for n in names:
            f = load(src, n)
            if f is None: rep["inputs"][n] = "missing"; continue
            r = fn(f, keep); rep["inputs"][n] = {"features": len(f), "kept": len(r)}
            for x in r: x["src"] = n
            res += r
        return res
    land = gather(["ne_10m_land", "ne_10m_minor_islands"], conv_polys, ())
    lakes_g = gather(["ne_10m_lakes"], conv_polys, ("name", "featurecla", "lke_type"))
    lakes_s = gather(["ne_10m_lakes_europe"], conv_polys, ("name", "featurecla", "lke_type"))
    lakes_s, dl = dedupe_lakes(lakes_g, lakes_s); lakes = lakes_g + lakes_s
    # Modern reservoirs did not exist in 610. Flag (never delete): some are natural lakes with a dam (e.g. Zaysan, Habbaniyah).
    for l in lakes: l["reservoir"] = (l.get("featurecla") == "Reservoir") or (l.get("lke_type") == "R")
    rep["reservoirs_flagged"] = sorted({l.get("name") or "(unnamed)" for l in lakes if l["reservoir"]})
    rivers_g = gather(["ne_10m_rivers_lake_centerlines"], conv_lines, ("name", "scalerank"))
    rivers_s = gather(["ne_10m_rivers_europe"], conv_lines, ("name", "scalerank"))
    rivers_s, dr = dedupe_rivers(rivers_g, rivers_s); rivers = rivers_g + rivers_s
    rep["dedupe"] = {"lakes_europe_dropped": len(dl), "rivers_europe_dropped": len(dr), "lake_names": dl[:50], "river_names": dr[:50]}
    regions = gather(["ne_10m_geography_regions_polys"], conv_polys, ("name", "featurecla", "region", "subregion"))
    places = []
    pf = load(src, "ne_10m_populated_places_simple")
    if pf is None: rep["inputs"]["ne_10m_populated_places_simple"] = "missing"
    else:
        for f in pf:
            p = props(f); x, y = f["geometry"]["coordinates"][:2]
            if LON_MIN <= x <= LON_MAX and LAT_MIN <= y <= LAT_MAX:
                places.append({"name": p.get("name"), "ascii": p.get("nameascii"), "lon": round(x, 3), "lat": round(y, 3),
                               "pop": p.get("pop_max"), "rank": p.get("scalerank"), "modern_country": p.get("adm0name"),
                               "ref_only": True, "src": "ne_10m_populated_places_simple"})
        rep["inputs"]["ne_10m_populated_places_simple"] = {"features": len(pf), "kept": len(places)}
    for name, data in (("land", land), ("lakes", lakes), ("rivers", rivers), ("regions", regions), ("places", places)):
        if data or name == "land":
            json.dump({"format": "three-empires-geo", "layer": name, "bounds": rep["bounds"], "quantum_deg": 1/Q, "items": data},
                      open(os.path.join(out, name + ".json"), "w"), separators=(",", ":"))
            rep["outputs"][name] = {"items": len(data), "bytes": os.path.getsize(os.path.join(out, name + ".json"))}
    json.dump(rep, open(os.path.join(out, "ingest_report.json"), "w"), indent=1)
    print(json.dumps(rep, indent=1))

if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
