"""Render a preview PNG of data/geo layers. Usage: preview_geo.py out.png [lon0 lat0 lon1 lat1]"""
import json, os, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "geo"))
import project as P
from PIL import Image, ImageDraw
root = os.path.join(os.path.dirname(__file__), "..", "data", "geo")
L = lambda n: json.load(open(os.path.join(root, n + ".json")))["items"]
bb = [float(v) for v in sys.argv[2:6]] if len(sys.argv) > 5 else [P.LON_MIN, P.LAT_MIN, P.LON_MAX, P.LAT_MAX]
S = float(os.environ.get("SCALE", "1"))
def tx(lon, lat): return ((lon-bb[0])*P.PPD*P.KX*S, (bb[3]-lat)*P.PPD*S)
w, h = int((bb[2]-bb[0])*P.PPD*P.KX*S), int((bb[3]-bb[1])*P.PPD*S)
im = Image.new("RGB", (w, h), (168, 200, 222)); d = ImageDraw.Draw(im)
for it in L("land"):
    for i, r in enumerate(it["rings"]): d.polygon([tx(*p) for p in r], fill=(226, 214, 180) if i == 0 else (168, 200, 222))
if os.path.exists(os.path.join(root, "lakes.json")):
    for it in L("lakes"):
        if not it.get("reservoir"): d.polygon([tx(*p) for p in it["rings"][0]], fill=(120, 165, 205))
for it in L("rivers"):
    if (it.get("scalerank") or 0) <= (6 if S <= 1 else 9): d.line([tx(*p) for p in it["pts"]], fill=(90, 140, 190), width=1)
for it in L("places"):
    if (it.get("rank") if it.get("rank") is not None else 9) <= (2 if S <= 1 else 5) and bb[0] <= it["lon"] <= bb[2] and bb[1] <= it["lat"] <= bb[3]:
        x, y = tx(it["lon"], it["lat"]); d.ellipse([x-2, y-2, x+2, y+2], fill=(160, 40, 40))
im.save(sys.argv[1]); print(im.size)
