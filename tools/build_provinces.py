"""Grow provinces from seeds over a cost surface (multi-source Dijkstra, 'geodesic Voronoi').
Outputs: data/provinces/province_ids.png (R,G = id hi/lo byte; 0 = sea or out-of-scope), data/provinces/geometry.json, build_report.json.
Usage: python3 -I tools/build_provinces.py [--no-corridors]"""
import json, os, sys, math
HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.join(HERE, "..")
sys.path.insert(0, os.path.join(HERE, "geo"))
import numpy as np, project as P, raster
from PIL import Image
from scipy import sparse, ndimage
from scipy.sparse.csgraph import dijkstra

# --- cost surface parameters (documented in docs/MAP_DATA_FORMAT.md) ---
MULT = {"desert": 1.6, "mountain": 2.5, "plateau": 1.2}
RIVER_MULT = 6.0          # entering a major-river cell
CORRIDOR_MULT = 0.75      # trade corridors bind regions together
ISLAND_ATTACH_KM2, ISLAND_ATTACH_DEG = 45000, 3.5
OUT_OF_SCOPE_BOXES = {"japan_and_far_east": (129.7, 135.0, 5.0, 60.0), "taiwan": (119.8, 122.5, 21.5, 25.5)}  # lon0,lon1,lat0,lat1

def main():
    defs = json.load(open(os.path.join(ROOT, "data/provinces/definitions.json")))["provinces"]
    land = raster.land_mask(); raw = raster.raw_land_mask()
    H, W = land.shape
    dy_km, dx_km = raster.km_per_px()
    cost = np.ones((H, W), np.float32)
    tm = raster.terrain_masks()
    for k, m in MULT.items(): cost = np.where(tm[k], np.maximum(cost, MULT[k]), cost)
    rv = raster.river_mask(); cost = np.where(rv, cost * RIVER_MULT, cost)
    cpath = os.path.join(ROOT, "data/trade/corridors.json")
    ncorr = 0
    if os.path.exists(cpath) and "--no-corridors" not in sys.argv:
        from PIL import ImageDraw
        im = Image.new("L", (W, H), 0); d = ImageDraw.Draw(im)
        for c in json.load(open(cpath))["corridors"]:
            d.line([P.px(*p) for p in c["pts"]], fill=255, width=3); ncorr += 1
        cost = np.where(np.array(im) > 0, cost * CORRIDOR_MULT, cost)

    idx = -np.ones((H, W), np.int64); idx[land] = np.arange(land.sum()); N = int(land.sum())
    rows, cols, wts = [], [], []
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            if dy == 0 and dx == 0: continue
            ys, xs = np.nonzero(land[max(0, -dy):H - max(0, dy), max(0, -dx):W - max(0, dx)])
            ys += max(0, -dy); xs += max(0, -dx)
            ty, tx = ys + dy, xs + dx
            ok = land[ty, tx]; ys, xs, ty, tx = ys[ok], xs[ok], ty[ok], tx[ok]
            step = np.sqrt((dy * dy_km) ** 2 + (dx * dx_km[ys]) ** 2)
            rows.append(idx[ys, xs]); cols.append(idx[ty, tx]); wts.append(step * cost[ty, tx])
    G = sparse.csr_matrix((np.concatenate(wts), (np.concatenate(rows), np.concatenate(cols))), shape=(N, N))

    seeds = []
    for p in defs:
        x, y = P.px(*p["seed"]); seeds.append(idx[int(y), int(x)])
    dist, pred, src = dijkstra(G, directed=True, indices=seeds, min_only=True, return_predecessors=True)
    node2prov = {int(n): p["id"] for n, p in zip(seeds, defs)}
    lab_nodes = np.zeros(N, np.uint16)
    reached = np.isfinite(dist)
    srcs = src.copy(); srcs[~reached] = -9999
    lut = np.zeros(N, np.uint16)
    for n, pid in node2prov.items(): lut[n] = pid
    lab_nodes[reached] = lut[srcs[reached]]
    # reach limit: straight-line km from the province's own seed (predictable, independent of terrain cost)
    maxid = max(p["id"] for p in defs)
    slon = np.zeros(maxid + 1); slat = np.zeros(maxid + 1); rk = np.zeros(maxid + 1)
    for p in defs: slon[p["id"]], slat[p["id"]], rk[p["id"]] = p["seed"][0], p["seed"][1], p["reach_deg"] * 111.19
    ly, lx = np.nonzero(land)
    nlon = P.LON_MIN + (lx + 0.5) / (P.PPD * P.KX); nlat = P.LAT_MAX - (ly + 0.5) / P.PPD
    ddx = (nlon - slon[lab_nodes]) * 111.19 * np.cos(np.radians((nlat + slat[lab_nodes]) / 2)); ddy = (nlat - slat[lab_nodes]) * 111.19
    too_far = reached & (np.hypot(ddx, ddy) > rk[lab_nodes])
    lab_nodes[too_far] = 0
    labels = np.zeros((H, W), np.uint16); labels[land] = lab_nodes

    # seedless islands: attach small ones to the nearest labelled land
    cc, ncc = ndimage.label(land, structure=np.ones((3, 3)))
    seed_cc = {int(cc[int(P.px(*p["seed"])[1]), int(P.px(*p["seed"])[0])]) for p in defs}
    area_px = dy_km * dx_km[:, None] * np.ones((1, W))
    dist_px, (iy, ix) = ndimage.distance_transform_edt(labels == 0, return_indices=True)
    attached = []
    for c in range(1, ncc + 1):
        if c in seed_cc: continue
        m = cc == c; a = float(area_px[m].sum())
        if a >= ISLAND_ATTACH_KM2: continue
        ys, xs = np.nonzero(m); j = np.argmin(np.where(labels[iy[ys, xs], ix[ys, xs]] > 0, dist_px[ys, xs], 1e9))
        d_deg = dist_px[ys[j], xs[j]] / (P.PPD)
        nb = labels[iy[ys[j], xs[j]], ix[ys[j], xs[j]]]
        if nb and d_deg <= ISLAND_ATTACH_DEG:
            labels[m] = nb; attached.append((int(nb), round(a), round(d_deg, 2)))

    # out-of-scope boxes
    lon = P.LON_MIN + (np.arange(W) + 0.5) / (P.PPD * P.KX); lat = P.LAT_MAX - (np.arange(H) + 0.5) / P.PPD
    LON, LAT = np.meshgrid(lon, lat)
    for name, (a, b, c, d) in OUT_OF_SCOPE_BOXES.items(): labels[(LON >= a) & (LON <= b) & (LAT >= c) & (LAT <= d)] = 0

    # fragments: tiny disconnected pieces of a province are handed to the neighbour they touch most
    fixed = 0
    for p in defs:
        m = labels == p["id"]
        fc, nf = ndimage.label(m, structure=np.ones((3, 3)))
        if nf <= 1: continue
        sizes = ndimage.sum(m, fc, range(1, nf + 1)); big = int(np.argmax(sizes)) + 1
        for f in range(1, nf + 1):
            if f == big or sizes[f - 1] > 400: continue
            fm = fc == f; ring = ndimage.binary_dilation(fm, structure=np.ones((3, 3))) & ~fm
            nbrs = labels[ring]; nbrs = nbrs[(nbrs > 0) & (nbrs != p["id"])]
            if len(nbrs): labels[fm] = np.bincount(nbrs).argmax(); fixed += 1

    # save id raster
    rgb = np.zeros((H, W, 3), np.uint8); rgb[..., 0] = labels >> 8; rgb[..., 1] = labels & 255
    Image.fromarray(rgb).save(os.path.join(ROOT, "data/provinces/province_ids.png"), optimize=True)

    # geometry summary + adjacency
    sea = ~raw
    ids = [p["id"] for p in defs]; key = {p["id"]: p["key"] for p in defs}
    geo = {}
    for p in defs:
        m = labels == p["id"]
        if not m.any(): geo[p["id"]] = {"key": p["key"], "area_km2": 0}; continue
        ys, xs = np.nonzero(m); w = area_px[m]
        cx = float((xs * w).sum() / w.sum()); cy = float((ys * w).sum() / w.sum())
        clon, clat = P.unpx(cx + 0.5, cy + 0.5)
        coastal = bool((ndimage.binary_dilation(m, structure=[[0,1,0],[1,1,1],[0,1,0]]) & sea).any())
        geo[p["id"]] = {"key": p["key"], "area_km2": round(float(w.sum())), "centroid": [round(clon, 3), round(clat, 3)],
                        "bbox": [int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())], "coastal": coastal, "neighbors": {}}
    adj = {}
    mnt = tm["mountain"]
    def acc(a, b, length, r, mt):
        sel = (a > 0) & (b > 0) & (a != b)
        for (u, v, l, rr, mm) in zip(a[sel], b[sel], length[sel], r[sel], mt[sel]):
            k = (int(min(u, v)), int(max(u, v))); e = adj.setdefault(k, [0.0, 0.0, 0.0]); e[0] += float(l); e[1] += float(l) * float(rr); e[2] += float(l) * float(mm)
    # horizontal neighbours (vertical edge of length dy_km)
    a, b = labels[:, :-1], labels[:, 1:]
    acc(a, b, np.full(a.shape, dy_km, np.float32), (rv[:, :-1] | rv[:, 1:]).astype(np.float32), (mnt[:, :-1] | mnt[:, 1:]).astype(np.float32))
    a, b = labels[:-1, :], labels[1:, :]
    acc(a, b, np.broadcast_to(dx_km[:-1, None], a.shape).astype(np.float32), (rv[:-1] | rv[1:]).astype(np.float32), (mnt[:-1] | mnt[1:]).astype(np.float32))
    for (u, v), (l, r, mt) in adj.items():
        if l < 15: continue   # ignore corner contacts
        e = {"border_km": round(l), "river_frac": round(r / l, 2), "mountain_frac": round(mt / l, 2)}
        geo[u]["neighbors"][str(v)] = e; geo[v]["neighbors"][str(u)] = e

    # report
    un = land & (labels == 0)
    uc, un_n = ndimage.label(un, structure=np.ones((3, 3)))
    big = sorted(((int(area_px[uc == i].sum()), i) for i in range(1, un_n + 1)), reverse=True)[:14]
    unassigned = []
    for a_, i in big:
        ys, xs = np.nonzero(uc == i); lo, la = P.unpx(xs.mean() + .5, ys.mean() + .5); unassigned.append([a_, round(lo, 1), round(la, 1)])
    areas = sorted(((g["area_km2"], g["key"]) for g in geo.values()))
    rep = {"corridors_used": ncorr, "nodes": N, "islands_attached": attached, "fragments_reassigned": fixed,
           "empty_provinces": [k for a_, k in areas if a_ == 0], "smallest": areas[:6], "largest": areas[-8:],
           "largest_unassigned_land_km2_lon_lat": unassigned,
           "assigned_land_pct": round(100 * float((labels > 0).sum()) / float(land.sum()), 1)}
    json.dump({"format": "three-empires-geometry", "version": 1, "raster": {"file": "province_ids.png", "width": W, "height": H,
               "bounds": [P.LON_MIN, P.LAT_MIN, P.LON_MAX, P.LAT_MAX], "ppd": P.PPD, "kx": P.KX, "encoding": "id = R*256 + G; 0 = sea or out of scope"},
               "provinces": {str(k): v for k, v in geo.items()}}, open(os.path.join(ROOT, "data/provinces/geometry.json"), "w"), separators=(",", ":"))
    json.dump(rep, open(os.path.join(ROOT, "data/provinces/build_report.json"), "w"), indent=1)
    print(json.dumps(rep, indent=1))
main()
