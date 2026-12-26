# Map data format and M1 plan

## 1. Layers (geometry, ownership and countries are separate files)
| File | Content | Generated? |
|---|---|---|
| `data/geo/land.json, lakes.json, rivers.json, regions.json, places.json` | Natural Earth 1:10m, clipped to bounds, simplified (0.015 deg), quantised (0.01 deg). Modern geography reference only. | yes, `tools/ingest_natural_earth.py` |
| `data/provinces/definitions.json` | Our provinces: id, key, names, region, terrain, seed point at the historical seat, `basis` (which of physical / political / settlement / trade / administrative informed it), cost hints, confidence, sources | hand-authored |
| `data/provinces/geometry.json` | Province polygons + adjacency + sea/river/mountain border flags | yes, `tools/build_provinces.py` |
| `data/countries.json` | Countries/polities: id, tag, names, color, government, capital, religion/culture seeds | hand-authored |
| `data/scenarios/610/ownership.json` | province id -> country id (+ controller if occupied), confidence, sources | hand-authored |
| `data/sources.json` | Source registry and confidence scale | hand-authored |

Province ids are stable integers (never reused). Geometry can be regenerated or replaced without touching ownership, and new provinces are appended, so the game is not capped at 150.

Every authored record has: `confidence` (documented / consensus / disputed / approximate / conjectural), `sources` (ids from sources.json), optional `note`.

## 2. Natural Earth: the only datasets we use (8, all 1:10m, GeoJSON)
| # | Theme | Role |
|---|---|---|
| 1 | ne_10m_land | coastline and landmass |
| 2 | ne_10m_minor_islands | small islands (separate from land) |
| 3 | ne_10m_lakes | global lakes |
| 4 | ne_10m_lakes_europe | Europe supplement; overlap with #3 removed on import (same name, or centre inside a global lake) |
| 5 | ne_10m_rivers_lake_centerlines | global rivers |
| 6 | ne_10m_rivers_europe | Europe supplement; a line is dropped if >=80% of its vertices lie within 0.03 deg of a global river; drops are listed in ingest_report.json |
| 7 | ne_10m_populated_places_simple | place names/locations, `ref_only` |
| 8 | ne_10m_geography_regions_polys | named ranges, deserts, plateaus (terrain hints) |

**Import status (2026-12-19):** 7 of 8 imported (see data/geo/ingest_report.json). `ne_10m_lakes` (global) was supplied in a second upload; all 8 datasets are now imported. Lakes tagged as reservoirs are flagged `reservoir: true` (not deleted) and skipped by rendering and province building by default, because modern dams did not exist in 610; some are natural lakes with a dam (e.g. Zaysan, Habbaniyah) and need a per-lake historical decision. The review list is in ingest_report.json. Supplied file names matched the theme names exactly (as `.txt`, GeoJSON content).

**Earlier filename note:** the theme names 1-8 are confirmed in the Natural Earth project CHANGELOG (read through a third-party mirror). The exact `.geojson` file names in the GitHub `geojson/` folder could NOT be checked: this sandbox cannot reach GitHub or naturalearthdata.com. The tool reads `<theme>.geojson` and reports any missing file in `ingest_report.json` instead of guessing. The first real import will settle it.
Not used: modern admin boundaries, the coastline layer (land defines it), raster elevation.
Populated places carry `ref_only: true`. A city enters the game only after we check it existed c. 610 and record its historical name, confidence and sources.

## 3. How province boundaries are made (physical AND historical)
1. **Seeds sit at historical seats**, not geometric centres: provincial capitals, garrison towns, ports, caravan cities. Each seed records `basis` and `confidence`.
2. `build_provinces.py` rasterises land and grows all seeds at once over a **cost surface** (multi-source Dijkstra). Cost rises across major rivers, mountain ranges and deserts (physical). Cost falls along **trade-route corridors** (Silk Road, Royal Road, Nile, Red Sea/Gulf coasts), so a corridor tends to stay in one province instead of being cut in half (trade). Dense settled land gets more seeds, so cells are small there (settlement).
3. **Political-division hints** (e.g. Sasanian and Byzantine provincial lines, Sui commanderies, Lombard/Frankish/Visigothic frontier zones) enter as soft barrier polylines. Each hint is tagged with confidence and sources and stays `approximate` unless a specific source is checked. We do not call any 610 boundary documented without that check.
4. Checks: every land cell belongs to exactly one province, no orphan fragments, adjacency from shared edges, sea/river/mountain flags per border.
Result: "historically informed", never surveyed.

## 4. Growing past 150 without touching the simulation
- Province ids are stable integers, sizes come from data, and systems loop over `provinceCount`.
- `growWorld(state, n)` appends provinces; old ids and data are untouched (tested: 150 -> 400, then sim and save/load still match).
- Refining a region = retire the parent id in data and append children; scenario files map `supersedes: parent_id -> child ids`. No simulation code changes.

## 5. Map bounds (revised)
Longitude -12 to 135, latitude 5 to 60. Raster 1882 x 880 px at the current tool scale.
- South edge 5N includes all of Ceylon.
- East edge 135E includes Korea and Manchuria. It also includes western Japan (about 130 to 135E), which is outside our scope: it will be drawn as unowned, out-of-scope land.
- Atlantic edge -12 includes Ireland and Iberia. Sahara/Arabian/Indian Ocean parts of the box are mostly empty land or sea and get few or no provinces.

## 6. Revised allocation (150)
| Region | Provinces |
|---|---|
| Europe | 30 |
| Byzantine core | 14 |
| India and Ceylon | 17 |
| Levant, Egypt, Nile, Red Sea Africa | 13 |
| Central Asia | 12 |
| China | 20 |
| Iran | 11 |
| Arabia | 9 |
| Maghreb and Libya | 6 |
| Mesopotamia | 6 |
| Caucasus | 4 |
| Pontic steppe | 3 |
| Mongolian and Manchurian steppe | 2 |
| Tibet | 2 |
| Southeast Asia fringe | 1 |
| **Total** | **150** |

Proposed sub-splits (to approve): Europe = Iberia 4, Gaul 6, British Isles 4, Italy and islands 6, Germania and south Scandinavia 4, Balkans and Pannonia 6. India = Indus/Sindh 2, Punjab/Kashmir 2, Gangetic plain 3, Bengal/Assam 2, Rajasthan/Gujarat/Malwa 2, Deccan 2, Andhra/Kalinga 1, Tamil country 1, Kerala/Karnataka coast 1, Ceylon 1. **Open question: Korea has no line in your allocation.** Proposal: take 3 of China's 20 for Korea (China 17, Korea 3).

## 7. Getting the data (Safari on iPhone)
Same as before: the Natural Earth vector repository's `geojson` folder, touch and hold **Raw** > Download Linked File, then attach the files here. Check each name against the folder listing and tell me any difference. If a file is too big to attach, use the zip from naturalearthdata.com and I will add a shapefile reader. Or allow `raw.githubusercontent.com` / `naciscdn.org` under Settings > Capabilities (free plan: package managers only).
