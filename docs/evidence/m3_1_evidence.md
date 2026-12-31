# M3.1 evidence: starting political world and finance (stability coupling OFF)

Branch `m3-political-simulation`. Implements design §4 (initialisation), §5 (finance), the fixed tax rule, and a read-only Government panel. **`stabMod` stays 0; the polity system writes only `WorldState.polity`, so M2 results are unchanged.**

## Results (this sandbox)
- `tsc` (both configs) clean, boundary linter OK, **140/140 tests** (115 before). M2 golden digests unchanged at 0/1/10/100/300/900 years with the polity system registered (`golden_m2.test.ts` unmodified, passing); a fresh game reaches `70be375b` at 100 years.
- Calibration gate (§5.3): **45 of 48 states (93.8%) have a balance-point tax rate in [4%, 20%]** (gate: ≥ 90%); min 9.0%, median 10.8%, max 29.1%. Outliers: the Byzantine Empire 29.1% and the Sasanian Empire 26.0% (large, far-flung states with high distance losses) and one other. Reported, not tuned. Full probe: `m3_1_probe.txt`.
- 900-year run (probe): tax median stays 8.6–10.8%; no state sits at the cap; one state was underfunded around year 300 and wrote off 357 value units of debt in total; corruption decays to ~0 within ~50 years for most states (see limitations).
- Conservation (every polity, 150 simulated years, checked every year): `Δbalance = inflow − paid + writtenOff` within 1e-6 relative; invariants (hard debt cap, tax band, φ/arrears/corruption in 0..1, finite values) hold every year.
- Cost (Node, median of 3): 13.79 ms per simulated year without the polity system, 14.09 ms with it: **+0.30 ms/yr**, slightly above the design's 0.2 ms budget (a 2% difference, at the edge of measurement noise); heap flat over 400 further years (negative growth after GC).
- Save: ~34 KB typical at a mid-game tick (full world including M2 state); polity block validated on load as in M3.0c.
- Browser (headless Chromium, 390x780): Government panel renders for Constantinople (Byzantine), a Sui province, and "Stateless land" for a commons province; 30 simulated years later it updates; save/load round trip in the page works; no console errors. Not tested in Safari/on an iPhone.

## Deviations from the design text (all deliberate, flagged)
1. **Debt cap repudiation.** §5.5 says `balance' ≥ −cap` always, but the cap is `1.0·revEMA`, and revEMA can fall faster than debt can be paid. Implemented: after updating revEMA, any debt above the new cap is **written off** (a default), recorded in a per-polity cumulative `writtenOff` (saved) so conservation is exact: `Δbalance = inflow − paid + writtenOff`. This keeps the hard invariant and makes the default visible instead of hiding it.
2. **State additions to schema v4** (never released, so no migration cost): `phi`, `arrears`, `writtenOff` per slot and a `projected` flag, which the design implied but did not list.
3. **`ADMIN_FIXED = 4000` value units per province per year** (the design said "small and nonzero"). Mean provincial output at 610 is ≈ 1.26 M, so it is ≈ 0.3%: it only matters for a state with no output.
4. **Legitimacy is static** in M3.1 (as the gate says); corruption does evolve (§5.4). A state with no provinces is skipped (not collapsed) until M3.4.
5. Non-finite or negative economic inputs are treated as zero by the ledger (guard), so a corrupted value cannot propagate.

## Initialisation (§4) as implemented
Keyed RNG (domain INIT, key = slot|gen<<8, tick): ruler age triangular 18..70, accession age, ability `clamp(round(5.5+2N),1,10)`, house, heirs (hereditary: up to 3; elective kinds: up to 2 at half the expectation; only heirs already born by the start tick), legitimacy `L0` formula, corruption 0.2, balance-point tax rate, balance `0.25·spendDemand`, `revEMA/spendEMA` from tick-0 flows. Capital = the approved sourced list when the state still owns that province; otherwise its most populous province (tested). A pre-M3 save upgraded at a later tick gets the political state **generated from that save's own economy**, `polity.projected = 1`, with a one-time notice and a permanent panel note. It consumes no campaign randomness (rngState asserted unchanged).
Nothing carries personal names; the panel says "Ruler of <polity> (model)".

## Mutation checks (finance/init), 16 mutants
Killed: debt-cap repudiation removed, cap ignored in payment, tax step sign, non-finite guard, foreign-crossing penalty, init tax clamp, fund-effectiveness term, corruption term, distance-loss term, arrears update, spend distance term, owner-change recompute, TRB processing, balance-point balance, corruption dynamics, capital fallback. Four survived the first test set (fund effectiveness, corruption term, distance loss, spend distance) plus two that a vacuous test hid (TRB skip, corruption update); I added formula-pinning tests (independent restatement of §5.3) and a real-map TRB test, and re-ran: all killed.

## Limitations
Rulers do not age out or die and legitimacy does not move (M3.3); taxes and fiscal pressure do not affect stability (M3.2); no rebellion, collapse or formation (M3.4/M3.5). All constants are unsourced model assumptions. Corruption collapses to ~0 for most states within decades because `C_DOWN·adminEff` exceeds `C_UP·(1−L)` at the starting legitimacy: a calibration item for M3.6, not a result. Capitals carry no per-record citations yet. The 0.3 ms/yr cost is slightly over budget.
