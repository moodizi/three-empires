# M2 corrective pass

Branch `m2-population-economy`. `main` untouched, nothing deployed. Raw outputs in `docs/evidence/`.
Test counts: **83 tests, 83 pass, 0 fail** (was 51). Commands and outputs are listed in the final report and in `docs/evidence/m2_test_output_tap.txt`, `checks.txt`, `coverage.txt`.

## Issues, causes, fixes

| # | Issue | Root cause | Fix (files) | Regression tests |
|---|---|---|---|---|
| 1 | Upgrading a v2 save changed the campaign's future random outcomes | `projectLegacy` copied `rngState` from a scratch world that had consumed draws for harvests | `EconomySystem.project()` advances a scratch world with **mean harvest = 1 and no RNG**; only `econ` and `provinceStability` are copied; invariant throws if `rngState` changes (`src/sim/economy.ts`, `src/app/game.ts`) | `tests/rng_migration.test.ts`: rngState unchanged, next 20 draws identical, first real consumer (next 1 Jan harvest) equals an independent reconstruction and consumes exactly 3*(16+150) draws, projection consumes none, two upgrades byte-identical. Failed 5 of 8 before the fix |
| 2 | `validateEcon` too weak | only some ranges checked; no raw-type check before typed-array coercion (null -> 0) | `validateRaw` (raw JSON: types, integers, lengths, ranges) and `econInvariantError` (model-derived limits) in `src/persist/save.ts`, `src/sim/economy.ts` | `tests/validation.test.ts` |
| 3 | `buildEconData` accepted bad datasets | no id/cluster/neighbour checks; Int16 cluster ids would truncate | strict ids 1..n unique, all provinces have a record, cluster integer 0..32767, neighbours valid, unique, non-self, symmetric, clear errors (`src/sim/economy.ts`) | `tests/validation.test.ts` (ids, duplicates, missing, clusters at 32767/32768, neighbours, real dataset) |

### Limits now enforced (derived from the model, `ECON_LIMITS` in economy.ts)
- harvest in [0.4, 1.35] (`HARVEST_MIN/MAX`); foodRatio in [0, `HARVEST_MAX/LABOUR_SHARE` = 2.25] (production cannot exceed capacity x 1.35, labour floor gives the divisor); stock in [0, 1.1 x 0.25 x pop]; pop finite, >= 0, <= 2 x 1.35 x K0(dev 100) (needs food capacity); dev 0..100; stability 0..100; ready/projected integers 0/1; every array length = provinceCount; owners are real polities.
- Load checks are strictly additional; existing tests were not changed except two data fixtures made well-formed (symmetric neighbours, no self neighbour) and one error-message regex. Valid saves and real-map 900-year runs satisfy every limit (checked every 3 years).

### Mutation checks (tests that fail when the code is broken)
Removing harvest bound, duplicate-id check, cluster range, foodRatio bound, RNG overwrite, asymmetric neighbours, each made a test fail. A "raw null" mutation initially survived because `typeof x !== "number"` and `Number.isFinite(x)` are redundant; removing both fails tests 7 and 8.

## Consequence of the fix (honest difference)
Legacy projections now use mean harvests, so projected totals for v2 saves differ slightly from the earlier report (v2 year-811 import: 140.8 M -> 142.5 M, +1.2 %). Native worlds are unaffected: the 900-year long run is identical line by line (`corrective_pass_comparison.txt`).

## Historical population model review (Part 5) -- no figures changed
Inputs (`tools/build_econ.py`, evidence `docs/evidence/area_vs_productive.txt`): `pop0 = 0.80 x (farm + pastoral + marine) x devMult(40)`, `farm = area x terrain density x region intensity`. **The model confuses nothing by accident but has no habitable-land field: it applies one terrain label to the whole province area.** For huge provinces with a high-density label that overstates farmland.
- Nubia (`lev_nubia`, 1.06 M km2, river class, 9 rations/km2): 7.4 M, 6 % of the world. It is the clearest case of total area treated as productive. Only a narrow Nile strip is arable. Sensitivity (pure arithmetic on the same formula, not a proposed value): if only 10 % of the area counted, 0.9 M. Other provinces with the same effect: `chn_sichuan` (524k km2), `ind_sindh` (402k km2). Only these three exceed 400k km2 with a >= 8/km2 density.
- Byzantine core: 14 provinces, 772k km2, 5.0 M (6.4/km2). Provinces are labelled hills/plateau/mountain, which understates their coastal and valley lowlands; if 10 % of the area were lowland arable, the model's own formula would add about 0.37 M. Direction of error is therefore likely underestimate; size unknown.
- Evidence status: all densities, intensities and `start_fill` are modelling assumptions without source citations (confidence "conjectural"). No external research was done in this pass, so no sourced replacement figures exist, and none were invented or substituted.
- Needed research before any change: sourced habitable/arable area per province (not whole area), regional population estimates for 600s-700s from scholarly demographic literature, and a way to represent sub-province terrain mix (an M3/M5 data-model change).
- Decision: no estimate changed. Changing numbers to satisfy a review without evidence would hide the limitation.

## Remaining limitations
- Safari/WebKit and a physical iPhone were **not tested**; only Chromium (iPhone emulation). Single JS engine verified.
- Projection for legacy saves is a mean-harvest model projection, not a record of that campaign.
- UI/renderer are not covered by unit tests.
- Famine event edge trigger has no hysteresis (minor).
- Service worker updates are re-checked by browsers about daily; "Check for updates" in the app forces it.
- Development saturation deferred: `docs/M5_DEVELOPMENT_REQUIREMENTS.md`.
