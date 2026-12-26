# Shared projection for all map tools. Equirectangular, x compressed by KX. Mirrored later in src/map/projection.ts.
# BOUNDS cover the M1 scope (see docs/MAP_DATA_FORMAT.md). Change here only; tools read from here.
LON_MIN, LON_MAX, LAT_MIN, LAT_MAX = -12.0, 135.0, 5.0, 60.0
PPD = 16.0
KX = 0.8
W = int(round((LON_MAX-LON_MIN)*PPD*KX))
H = int(round((LAT_MAX-LAT_MIN)*PPD))
def px(lon, lat): return ((lon-LON_MIN)*PPD*KX, (LAT_MAX-lat)*PPD)
def unpx(x, y): return (x/(PPD*KX)+LON_MIN, LAT_MAX-y/PPD)
