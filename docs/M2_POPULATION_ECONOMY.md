# M2 — Provincial Population and Economy (branch `m2-population-economy`)

Status: implemented, tested, **not merged to `main`**. The published site (`docs/` copy, Pages) is unchanged and still runs schema v2.

## 1. Honesty statement (read first)

**No starting population, capacity, development or output value in M2 is a sourced historical estimate.** Every figure is a modelling assumption
(`basis: "model"`, `confidence: "conjectural"` in `data/econ/provinces_610.json`). Starting populations are computed from province area, terrain class,
a regional agricultural-intensity multiplier and a global fill ratio (`tools/build_econ.py`), then rounded to the nearest 1000.

The only external check is a sanity band on the **total**: published world-population estimates for AD 600 cluster around 200 million (US Census Bureau
compilation including McEvedy & Jones 1978; McEvedy & Jones are widely criticised as containing many near-guesses). The 150 provinces cover part of the
world, so the model total of **124.0 million** was accepted as "plausible order of magnitude". No province or region was fitted to a source, and the global
scale was tuned by hand until the total landed in a 100–170 M band. The UI labels population "modelled" and rounds to ~3 significant figures.

## 2. Files changed

| File | Change |
|---|---|
| `src/sim/economy.ts` (new, ~190 lines) | Economy/population system, constants (`ECON`), pure helpers, `EconData`, `buildEconData`, `initEconomy`, `createEconomySystem` |
| `src/sim/types.ts` | `STATE_SCHEMA_VERSION` 2→3; `WorldState.econ: EconState`; `provinceStability` Uint8→**Float32**; new `FAMINE` event |
| `src/sim/state.ts` | `emptyEcon`, `createWorld` creates econ, `growWorld` extends econ arrays |
| `src/sim/systems.ts` | `stabilityDrift` (random walk) **removed**; `SYSTEMS` is empty, data-driven systems are created by the host |
| `src/sim/index.ts` | exports |
| `src/persist/save.ts` | econ (de)serialisation, **migration 2→3**, size check on load |
| `src/core/calendar.ts` | `isMonthStart`, `prevMonthDays` |
| `src/mapdata/types.ts` | `MapData.econ` + loading `econ.json` |
| `src/app/game.ts` | builds `EconData`, system order `[economy, trade]`, init/settle sequence, v2-save handling |
| `src/app/ui.ts` | province panel: population, density, development, food supply, output, stability + target (live); honest labels |
| `tools/build_econ.py` (new) | generates `data/econ/provinces_610.json` (reviewable) and `web/data/econ.json` (compact) |
| `data/econ/provinces_610.json`, `web/data/econ.json` (new) | the 150 province records, all model assumptions |
| `web/app.js`, `web/sw.js` | rebuilt; `econ.json` added to the offline precache; precache requests use `cache: "reload"` (hardening, see M2_REVIEW.md) |
| `tests/review.test.ts`, `tests/fixtures/saves/v2_*.json` (new) | pre-merge verification: genuine v2 saves, conservation, corruption, fuzz, data reproducibility |
| `docs/M2_REVIEW.md`, `docs/evidence/*` (new) | review answers and raw evidence |
| `tests/economy.test.ts`, `tests/helpers.ts` (new); `tests/determinism.test.ts`, `tests/trade.test.ts` (updated) | 16 new tests; the old random-walk stability test removed; fixtures now use the economy system; v1-migration test updated for v3 |

Not touched: map data, renderer, input, trade engine (`src/sim/trade.ts` unchanged), save store, SW logic, `docs/` site copy.

## 3. New state (schema v3) — `WorldState.econ`

All arrays length = province count, indexed by province id − 1, fixed size (no growth over time).

| Field | Type | Meaning |
|---|---|---|
| `ready` | number | 1 once initialised from data (migrated v2 saves arrive with 0) |
| `pop` | Float64Array | people (floor 100 for populated provinces) |
| `dev` | Float32Array | development 0..100 |
| `stock` | Float32Array | granary, in rations (ration = one person's food for one year) |
| `harvest` | Float32Array | this year's harvest multiplier |
| `foodRatio` | Float32Array | food available / needed, last month |
| `output` | Float32Array | economic output index, value units/yr |
| `surplus` | Float32Array | annual production − population need (+ exportable, − import need): **the hook for trade** |
| `stabTarget` | Float32Array | stability the causes pull toward |

Static inputs live in `EconData` (not in saves): `pop0, dev0, capFarm, capPastoral, capMarine, capMaterials, cluster, adjacency (CSR)`.

## 4. Mechanics (all constants in `ECON`, all assumptions)

The economy system acts on the **first day of each month** (settling the month just ended; `dt = days/365`). On 1 January it first draws harvests and updates development.
Fixed order, acyclic (each loop-closing dependency reads last month's value):

1. **Capacity** `K0 = (farm + pastoral + marine) × devMult(dev)`, `devMult = 0.75 + 0.5·dev/100`.
2. **Production** (rations/yr) `prod = K0 × labour × stabMult(stability) × harvest`; `labour = min(1, pop / (0.6·K0))`; `stabMult = 0.85 + 0.15·stab/100`.
3. **Food balance** `need = pop·dt`, `supply = prod·dt`. Surplus goes to the granary (cap 0.25·pop, 10 %/yr spoilage); a deficit draws the granary first. `foodRatio = (supply + draw)/need`.
4. **Population** `g = ratio ≥ 1 ? 0.008·min(1,(ratio−1)/0.5) : −0.30·(1−ratio)`, minus `0.004·crowding` (`crowding` ramps 0→1 as pop/K0 goes 0.7→1.0). `pop ← max(100, pop·(1+g·dt))`. The crowding term is a **lumped density-dependent mortality proxy**; specific diseases and epidemics are *not* modelled.
5. **Migration** (distress only): a province with `foodRatio < 1` sends `pop · 0.08 · (1−ratio) · dt` people to adjacent provinces with `foodRatio ≥ 1` and spare room (`0.9·K0 − pop`), split in proportion to room, capped at half the receivers' combined room. Room is tracked live so several senders cannot overfill one receiver (`migrateDistress`, exported; fixed in review). Conserves people (tested). No sea migration; adjacency is the map's land adjacency.
6. **Output** `output = prod + 2.0·materials + 3000·transit`; `materials = capMaterials·devMult·labour·stabMult`; `transit` = half of the trade flow on each edge touching the province's trade nodes (from the last trade update).
7. **Stability** moves 15 % of the gap to its target each month, at most 3 points: `target = 70 − 45·clamp(1−ratio) − 15·crowding + 10·clamp(output/pop/1.1 − 1, ±0.5)`. Causes implemented: **food shortage, crowding (population pressure), economic conditions**. Not implemented because no data or mechanic exists: taxation, legitimacy, war.
8. **Annual** (1 Jan): harvest = `1 + 0.10·z_region + 0.10·z_local` clamped to 0.4..1.35, with `z ~ N(0,1)` from three seeded uniform draws each (16 regional clusters first, then provinces, fixed order). Development `+0.10` if stability ≥ 50, food ratio ≥ 1 and pop/K0 ≥ 0.8; `−0.05` if stability < 30.
9. **Events**: `FAMINE` fires once when the food ratio drops below 0.7 from above. Emitted only; the UI does not show it yet.

Integration chain: population → food need → shortage → stability → trade-edge security (existing trade code reads `provinceStability`) → routes/flows → transit commerce → output → stability's economic term. Weak gains plus monthly lag; 900-year runs are bounded.

**Trade ↔ economy honesty:** trade now raises provincial output (transit commerce), and `econ.surplus` exposes each province's food surplus/deficit. **Trade does not yet move food**: demands are still the 5 placeholder demands and nothing converts `surplus` into demands. The `3000` value-per-flow scale is arbitrary because the flows are placeholder volumes.

## 5. Save schema migration 2 → 3

`MIGRATIONS[2]` adds an `econ` block of correct length with `ready = 0`. `deserialize` rejects a block whose array lengths differ from `provinceCount`, and (added in review) any save with NaN/Infinity/negative/out-of-range economy or stability values. `Game.load` sees `ready == 0` and calls `projectLegacy()`:

- v2 recorded no population, so any number is a model output. Seeding the 610 values under a later date would misrepresent the campaign (this was a defect in the first M2 commit, fixed in review).
- Instead a scratch world with the same seed is advanced **economy-only from 1 Jan 610 to the save's tick** (trade flows frozen at their initial values; ~0.15 ms per simulated year) and its economy and stability replace the placeholders. The save's own date, owners, trade closures, infrastructure and RNG-independent data are kept; `provinceStability` from v2 (a random walk) is discarded; **`rngState` is kept exactly as saved** (the projection uses mean harvests and consumes no random numbers; corrective pass).
- The world is flagged `econ.projected = 1` (persists in v3 saves). The UI shows a one-time toast ("Save upgraded: ... model projection from 610 ...") and a permanent note in the province panel.
- A projection tracks, but is not identical to, a full simulation of the same years (tested within 2 % on total population). It is not a record of what happened in that campaign.

Stability is serialised as Float32 (v2 values were integers). A v1 save migrates through 1→2→3.

## 6. Tests (actual results)

`npm run check`: boundary lint OK, both `tsc` projects OK, **83 tests, 83 pass, 0 fail** (25 before M2; economy, review, RNG-migration and validation tests added; one random-walk test removed). Raw TAP output: `docs/evidence/m2_test_output_tap.txt`; line/branch coverage (Node test coverage via tsx): `docs/evidence/coverage.txt` (economy.ts 100 % lines / 89 % branches, save.ts 100 % / 97 %, game.ts 95 % / 87 %; UI and renderer are not imported by tests and are not covered).

Browser checks (Playwright Chromium with iPhone emulation, **not real Safari**): panel renders and updates live; a v2 app's IndexedDB autosave is upgraded by the M2 build through the real service-worker update path (`docs/evidence/browser_upgrade_e2e.txt`); a genuine year-811 v2 save imports through the UI (`docs/evidence/browser_import_v2_year811.txt`).

## 7. Performance (Node 22, this sandbox; not an iPhone)

| Measurement | Result |
|---|---|
| Economy system alone, 900 simulated years, 150 provinces | 134 ms total (0.15 ms/year) |
| Full game (economy + trade), 900 years | 13.1 s total, 14.6 ms/year (≈ 40 µs/tick); worst year 37 ms. Cost is dominated by the weekly trade Dijkstra, unchanged from before M2 |
| Per tick (3 years sampled) | median 0.0003 ms, p99 0.61 ms, max 1.0 ms (a trade-update tick) |
| Economy, 5000 provinces × 1 year (synthetic) | ≈ 3–4 ms |
| Legacy v2 upgrade (load + projection) | 14 ms (year 611), 57 ms (year 811), 108 ms (year 1500); `docs/evidence/projection_cost.txt` |
| Heap after 100 / 450 / 900 years | 12.2 / 12.2 / 12.2 MB (start 12.0) |
| Save size | 17.0 KB at start, 21.9 KB at year 1510 |
| Bundle | `web/app.js` 64.6 KB minified (was 55.9 KB); `econ.json` 6.7 KB |

Long-run behaviour on the real map (one 900-year seed-610 run): population 124 M → 172 M (about +0.04 %/yr), development rises linearly and is pinned at 100 in every province by ~year 1400 (see M2_REVIEW.md), average stability 68 → 66, 296 FAMINE events in 900 years across 150 provinces. Treat these as outputs of assumptions, not as history.

## 8. Known limitations

- Everything numeric is an assumption (see §1). Visible implausibilities, not checked against any source: Byzantine core total looks low (5.0 M over 14 provinces), the Nubian Nile province is large (7.4 M, because its whole 1.06 M km² area gets floodplain density; see M2_REVIEW.md), steppe and desert densities are crude. Regional intensity multipliers are guesses.
- No specific diseases or epidemics, no seasons (production is spread evenly across months), no urban/rural split, no culture or religion.
- Stability responds weakly (observed range ≈ 54–72); trade security therefore moves little. Taxation, legitimacy, war and rulers are absent, so stability has only three causes. Ownership does not affect the economy.
- Trade does not carry food; `econ.surplus` is unused by trade; demands are placeholders; the transit commerce scale is arbitrary.
- Migration is land-adjacent and distress-only; adjacency ignores mountain barriers.
- Development has one growth rule and one decay rule, no player or AI investment.
- `FAMINE` events are not shown in the UI; there is no population/food overlay.
- Determinism is tested on one JS engine; Float32/Float64 results across engines are not verified. Real iPhone speed and memory are unmeasured.
- Migrated v2 saves get a model projection, not a record (§5).
- Development is pinned at 100 everywhere after ~1400: constant linear gain, no diminishing returns (see M2_REVIEW.md).
- The published GitHub Pages copy (`docs/`) and `main` are not updated.

## 9. Handover for independent review (ChatGPT)

**What to review:** `src/sim/economy.ts` (whole file), `src/persist/save.ts` (migration), `src/app/game.ts` (init order), `tests/economy.test.ts`, `tools/build_econ.py`.

**Claims to verify independently**
1. Determinism: RNG is consumed only in `annual()` (3·(clusters+provinces) draws per 1 January, fixed order); no wall clock or `Math.random` (the boundary linter enforces this for `src/sim`).
2. Acyclic update order inside `monthly()`; stability used for production is last month's value.
3. Conservation in migration (`delta` array applied after all flows are computed).
4. Bounded state: no array grows; a 900-year run keeps constant save size.
5. Migration 2→3 correctness and that `Game.load` initialises `ready == 0` worlds.
6. Honest labelling: no UI string or data field claims historical accuracy.

**Questions where outside judgement is wanted**
- Is the logistic-like food-ratio growth model plausible, or should growth depend on pop/K0 directly?
- Are the stability weights (45 / 15 / 10, rate 0.15, max step 3) sensible, given a very narrow observed range?
- Best way to calibrate starting populations honestly (which sources to consult first, and per-province versus per-region anchors).
- How to design the trade ↔ food link (demands from `surplus`) without creating oscillation.
- Whether monthly granularity and 16 climate clusters are adequate.

**Run it:** `npm install && npm run check` (83 tests); regenerate data with `python3 -I tools/build_web_data.py && python3 -I tools/build_econ.py`; build with `npm run build:web`; serve with `npm run serve`.
