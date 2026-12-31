# Terrain relief, first visual milestone (branch `visual-terrain-relief`)
Screenshots: headless Chromium (software rendering), desktop 1280x800 and iPhone 14 emulation. `before_*` = merged M2 build on `main`, `after_*` = this branch. Benchmark: `benchmark.json` (median of 12 full static repaints; CPU x4 throttling is an emulation, NOT a measurement on a real phone).
What it is: shaded relief + coastal shelf derived from the real Natural Earth region polygons (117 mountain, 30 plateau, 37 desert) and the land mask. What it is not: an elevation model. The project has no DEM, so heights are a stylised proxy (see src/render/relief.ts). No snow lines, no vegetation, no invented ranges.

## Pre-baked relief (follow-up commit)
`tools/bake_relief.mjs` runs the renderer's own `exportRelief()` in headless Chromium and writes `web/data/relief.png` (461 KB) and `web/data/shelf.png` (65 KB); both are precached by the service worker. The renderer loads them and falls back to computing if missing (`?nobaked` forces the computation).
Checks: offline reload after first visit serves the baked layers (`reliefSource = baked`); baked vs computed terrain-mode screenshot is pixel-identical (mean diff 0.0), political-mode differs by 2.5/255 mean per channel (probable cause: the tile-by-tile antialiasing/timing of the compared frames; not investigated further).
Main-thread long tasks during startup, iPhone 14 emulation with 4x CPU throttle (an emulation, not a phone): computed 2486 ms total, baked 2049 ms, i.e. the ~440 ms relief computation is gone. The remaining ~2 s of long tasks is the pre-existing startup (data parse, province fill raster): the next performance target.
Regenerate: `npm run build:web && PLAYWRIGHT_PATH=<playwright> node tools/bake_relief.mjs && npm run build:web`.
