"""Render provinces coloured by 610 owner. Usage: preview_provinces.py out.png [lon0 lat0 lon1 lat1]"""
import json, os, sys
HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.join(HERE, "..")
sys.path.insert(0, os.path.join(HERE, "geo"))
import numpy as np, project as P, raster
from PIL import Image
ids = np.array(Image.open(os.path.join(ROOT, "data/provinces/province_ids.png")).convert("RGB")).astype(np.int32)
lab = ids[..., 0] * 256 + ids[..., 1]
own = json.load(open(os.path.join(ROOT, "data/scenarios/610/ownership.json")))["ownership"]
col = {c["tag"]: tuple(int(c["color"][i:i+2], 16) for i in (1, 3, 5)) for c in json.load(open(os.path.join(ROOT, "data/countries.json")))["countries"]}
lut = np.zeros((lab.max() + 1, 3), np.uint8)
for pid, o in own.items(): lut[int(pid)] = col[o["owner"]]
raw = raster.raw_land_mask()
img = np.zeros(lab.shape + (3,), np.uint8); img[:] = (168, 200, 222)
img[raw] = (214, 208, 190)                      # out-of-scope land
m = lab > 0; img[m] = lut[lab[m]]
b = np.zeros(lab.shape, bool)
b[:, :-1] |= lab[:, :-1] != lab[:, 1:]; b[:-1, :] |= lab[:-1, :] != lab[1:, :]
b &= (lab > 0)
img[b] = (img[b] * 0.45).astype(np.uint8)       # province borders
im = Image.fromarray(img)
if len(sys.argv) > 5:
    x0, y0 = P.px(float(sys.argv[2]), float(sys.argv[5])); x1, y1 = P.px(float(sys.argv[4]), float(sys.argv[3]))
    im = im.crop((int(x0), int(y0), int(x1), int(y1))).resize((int((x1 - x0) * 2), int((y1 - y0) * 2)), Image.NEAREST)
im.save(sys.argv[1]); print(im.size)
