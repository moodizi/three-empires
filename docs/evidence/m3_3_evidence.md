# M3.3 evidence: rulers, heirs, succession, legitimacy, crisis, houses

Branch `m3-political-simulation`. Implements design §8 (annual step on 1 January after the economy's annual step; monthly legitimacy and crisis countdown). Rebellion, claims and collapse are not implemented (M3.4). All demographic and political constants are unsourced model assumptions.

## Results (this sandbox)
- `tsc` clean, boundary linter OK, **163/163 tests** (151 before; 12 new in `tests/rulers.test.ts`). M2 zero-modifier regressions still pass (coupling off: golden digests).
- 900-year run (`m3_3_longrun.txt`): 2,045 successions (about one per 21 years per state), 420 contested (21%), 199 regencies (child rulers), 197 heirless fallbacks (new house plus crisis), 576 new houses, 573 extinct houses freed; live houses stay at 48–53; **no capacity/person/house overflow**; structure and house-accounting invariants hold at every checkpoint (and every 5 years in the 300-year test). Ruler ages stay 18–74; median legitimacy 53–56.
- Mutation checks (16): 15 killed directly (eldest-heir choice, adult age, regency, crisis timer, contest legitimacy/rival terms, succession shock, hazard, heir-death accounting, birth cap, extinct-house sweep, regency end, crisis countdown, legitimacy rate limit, annual-only gating); one survivor is an equivalent mutant (a redundant assignment).
- Save/load in the middle of a crisis continues identically; same seed gives identical political histories; another seed differs.

## Rules as built
Hereditary kinds: eldest **adult** (≥16) heir; only a minor ⇒ child ruler with `regency = 1` (−15 administration) until 16; no heir ⇒ elective fallback with a **new house** and a crisis (timer `6 + floor(24·(1 − adminEff/100))` months, capped 30). Elective kinds: adult heirs plus one generated notable; the highest administration wins (keyed tie-break); a winning notable founds a new house. Contest probability `0.05 + 0.25(1−L/100) + 0.10·rivals`, max 0.6: a contest sets a crisis and costs 10 legitimacy. Every succession costs 8 legitimacy, adjusted by `+3·(ability − 5.5)`. Monthly legitimacy target `50 + 3(admin−5.5) + min(10, reign/3) + 0.25(meanStab − 60) − 20·crisis − 15·fiscalPressure`, moved at 10% of the gap, at most 2 points per year-rate step. Randomness is keyed (DEATH, HEIR, ELECT, CONTEST) and independent of the campaign stream.

## Deviations from the design (flagged)
1. **Births added.** The design generated heirs only at the start, which would make every dynasty extinct within a few generations. Rulers aged 20–50 now have a yearly chance (12% hereditary, 6% elective, up to 3/2 heirs) of an heir. Rates are assumptions.
2. **Reign history ring not implemented** (no consumer yet); `crisisMonths` added to the schema (unreleased v4).
3. Claims-based reunification (§8.2) waits for claims (M3.4); until then heirless hereditary states use the elective fallback.
4. The pool tail is zeroed on removal so saved and live states hash identically (found by the save/load test).

## Findings to report, not hide
- **Stability level moved.** Mean provincial stability in the 900-year run is now ≈ 52.5 (minimum 35), against ≈ 60–62 in M3.2 with static legitimacy. Legitimacy settles near 54 (below `L_REF` 60) and `MOD_BIAS` was calibrated at the starting legitimacy, so the typical state now carries a small negative modifier. This is a calibration item for M3.6 (the bias is not retuned here, per the design's rule).
- 28% of successions produce a new house (heirless fallback or an elective notable winning): a high dynasty-turnover rate that M3.6 should review.
- Coupled baseline digests changed by design and are re-pinned: 1 y `ea64d563`, 10 y `163c67b0`, 100 y `baf421a8`, 300 y `87a2f98d`, 900 y `ba46d38e`.
- The panel now states that rulers die and successions follow model rules; capitals are still an uncited proposed list.
