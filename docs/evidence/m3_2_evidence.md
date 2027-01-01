# M3.2 evidence: stability coupling (legitimacy, rulers and rebellion still static)

Branch `m3-political-simulation`. One additive input into M2: `stabilityTarget'(…, mod) = clamp(T2_unclamped + mod, 0, 100)`, `mod = stabMod[p]` written by the polity step from the final state of the previous month (design §6). Constants are model assumptions; `MOD_BIAS = −1.44` was chosen **once** so that the per-state median modifier at the 610 start is 0 (unbiased per-state median was +1.443; measured median after bias 0.003). I used the per-state median rather than the per-province median: the province median (−8.97) is dominated by the three large empires' high tax rates and would have pushed all 45 small states up by ~9 points.

## Zero-modifier regression (design §6 items 2–6)
- Item 2 (polity system not registered): digests at 10 y and 100 y equal the golden values `2ded93e0`, `70be375b`.
- Item 3 (registered, all coupling constants 0): same digests, `stabMod` exactly 0, and the six golden digests in `golden_m2.test.ts` (now built with `COUPLING_OFF`) pass at 0/1/10/100/300/900 years.
- Item 4: `stabilityTarget(r,c,o,0) === stabilityTarget(r,c,o) ===` an independent restatement of the M2 formula over 20,000 random inputs.
- Item 5: a static test asserts `economy.ts` mentions polity state exactly once, as `state.polity.stabMod[i]`; trade/sim/state never read polity.
- Item 6: the M2 suite passes with one justified change: `review.test.ts` compares the legacy *projection* (an M2-only model) with an M2-only game (`COUPLING_OFF`), not with the coupled game (the 2% tolerance was exceeded at 2.4% by design differences). Nothing removed or weakened. **Total 151/151 tests** (140 before).

## Behaviour (real map, seed 610; `m3_2_baseline_report.txt`)
- Coupled baseline digests (new default, pinned): 1 y `5914764a`, 10 y `b75ad9e1`, 100 y `3e8375d5`, 300 y `de9e6a92`, 900 y `10e95cff`.
- `stabMod` over 300 years stays in [−24.4, +8.0] (bounds −25/+10 never violated; TRB-owned and unowned provinces exactly 0). The Sui empire is the most penalised state throughout (−11 at start: 23% tax rate, weak ruler); the median state stays ≈ 0.
- Mean provincial stability: 63.6 (year 1) → ~60–62 thereafter; minimum 29 at year 300 (one province below 35), 36 at year 900. **No runaway**: no province collapses to zero, no state-wide spiral in 900 years.
- Shock test (§6 gate): a ±10 shock on every province of all well-run states (≥ 30 states) decays from a mean deviation of 10.0 to 0.42 (+10) / 0.47 (−10) after 20 years; the peak never exceeds the initial deviation (8.5).
- Causal tests (controlled world, terms pinned): higher tax lowers the modifier; legitimacy up raises it; crisis lowers it; debt at the cap lowers it; better administration raises it; a failing state clamps near −25 and a model-best state stays ≤ +10.

## Limits
Legitimacy, ruler ability and crisis are still static (M3.3), so the coupling currently moves mostly through tax rate and fiscal pressure: the modifier is a function of taxes and the starting ruler. Loading an old save into a game with a different coupling configuration is not supported: the coupling constants are code, not save data. Legacy (pre-M2) save projections are M2-only by construction. All constants unsourced.
