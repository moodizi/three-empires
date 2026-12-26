"""Compare the old hand-authored coastline mask with Natural Earth land. Usage: compare_land.py data/geo/land.json [diff.png]"""
import json, os, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "geo"))
from project import *
from PIL import Image, ImageDraw, ImageChops
here = os.path.dirname(__file__)
def draw_ne(path):
    img = Image.new("L", (W, H), 0); d = ImageDraw.Draw(img)
    for it in json.load(open(path))["items"]:
        for i, r in enumerate(it["rings"]): d.polygon([px(*p) for p in r], fill=255 if i == 0 else 0)
    return img
def draw_old():
    old = json.load(open(os.path.join(here, "geo", "land.json")))
    img = Image.new("L", (W, H), 0); d = ImageDraw.Draw(img)
    for r in old["land"]: d.polygon([px(*p) for p in r], fill=255)
    for r in old["water"].values(): d.polygon([px(*p) for p in r], fill=0)
    return img
ne, old = draw_ne(sys.argv[1]), draw_old()
inter = sum(1 for a, b in zip(ne.getdata(), old.getdata()) if a and b)
union = sum(1 for a, b in zip(ne.getdata(), old.getdata()) if a or b)
print(f"IoU old-vs-NE land: {inter/union:.3f}  (NE land px {sum(1 for a in ne.getdata() if a)}, old {sum(1 for a in old.getdata() if a)})")
if len(sys.argv) > 2:
    rgb = Image.merge("RGB", (old, ne, Image.new("L", (W, H), 0))); rgb.save(sys.argv[2])  # red = old only, green = NE only, yellow = both
