# M2 final review package and merge plan

Branch `m2-population-economy`. Commits `198367d` (corrective pass) and `cf8661b` (review docs) are preserved; the routeSig correction is a new commit on top (no history rewritten, no force-push).

## 0. Owner-requested correction after review: `trade.routeSig` validation
**Finding.** `validateRaw` checked `security`, `infra`, `closed`, `flow` against `trade.edgeCount` but only checked the *values* of `routeSig`, not its length.
**One disagreement with the instruction, resolved in favour of the data.** The request said to require exactly `edgeCount` entries. `routeSig` is one signature **per trade demand** (`trade.ts`: `routeSig.length !== demands.length` → reallocated), not per edge. In the real data there are 138 edges and 5 demands; all three genuine v2 fixtures carry 5 entries. An `edgeCount` rule would reject every valid save. The length is therefore checked against the **demand count**.
**Fix.** `src/persist/save.ts`: `routeSig` must be a list (≤ 65535 entries) of integers in 0..4294967295, validated by `numList` before typed-array conversion. `src/app/game.ts` `Game.load`: length must be 0 or exactly the number of trade demands, checked before the world is replaced (0 is legitimate: a migrated v1 save or a world whose trade system has not run; the trade system then sizes it).
**Tests (5 new, `tests/validation.test.ts`):** per-demand length on real saves (and demands ≠ edges); shorter, longer, edgeCount-long and +100 arrays rejected; empty accepted and settles to the right length; invalid values (-1, 1.5, 2^32, 2^53, null, "7", true, {}, [1], "NaN"), missing, wrong type and 70,000 entries rejected, 2^32-1 accepted; a rejected save leaves the same world object, identical state hash, and the game then continues for 2 years exactly like a control game that never saw the bad saves.
**Mutation checks:** removing the length check or the value check each fails 2 tests (`docs/evidence/mutation_testing.txt`, M8, M9).
**Browser (Chromium, iPhone emulation, `docs/evidence/browser_import_rejected_routesig.txt`):** importing a save with a short routeSig and one with routeSig[0] = -1 each shows an error toast and leaves tick, rngState, total population and routeSig length unchanged.
**Full suite after the fix:** 88 tests, 88 pass, 0 fail; boundaries OK; both `tsc` projects clean; upgrade and import e2e pass (`browser_upgrade_e2e.txt`, `browser_import_v2_year811.txt`).

## 1. Verdict
One defect was reported by the owner review (routeSig length, section 0, now fixed); no others were found. Items A–E below were each checked against code and executed tests. M2 meets the acceptance criteria except one the owner already allowed to stay open: Safari and a physical iPhone are untested. **Recommendation: READY FOR REVIEW**, merge only on the owner's explicit approval.

## 2. Defects found over the whole M2 effort
1. v2 save shown with 610 population under a later date → projection, flagged, announced (bd70bdf).
2. Migration receiver overfill → live room tracking (bd70bdf).
3. No save/data validation → added (bd70bdf), strengthened (198367d).
4. Marine capacity scaled by whole province area → √area (bd70bdf).
5. Legacy upgrade overwrote the campaign RNG state → RNG-free projection, rngState preserved (198367d).
6. Weak `validateEcon` (no raw-type check, no upper bounds, no lengths/references) → `validateRaw` + `econInvariantError` + `econDataError` (198367d).
7. `buildEconData` accepted duplicate/missing ids, out-of-range clusters, bad neighbours → strict (198367d).
8. `trade.routeSig` length not validated (owner review) → per-demand length in `Game.load`, uint32 values in `validateRaw` (see section 0).
Hardening only: service-worker precache `cache: "reload"`.
Not defects, documented: development saturation (M5), Nubia/Byzantine assumptions (no habitable-land field).

## 3. Specific checks
**A. RNG.** `tests/rng_migration.test.ts`: rngState unchanged; next 20 draws equal the original stream; the first consumer (next 1 Jan harvest) equals an independent reconstruction and consumes exactly 3·(16+150) draws; the projection consumes none (throws if it did); two upgrades byte-identical; projection touches only `econ` and `provinceStability`.
**B. Validation.** `validateRaw` runs on raw JSON before typed arrays; null/strings/NaN/Infinity rejected (mutation M6b kills it); every econ array length checked; bounds from the model (`ECON_LIMITS`); provinceCount, owners ≤ polity count and econ-vs-map consistency checked in `Game.load`; a rejected save restores the previous world (tested); the three genuine v2 fixtures and the real 900-year run still load/validate.
**C. Migration.** v1 save test loads through 1→2→3 (`review.test.ts`, "old v1 saves load"); v2 fixtures preserve date, owners, closed routes, infrastructure, RNG; projected flag is persisted, toasted and shown in the panel as "model projection", never as simulated history. New test this review: upgraded legacy save → save → load → continue 3 years equals continuing without saving, for all three fixtures.
**D. Integrity** (`docs/evidence/integrity_900y.txt`, real map, 900 years, 10,800 monthly steps): no non-finite values; minimum populated province population 50,000; food stock never negative; max food ratio 1.712 (limit 2.25); max output per person 5.2 value units; 0 invariant violations (checked every 3 years); 292 FAMINE events over 132 provinces, max 7 per province, **0 re-fires within 3 months** of the previous one (the edge trigger holds, no flicker); stability direction reversals 8.5% of moves (mostly harvest-year shocks, no sustained oscillation). 16 monthly stability moves above 3 points appeared; they are sampling artefacts (the 30-day sampling window sometimes spans two monthly settlements, each ≤ 3), not a cap violation. Conservation: `migrateDistress` conserves people (tested incl. overfill regression, fuzz of 40 worlds / 300 years). Development saturation: confirmed, documented, deferred to M5.
**E. Historical honesty.** Every economic record is `basis: "model"`, confidence "conjectural". Docs state no provincial figure is a sourced estimate. No figures were changed or invented in this review.

## 4. Tests
`tsx --test tests/*.test.ts`: 80 pass at 198367d; with the continuation test and the routeSig tests: 88 tests, 88 pass, 0 fail. Raw output: `docs/evidence/m2_test_output_tap.txt`. Mutation evidence: `docs/evidence/mutation_testing.txt`. Fixtures: `docs/evidence/v2_fixture_generation.md`.

## 5. Remaining risks
Safari/WebKit and physical iPhone untested (Chromium only). Legacy upgrade is a model projection. Tuning constants are unsourced. UI/renderer not unit-tested. Mutation testing was manual (8 mutants). Service worker update latency (~daily, or "Check for updates").

## 6. Merge plan (nothing done; awaiting approval)
- **What enters main:** `git diff dd87712..m2-population-economy` = 43+ files: M2 economy and strict validation (`src/sim/economy.ts`, `src/persist/save.ts`, `src/app/game.ts`, UI/main), schema v3, economy data (`data/econ`, `web/data/econ.json`, `tools/build_econ.py`), rebuilt `web/app.js` and `web/sw.js`, tests and three v2 fixtures, docs and evidence.
- **Method:** `git merge --no-ff m2-population-economy` (keeps bd70bdf, 198367d and history), after confirming `git ls-remote` main is still `dd87712` and CI `check.yml` is green on the branch head.
- **Important:** a push to `main` triggers `pages.yml`, which runs `npm run check`, rebuilds and **deploys the live site**. Merging is therefore also the deployment. Players with v2 autosaves are upgraded on their next visit after the service worker updates (the in-app "Check for updates" forces it).
- **Rollback:** `git revert -m 1 <merge commit>` on main (no force-push); v3 saves already written by the new build would not load in the old build (schema 3 > 2), so a rollback after users have saved on v3 loses those saves. Export-save before rolling back.
