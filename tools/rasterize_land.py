import json, sys
sys.path.insert(0, __file__.rsplit('/',1)[0] + '/geo')
from project import *
from PIL import Image, ImageDraw
land = json.load(open(__file__.rsplit('/',1)[0] + '/geo/land.json'))
img = Image.new('L', (W, H), 0)
d = ImageDraw.Draw(img)
for ring in land['land']:
    d.polygon([px(*p) for p in ring], fill=255)
for name, ring in land['water'].items():
    d.polygon([px(*p) for p in ring], fill=0)
img.save(sys.argv[1] if len(sys.argv) > 1 else 'land_mask.png')
print('mask', W, H, 'land px:', sum(1 for v in img.getdata() if v))
