# Web app (M1: interactive map)

`web/` is a complete static site: open it from any HTTPS host (GitHub Pages workflow included: `.github/workflows/pages.yml`; in the repo Settings > Pages choose "GitHub Actions").

| Layer | Where | Notes |
|---|---|---|
| Sim (portable) | `src/core`, `src/sim`, `src/persist` | unchanged except `TradeSystem.update` (immediate recompute after orders) |
| Map data model + loader | `src/mapdata` | reads through `AssetLoader`; no DOM; sized from data |
| Rendering | `src/render` | camera maths, tiled vector strokes, hi-res fill layer, labels, overlays |
| App / UI | `src/app` | game wrapper, input, panel, IndexedDB saves |
| Built data | `web/data` | made by `python3 -I tools/build_web_data.py` from `data/` |

Rendering: province fills come from a 2x label raster (smoothed from the 1x authoring raster), borders are smoothed vector polylines tagged with the two province ids, coast/rivers/lakes are Natural Earth vectors. Hit-testing reads the raster. Strokes are bucketed into spatial tiles so cost follows what is on screen. Nothing is hard-coded to 150 provinces (ids < 32768, arrays sized from data); a finer raster or more provinces is a data rebuild, not a code change.

Build: `npm install && npm run build:web`. Local: `npm run serve` then open http://localhost:8080.
Offline: `web/sw.js` precaches the app and data; its version is a content hash stamped by `tools/assemble_web.mjs`.
Saves: IndexedDB, autosave + 3 slots, `serialize/deserialize` from `src/persist`.

Known limits: some province edges are circular where reach limits end (cosmetic); modern coast shapes (Aral Sea, Gulf head, deltas); the stability system is an M0 placeholder; trade demands are placeholders; population is not modelled; province "project notes" are unverified text written for this project.
