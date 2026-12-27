# M5 planning note: development saturation (deferred, not implemented)

Status: **requirement recorded; M2 mechanics deliberately unchanged.**

## Observation (measured, `docs/evidence/dev_pinning.txt`, `long_run_900y.txt`)
Development rises +0.10/yr in any province with stability >= 50, food ratio >= 1 and pop/capacity >= 0.8. About 140 of 150 provinces satisfy this almost permanently, so mean development goes 40 -> 100 and is pinned at 100 everywhere by about 1410 (146/150 pinned in 1310).

## Gameplay impact
- Regions converge: a frontier steppe province and the Nile delta end at the same development, so development stops telling the player where anything is better.
- Development stops being a decision or a reward. Nothing costs anything, nothing competes for it.
- The capacity multiplier `0.75 + 0.5*dev/100` is therefore effectively a fixed time-based +25 % ramp for everyone, which also removes late-game variety in growth and output.
- Once pinned, later systems (taxation, buildings, tech) have no development signal to build on.

## M5 must investigate (do not implement before design review)
1. Diminishing returns on development as it approaches the ceiling.
2. Increasing marginal cost, e.g. an investment or labour cost per development point.
3. Regional ceilings from geography and resources (soil, water, climate, minerals).
4. Era-dependent limits (what is technologically possible in 610 vs 1400).
5. Geographic and resource constraints on what development means in a given province.
6. Distinct development tracks or caps for urban, agricultural, frontier and marginal provinces.
Acceptance idea for M5: after a 900-year run, the spread of development between provinces must stay materially wide, and that spread must be reproducible and tested.

Any figures chosen must be labelled as modelling assumptions (basis "model", confidence "conjectural") unless backed by cited evidence.
