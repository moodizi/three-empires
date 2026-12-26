"""Rasterisation helpers shared by the map tools (land mask, river/terrain cost layers)."""
import json, os
import numpy as np
from PIL import Image, ImageDraw
import project as P
ROOT = os.path.join(os.path.dirname(__file__), "..", "..", "data", "geo")
def items(name):
    return json.load(open(os.path.join(ROOT, name + ".json")))["items"]

def _draw_item(mask, rings):
    """Draw one polygon (outer ring + holes) into its own bbox so overlapping items cannot erase each other."""
    pts = [[P.px(*p) for p in r] for r in rings]
    xs = [x for r in pts for x, _ in r]; ys = [y for r in pts for _, y in r]
    x0, y0 = max(0, int(min(xs)) - 1), max(0, int(min(ys)) - 1)
    x1, y1 = min(P.W, int(max(xs)) + 2), min(P.H, int(max(ys)) + 2)
    if x1 <= x0 or y1 <= y0: return
    im = Image.new("L", (x1 - x0, y1 - y0), 0); d = ImageDraw.Draw(im)
    for i, r in enumerate(pts):
        d.polygon([(x - x0, y - y0) for x, y in r], fill=255 if i == 0 else 0)
    mask[y0:y1, x0:x1] |= (np.array(im) > 0)

def raw_land_mask():
    mask = np.zeros((P.H, P.W), bool)
    for it in items("land"): _draw_item(mask, it["rings"])
    return mask

def land_mask(min_lake_deg2=0.15):
    mask = raw_land_mask()
    # large natural lakes cut provinces apart; small ones are ignored. Reservoirs never exist in 610.
    lake = np.zeros_like(mask)
    for it in items("lakes"):
        if it.get("reservoir"): continue
        r = it["rings"][0]; xs = [p[0] for p in r]; ys = [p[1] for p in r]
        if (max(xs) - min(xs)) * (max(ys) - min(ys)) >= min_lake_deg2: _draw_item(lake, [r])
    return mask & ~lake

def poly_mask(polys):
    mask = np.zeros((P.H, P.W), bool)
    for it in polys: _draw_item(mask, it["rings"])
    return mask

def river_mask(max_scalerank=4, width=2):
    im = Image.new("L", (P.W, P.H), 0); d = ImageDraw.Draw(im)
    for it in items("rivers"):
        sr = it.get("scalerank")
        if sr is not None and sr <= max_scalerank:
            d.line([P.px(*p) for p in it["pts"]], fill=255, width=width)
    return np.array(im) > 0

def terrain_masks():
    reg = items("regions"); out = {}
    def sel(f): return [r for r in reg if f((r.get("featurecla") or "").lower())]
    out["desert"] = poly_mask(sel(lambda c: "desert" in c))
    out["mountain"] = poly_mask(sel(lambda c: "range" in c or "mtn" in c))
    out["plateau"] = poly_mask(sel(lambda c: "plateau" in c))
    return out

def km_per_px():
    """(dy_km, dx_km per row) for the projection."""
    dy = 111.19 / P.PPD
    lat = P.LAT_MAX - (np.arange(P.H) + 0.5) / P.PPD
    dx = 111.19 * np.cos(np.radians(lat)) / (P.PPD * P.KX)
    return dy, dx
