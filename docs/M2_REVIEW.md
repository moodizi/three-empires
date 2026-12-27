# M2 pre-merge verification — answers and evidence

> Superseded in part by `docs/M2_CORRECTIVE_PASS.md`: the legacy-upgrade RNG behaviour and the save/data validation described below were corrected there (rngState is now preserved; projection uses mean harvests).

Branch `m2-population-economy`. `main` is untouched. Raw outputs are in `docs/evidence/`. Everything below was run in this sandbox (Node 22, Python 3.13, headless Chromium with iPhone emulation). **Not verified:** real iPhone/Safari behaviour, and the user's own IndexedDB saves (not accessible from here; see Q1).

## Defects found and fixed in this review

| # | Defect | Fix | Evidence |
|---|---|---|---|
| 1 | **A v2 save from a later date was given the 610 starting population under its later date** (silent misrepresentation). | `Game.projectLegacy()`: economy is projected through the model from 610 to the save's tick, flagged `econ.projected = 1`, announced by a one-time toast and a permanent panel note. | `tests/review.test.ts` (3 fixtures), `browser_upgrade_e2e.txt`, `browser_import_v2_year811.txt` |
| 2 | **Migration could overfill a neighbour**: room was computed once, so several starving provinces could each send up to half the receiver's room in the same month. | `migrateDistress` tracks room live. Regression test fails against the old code (mutation-checked). | `review.test.ts` "several starving provinces…" |
| 3 | Saves/data with NaN, negative or out-of-range economy values were accepted. | `validateEcon` on load; `buildEconData` rejects non-finite/negative values and populations without food capacity. | `review.test.ts` "damaged or hand-edited saves…" |
| 4 | **Marine capacity scaled with a coastal province's whole area**, so large, mostly inland provinces (Axum, Volga steppe, Mauretania) got fishing food from their interior. | Data tool: `450·√area` for coastal provinces (coast length grows ~ with √area) plus the existing per-km² bonus for coast/island terrain. Total barely moves (124.4 M → 124.0 M); not tuned to a target. | `docs/evidence/reproducibility.txt`, tool diff |
| 5 | Hardening (not a reproduced failure): service-worker precache could, in principle, store files from the browser HTTP cache. | `cache: "reload"` on precache requests. (My first edit of this line contained a syntax error that broke the SW; the browser test caught it and it is fixed. The final SW passes the upgrade test.) | `browser_upgrade_e2e.txt` |

Not changed: anything else. In particular the growth, stability and development rules were left as they were (see Q4, Q6).

## Q1. Does migration v2 → v3 work with actual existing campaign saves?

I cannot read saves on the user's phone. What was verified instead:
- Three **genuine v2 files produced by the pre-M2 code on `main`** (`tests/fixtures/saves/v2_tick0.json`, `v2_tick400.json`, `v2_tick_year810_closed_edge.json`; schema 2 verified by a test). Each loads, keeps tick/date/seed, owners, closed routes and infrastructure exactly, ends with `ready = 1`, `projected = 1`, valid stability, survives 50 further simulated years, and re-saves as v3 with the flag intact.
- **Real browser path**: the v2 app (built from `main`) played in a persistent Chromium profile and wrote its autosave to IndexedDB (schema 2, 17 July 610, one closed route). The server was then switched to the M2 build on the same origin; the old service worker was still active. The in-app "Check for updates" installed the new build; after a reload the M2 app resumed the same autosave: schema 3, same tick and date, identical owners, closed-route and infrastructure arrays, upgrade toast shown once, panel note shown, autosave rewritten as v3, flag persists across reload, no console errors (`browser_upgrade_e2e.txt`).
- A genuine year-811 v2 file imported through the UI: date 5 February 811 AD preserved, one closed route preserved, toast shown, population 140.8 M (the model's projection; a fresh game is 124.0 M) (`browser_import_v2_year811.txt`).
- Note (pre-existing, not M2): browsers re-check `sw.js` on navigation at most about once a day, so a player gets a new build when the browser's own check runs or after "Check for updates"; the old build keeps running from cache until then.

## Q2. Does migration misrepresent the date or historical population?

The first M2 commit did (Defect 1). Now: the date comes from the save untouched. Population is **not** a historical or campaign record: v2 stored no population, so the value is the model's projection from the 610 assumptions, which is flagged in state, announced once, and labelled in the panel ("a model projection from 610, not a record of the campaign"). Test: for the year-811 save, fewer than 10 of 150 provinces still equal their 610 values, and the projected total is within 2 % of a full simulation of the same years. Caveat: ownership changes made in a v2 campaign do not affect the projection (ownership has no economic effect yet), and closures do not either (trade flows are frozen at initial values during projection).

## Q3. Population conservation

- Migration: `migrateDistress` is exported and tested on 500 random worlds (3–27 provinces, ratios and fill random): total conserved within 1e-9 relative, no negative values, no receiver pushed above `0.9·capacity`, no sender below the floor. Regression test for the multi-sender overfill case (fails on the old code).
- Growth: one-month test with migration off: the change in total population equals Σ `pop·g·dt` to 1e-6 relative.
- Not conserved by design: famine mortality, crowding mortality and the 100-person floor (the floor can add up to 100 people to a province that would fall below it).
- Not applicable: nothing else moves population.

## Q4. Pathological edge cases in food and stability

Audited, with outcome:
- `need = pop·dt`: pop > 0 and dt > 0 whenever evaluated, so no division by zero; provinces with `pop ≤ 0` or zero capacity are skipped (pop 0 stays 0). Data with population but no capacity is now rejected at load.
- Tiny populations: production scales with population below 60 % of capacity, so the food ratio is about 1.6 at normal harvest (never zero); recovery is possible.
- Zero food: harvest is clamped ≥ 0.4 so production never reaches 0; the worst-case famine mortality is 30 %/yr·dt, so `1 + g·dt ≥ 0.97`.
- Granary: draw ≤ stock, so stock ≥ 0; cap scales with population.
- Stability target is clamped; the per-month step is clamped to ±3; output per person is clamped through the ±0.5 economic term; stability multiplies production by at least 0.85, so the stability ↔ food loop has gain < 1 and cannot run away (fuzz and 900-year runs bounded).
- Migration: see Defect 2; migrants cannot leave a province below the floor.
- Known mild issue, not fixed: `FAMINE` is edge-triggered on a monthly ratio with no hysteresis, so a province hovering around 0.7 can raise repeated events. Events are not shown in the UI.
- Known modelling limit: one harvest draw per year applies to all 12 months; a very bad harvest is partly buffered by a granary of only 3 months.

## Q5. Can a long campaign produce negative, infinite or NaN values?

Not in anything tested, and bad input is rejected:
- 40 fuzzed worlds (capacities 1e2–1e9, fill 0.01–2.5, random adjacency/clusters) × 300 years, checked every 6 months.
- The real map: 6 seeds × 900 years economy-only checked every 3 months, plus a full game (economy + trade) for 900 years checked every 10 years. Every value finite and within its bound (pop ≥ 0, dev 0–100, stock ≥ 0, harvest 0.4–1.35, stability 0–100).
- Saves with NaN/strings/negatives/out-of-range values are refused (6 cases tested).
- Memory: heap 12.0 → 12.2 MB over 900 years; save size 17.0 → 21.9 KB (`perf.txt`).
This is evidence on one engine (V8), not a proof.

## Q6. Is development pinned at 100 intentional?

The **cap** is intentional; the **pinning is not designed behaviour, it is a consequence** of a constant linear gain (+0.10/yr) with no diminishing returns whenever a province is stable, fed and at ≥ 80 % of capacity. In the real map about 140 of 150 provinces satisfy that condition at any time, so mean development rises linearly 40 → 100 and every province is pinned between about 1310 and 1410 (`dev_pinning.txt`: 146/150 pinned in 1310, 150/150 from 1410). Consequences: after about 1400 development carries no information and food capacity is flat (the ceiling is +32 % over the 610 value: 1.25 / 0.95). I left it unchanged because it is a modelling choice rather than a malfunction, but it is a limitation to resolve in M5 (e.g. gain ∝ (1 − dev/100), era-dependent ceilings, or costs).

## Q7. Why is Nubia high and the Byzantine core low?

Full tables: `docs/evidence/nubia_byzantine.txt`. All numbers are assumptions.
- **Nubia**: `lev_nubia` is one province of **1.06 million km²** carrying a single terrain label, "river" (9 rations/km² × regional factor 1.0). The whole area is treated as Nile-floodplain farmland, giving 9.5 M rations of farm capacity and a starting population of **7.4 M**, 57 % of the Levant/Egypt/Nile region's total and more than the whole Byzantine core. The real habitable strip is a small part of that area. This is an **over-estimate caused by modelling resolution** (one terrain class per province, provinces built by cost-surface fill). It is not a sourced figure.
- **Byzantine core**: 14 provinces, 772 thousand km², **5.0 M** (6.4/km²). Most of the area is labelled hills, plateau or mountain (2.4–5.5/km² versus 11 for plain); fertile pockets inside such provinces are not represented, and there is no urban or fiscal intensification term. This is probably an **under-estimate relative to common expectations**; I have not checked it against any source and do not claim a number.
- Fixing either properly needs per-province habitable-land data from sources. Inventing it would violate the project rule against unsourced precision, so I did not adjust them. Recommended: these two provinces first when sources are consulted.

## Q8. Is the generated economic data reproducible?

Yes. `tools/build_econ.py` has no randomness, time or environment inputs and reads only `web/data/map.json`. Three consecutive runs produced byte-identical `data/econ/provinces_610.json` (sha256 `049b9276…f757`) and `web/data/econ.json` (`43b30cb8…a4e3`); the map pipeline (`build_web_data.py`) was also rerun and left `map.json` unchanged (`d4930969…03d5`) (`reproducibility.txt`). A test checks that `econ.json` equals `provinces_610.json` field by field and that every `pop0` follows the documented formula from its own recorded capacities. Not verified: reproducibility across different Python versions.

## Q9. Evidence for all reported tests

- `docs/evidence/m2_test_output_tap.txt`: full TAP output: **51 tests, 51 pass, 0 fail** at that time (now 80; see `docs/M2_CORRECTIVE_PASS.md`) (suites 0, cancelled 0, skipped 0), 57.6 s with coverage instrumentation.
- `docs/evidence/checks.txt`: boundary lint OK, `tsc` (sim and app) OK, the test summary.
- `docs/evidence/coverage.txt`: all files 95.2 % lines, 94.5 % branches; `economy.ts` 100 % / 87 %; `save.ts` 100 % / 95 %; `game.ts` 95 % / 87 %. UI and renderer are not exercised by the unit tests (covered only by the browser scripts).
- Browser: `browser_upgrade_e2e.txt`, `browser_import_v2_year811.txt` (Chromium emulation, not Safari).
- Performance and long runs: `perf.txt`, `long_run_900y.txt`, `projection_cost.txt`.
- Mutation check: reverting Defect 2's fix makes exactly one test fail (the regression test); the 500-trial random test does **not** detect it, so the regression test is the real guard.
- Still not tested: UI code paths, real iPhone, other JS engines, a first-visit user with no service worker updating across the M2 deploy beyond the Chromium run above.

## Merge readiness

`main` is unchanged; the branch is ready for independent review. Merging would also require regenerating the `docs/` site copy for GitHub Pages (not done here, on purpose).
