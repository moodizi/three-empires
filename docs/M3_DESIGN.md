# M3 design: political simulation (REVISION 2, PROPOSAL, NOT IMPLEMENTED beyond M3.0b keyed RNG and M3.0c structures)

Status: revised after owner/ChatGPT review. **No M3 code exists.** M3 starts only after M2 is merged by the owner and this document is approved. Every constant below is a *model assumption* (basis "model", confidence "conjectural") unless a line says otherwise; structure is fixed by this document, constants are tuned inside the stated acceptance bands at each gate.

## 0. Revision notes

Resolves the five review points: capacity (§3), starting world (§4), finance (§5), rebellion/formation (§7), stability coupling (§6). Preserved: scope split with M4, keyed deterministic randomness, no invented rulers, small gated steps (§13).

Three findings from running the design against the real 610 data (`docs/evidence/m3_calibration_probe.txt`) changed the design:
1. **A population-based capital rule is unusable.** It picks `mag_tripolitania` as capital of the Byzantine Empire (39 provinces), `mes_hira` for the Sasanians (SAS), `eur_tarraconensis` for the Visigoths. Capitals therefore need a **sourced data field** (M3.0a), with the population rule only as the fallback for *newly formed* states.
2. **Administrative distance cannot use own-territory adjacency.** 36 of 39 Byzantine provinces, and parts of the Lombard (LOM), Sui (SUI) and Sasanian (SAS) lands, are unreachable from the capital through their own provinces (sea, enclaves, foreign land between). Distance is defined on a graph that includes sea/route links and foreign crossings (§5.2).
3. **Stateless land is real.** The `TRB` entity (id 49) owns **15 provinces** at 610, so state formation from stateless land has real input, and `TRB` must be handled as a non-state "commons", never as a polity with a ruler or treasury.

## 1. What the data gives us (measured: `data/countries.json`, `data/scenarios/610/ownership.json`)
- 49 entities; 48 states plus `TRB`. Kinds: 29 kingdoms, 6 principalities, 4 confederations, 4 khaganates, 3 empires, 2 city-state groups, 1 stateless.
- Provinces per state: 39, 22, 17, 15, 5, 3, 3, 2, 2, 2, 2, then **38 states with exactly one province**.
- 610 ownership evidence: 91 consensus, 52 approximate, 7 disputed (of 150).
- No capitals, rulers, dynasties, treasuries, claims or administrations exist in the data.
- Province adjacency (M2 `EconData.adj`) and the trade graph (138 edges, 5 demands) exist and are used.

Consequences: the province is the smallest territorial unit (38 states cannot split); all political state at 610 other than ownership is generated or must be sourced.

## 2. Scope (unchanged from revision 1)
In M3: polity ledger, taxation, treasury, rulers, succession, legitimacy, claims (former-owner only), stability coupling, rebellion, secession, collapse, state formation, non-violent reunification by inheritance. Deferred to M4 (needs war/diplomacy): conquest, reunification by force, diplomacy, alliances, marriages, state AI, military expenditure. M3 contains **no discretionary AI**: tax policy and succession follow fixed rules. No full genealogy: a ruler record plus at most 3 heirs.

## 3. Architecture and capacity management

New pure-TS system `src/sim/polity.ts` (boundary linter applies), static `PolityData` built by a strict `buildPolityData`, dynamic state in `WorldState.polity` (schema v4). Struct-of-arrays, fixed capacities, no allocation in the tick loop.

### 3.1 Polity slots
- Ids are the existing `provinceOwner` values. `MAX_SLOTS = 256` (slot 0 = unowned/unused; ids fit Uint16 and Uint8 generation).
- Slots 1..49 are the **static** entities (`TRB` = 49). Slots 50..255 are **dynamic** (206 slots).
- `status[slot]`: 0 = never used, 1 = alive, 2 = tombstone. `gen[slot]` (Uint8) increments each time a slot is (re)issued. Any stored reference to a polity is the pair `(slot, gen)`; a reference whose `gen` differs from `gen[slot]` or whose slot is not alive is *stale* and is dropped by the sweep (§3.5).
- **Static slots are never reused.** A dead static state stays a tombstone for the rest of the campaign (its tag cannot silently refer to a different state). `TRB` is permanent and never collapses.
- **Dynamic slot issue order** (deterministic): (1) lowest never-used slot; else (2) the tombstone with the oldest `collapsedTick` that is at least `TOMB_MIN_YEARS` (30) old, ties by lowest slot; else (3) overflow (below). A tombstone must own no provinces, hold no claims and be referenced by no living person before reuse (the sweep enforces this; reuse bumps `gen`).
- **Bound argument.** A live non-`TRB` state owns at least one of 150 provinces, so at most 150 states are alive at once; at most 149 dynamic ones. 206 dynamic slots leave at least 57 for tombstones. Overflow is therefore not reachable unless states are created faster than ~57 per `TOMB_MIN_YEARS`; the long-run test asserts it never happens.
- **Overflow policy (never throw, never corrupt).** If step (3) is reached, the formation/rebellion outcome degrades deterministically to "provinces become `TRB`", `capacityOverflow` counter increments, an `OVERFLOW` event is emitted, the invariant check reports it. Tests assert the counter stays 0 in baseline 900-year runs and that a forced-overflow world degrades as specified.

### 3.2 Rulers and persons
- **The current ruler of each polity lives inline in the polity arrays** (slot-indexed: `rulerBorn`, `rulerAccession`, `rulerAdmin`, `rulerHouse`, `regency`), so a ruler can never fail to exist for lack of pool space.
- The **person pool** (`MAX_PERSONS = 1024`, free-list) holds only **heirs** (each: polity ref, house, born tick, admin, birth order). Per polity at most `MAX_HEIRS = 3` (150 alive × 3 = 450 < 1024). Dead heirs and heirs of tombstoned polities are freed by the sweep.
- **Pool exhaustion** (not reachable by the bound above): no new heir is generated, `personOverflow` counter increments, succession falls back to the elective rule (§8). Counter asserted 0 in baseline runs.
- A short **reign history** per polity is a fixed inline ring of the last 4 reigns (start tick, end tick, cause enum, house). No unbounded logs.

### 3.3 Houses
- `MAX_HOUSES = 512`. A house record: founding tick, origin polity ref, `livingMembers` count (ruler + heirs), `rulingFor` count.
- Created when a state is initialised, formed, or a new dynasty takes power (usurpation, election outside the house). **Extinct houses** (`livingMembers = 0`, `rulingFor = 0`, no claim refers to them) are freed by the sweep, with a `genHouse` bump.
- Expected demand: ~48 initial + one per dynasty change; at 900 years and a mean dynasty life of 100–150 years that is ~300–450 distinct houses over the whole run but far fewer *live* ones, so recycling keeps the table under capacity; this is measured at M3.3, not assumed.
- **Overflow:** a new ruler is assigned the predecessor's house, `houseOverflow` counter increments (asserted 0 in baseline runs).

### 3.4 Claims
- A claim: `(holder polity ref, province, strength 0..100, basis, createdTick)`. M3 has exactly one basis: `FORMER_OWNER` (created for the previous owner when a province leaves a state by secession, collapse or formation). `DYNASTIC` and `INHERITED` are reserved for M4 (they need marriages); no code path creates them in M3.
- **Expiry (decay + removal).** Strength falls by `CLAIM_DECAY = 1.0` per year (monthly step). A claim is removed when strength ≤ `CLAIM_MIN = 5`, or the holder is stale/dead, or the holder now owns the province, or the province is `TRB`-owned and the holder is dead. Initial strength `CLAIM_START = 60`, so claims last ~55 years.
- **Capacity.** `MAX_CLAIMS = 1024`, at most `MAX_CLAIMS_PER_HOLDER = 8`. On overflow the **weakest** claim is evicted by the strict total order *(strength asc, createdTick asc, holder slot asc, province asc)*; the eviction is counted (`claimEvictions`; informational, not an error).

### 3.5 Sweep
Annual (1 Jan, after succession): remove stale refs in claims/persons/houses in the fixed order claims → persons → houses → tombstone eligibility. Order is part of the determinism contract.

### 3.6 Save size bound
Serialised sparsely: arrays up to the slot high-water mark (typically ≤ 60 slots), persons/houses/claims as compact counted lists. Estimated typical size +20..30 KB JSON over today's ~22 KB; absolute worst case (every capacity full) ≈ 150 KB. **Measured, not assumed, at M3.0c**; budget: typical ≤ 60 KB total, worst case ≤ 250 KB.

## 4. The starting political world at 610 (all of it model data)

Principles: nothing here is presented as history; every generated record carries `basis: "model"`, the UI labels rulers "Ruler of <polity> (model)" and never gives them personal names; no historical dynasty, ruler or event is asserted. All draws use the keyed RNG (§10) with domain `INIT`, so they depend only on the world seed.

Initialised, in ascending polity slot order, for each of the 48 non-`TRB` states. `TRB` gets no ruler, treasury or tax.

| Item | Rule (model) |
|---|---|
| **Capital** | **Sourced field `capital_province` per polity** (M3.0a data task; each record with confidence and citation; the owner approves the list). Fallback only if a polity has no record: its highest-population province, lowest id on ties, flagged `basis: model`. **Not** the fallback for any of the 48 once M3.0a is done. |
| **Ruler age** | `age = 18 + round(52·(u1+u2)/2)`, i.e. triangular on 18..70 (peak 44). |
| **Reign start** | `accessionAge = 16 + floor(u3·(age−16))`; `reignYears = age − accessionAge`. |
| **Ability** | `admin = clamp(round(5.5 + 2·N), 1, 10)`, `N = (u+u+u−1.5)/0.5` (same normal as M2). One ability only in M3 (a martial ability is added in M4, when it has a consumer). |
| **House** | One new house per state. No names. |
| **Heirs (hereditary rule)** | `expected = clamp((age−20)/12, 0, 3)`; count = `floor(expected + u)` capped at `MAX_HEIRS`. Heir i: `born = rulerBorn + 20 + floor(u·15) + 2i` (so every heir is born after the ruler was 20 and ≥ 0 years old; heirs with `born` after the start tick are not created), ability drawn as above, birth order = index. |
| **Heirs (elective rules)** | 0..2 by the same formula halved; elective rules do not need heirs (§8). |
| **Succession rule by kind** (assumption table; crude, overridable per polity by sourced data later) | kingdom, empire, principalities → hereditary; confederation, khaganate → elective-among-kin; city_states → elective. The doc and UI state that e.g. the Byzantine empire's real succession was not strictly hereditary. |
| **Legitimacy** | `L0 = clamp(55 + 3·(admin − 5.5) + min(10, reignYears/3) + 2·N, 30, 85)`. No crisis at start. |
| **Tax rate** | **Balance-point initialisation** (same philosophy as M2's stability at balance): `taxRate0 = clamp(spendDemand0 / grossBase0, TAX_MIN, TAX_MAX)` where `grossBase0` is the revenue at rate 1 computed from M2's tick-0 output and the §5.3 collection model. No per-kind tax numbers are invented. If `grossBase0 ≤ EPS` the rate is `TAX_MIN`. |
| **Balance** | `balance0 = 0.25 · spendDemand0` (a three-month cushion; model). No debt. `revEMA0 = revenue0`, `spendEMA0 = spendDemand0`. |
| **Corruption** | `corruption0 = 0.2` for all (model; slow state, §5.4). |
| **Claims** | none at 610. |

*Why not give rulers distinct personalities:* more attributes without consumers are the "decorative mechanics" the brief rules out; each added attribute needs a downstream consequence first.

**Legacy upgrade v3 → v4 at a later tick:** the same procedure is applied at the save's tick using the save's M2 state (so balance-point rates are consistent with that economy), flagged `polity.projected = 1`, a one-time toast and a permanent panel note say "political state generated at upgrade, not simulated history". It consumes no campaign randomness (keyed RNG, domain `INIT`, keyed by seed and tick).

## 5. Finance

### 5.1 Representation
One signed ledger per polity: `balance` (Float64, value units; negative = debt). `debt = max(0, −balance)` is derived, never stored, so there is no treasury/debt double-count. Conservation per month: `balance' = balance + inflow − paid` exactly; unpaid demand is **not** carried forward as debt (it is recorded as arrears pressure, §5.5). Units are M2's "value units"; all flows are annual rates times `dt = prevMonthDays/365` (as in M2).

### 5.2 Administrative distance
`dist_p` for each owned province = shortest weighted path from the capital over the **administrative graph**: province adjacency (weight 1), plus trade-edge links between the provinces of trade nodes (weight 2, models sea and route travel), plus a penalty of +1 for each province not owned by the polity that the path crosses; capped at `D_MAX = 8`. Dijkstra with ties broken by lowest province id. Recomputed only when the capital or the polity's province set changes (event-driven), never per month. Unreachable provinces take `D_MAX`.

### 5.3 Revenue and expenditure (monthly, per polity `o`, after M2's monthly step)
```
base_o        = Σ_p output_p                                      (owned provinces)
adminEff_o    = clamp(ADM_BASE + 3·(admin−5.5) − 6·log2(P_o) + 0.1·meanDev − 15·regency − 10·crisis, 0, 100)
fundEff       = 0.5 + 0.5·φ_o                                      (φ from last month, §5.5; 1 if no history)
collect_p     = clamp( (adminEff_o/100)·fundEff · (1 − DIST_LOSS·dist_p/D_MAX) · (1 − CORR_MAX·corruption_o) · sqrt(stab_p/100), 0, 1)
revenue_o     = taxRate_o · Σ_p output_p·collect_p                 (value units / yr)
spendDemand_o = KAPPA·Σ_p output_p·(1 + DELTA·dist_p) + GAMMA·base_o + ADMIN_FIXED·P_o
```
Provisional constants (model): `ADM_BASE 70, DIST_LOSS 0.5, CORR_MAX 0.5, KAPPA 0.04, DELTA 0.15, GAMMA 0.015, ADMIN_FIXED` small and nonzero (§5.6). **No military expenditure in M3** (no military exists); M4 adds it as a new cost line. The probe on real 610 data with comparable constants gives median balance-point rate ≈ 7 % and 47 of 48 states inside [3 %, 30 %]; the one outlier (Byzantine, driven by the distance bug in finding 2) is why §5.2 exists. Acceptance band at M3.1: ≥ 90 % of states have `taxRate0` in [4 %, 20 %]; the distribution is reported, not tuned to a target shape.

### 5.4 Corruption (a slow state with a consequence)
`corruption' = clamp(corruption + (C_UP·(1 − L/100) − C_DOWN·adminEff/100)·dt, 0, 1)`; it multiplies collection (above). No other effect in M3.

### 5.5 Treasury mechanics, debt limit, arrears, zero-revenue cases
Monthly: `inflow = revenue·dt`, `need = spendDemand·dt`.
- `revEMA += (revenue − revEMA)·min(1, dt/τ)`, `τ = 1 year`.
- **Debt cap** `cap = DEBT_YEARS·revEMA` with `DEBT_YEARS = 1.0`. Zero revenue history ⇒ `cap = 0`: the state cannot borrow.
- `paid = min(need, inflow + max(0, balance + cap))`; `balance' = balance + inflow − paid`. Therefore **`balance' ≥ −cap` always** (hard invariant).
- `φ = paid/need` (1 if `need ≤ EPS`). `arrears' = arrears + ((1−φ) − arrears)·min(1, dt/τ)` (EMA of the unfunded share).
- `fiscalPressure = clamp(max(0, −balance)/max(cap, EPS), 0, 1)` blended with arrears: `fp = max(that, arrears)`.
- **Tax-rate rule** (the only discretionary-looking behaviour; it is a fixed rule): if `φ < 1` or `balance < 0` ⇒ `taxRate += TAX_STEP·dt`; else if `balance > 1.0·spendEMA` ⇒ `taxRate −= 0.5·TAX_STEP·dt`; clamped to `[TAX_MIN, TAX_MAX] = [0.03, 0.30]`, `TAX_STEP = 0.05/yr`. If `base_o ≤ EPS` the rate is frozen.
- **Zero-revenue cases:** (a) no output at all ⇒ `spendDemand` still ≥ `ADMIN_FIXED·P_o > 0`, no balance, cap 0 ⇒ `φ → 0`, admin degrades (fundEff 0.5), arrears 1, stability and legitimacy fall, collapse path (§7.4) becomes reachable: a state with no economic base is not immortal. (b) `need = 0` (only possible with `P_o = 0`, which means the state is dead) ⇒ not processed. (c) All divisions use `max(x, EPS)` with `EPS = 1e-9`; tests include zero-output, zero-province, NaN-seeded and `Infinity`-seeded inputs.
- **Invariants** (`polityInvariantError`): `balance` finite and ≥ `−cap − 1e-6`; `taxRate ∈ [TAX_MIN, TAX_MAX]`; `φ, arrears, corruption ∈ [0,1]`; `revEMA, spendEMA ≥ 0`.
- **Conservation test:** over any run, `Σ Δbalance = Σ inflow − Σ paid` for every polity (tolerance 1e-6 relative), including across collapse and reuse.

## 6. Stability coupling (exact)

M2 is unchanged except one additive input. Existing: `T2 = stabilityTarget(ratio, crowd, outputPerCapita)` (70 − 45·foodShortage − 15·crowding + 10·economy, clamped 0..100). New:

```
stabilityTarget'(ratio, crowd, opc, mod) = clamp( T2_unclamped(ratio, crowd, opc) + mod, 0, 100 )   with mod = 0 ⇒ bit-identical to M2
```
For an owned province `p` of alive state `o` (computed in the polity step, stored as `stabMod[p]`, Float32):
```
dTax  = (taxRate_o − TAX_REF) / (TAX_MAX − TAX_REF)                      ∈ [−0.35, 1]
mod_p = − KT·dTax
        + KL·(L_o − L_REF)/100
        − KC·crisis_o
        − KF·fp_o
        + KA·(adminEff_o − ADM_REF)/100
        + MOD_BIAS
mod_p = clamp(mod_p, MOD_MIN, MOD_MAX)
```
Provisional constants (model): `TAX_REF 0.10, L_REF 60, ADM_REF 60, KT 10, KL 20, KC 8, KF 10, KA 10, MOD_MIN −25, MOD_MAX +10`. Worst case unclamped ≈ −46 (clamped to −25) and best ≈ +15.5 (clamped to +10), so an ordinarily run state is at ≈ 0 and a failing state lowers the target by at most 25 points. `MOD_BIAS` is chosen **once at M3.2** so that the median `mod` over the 610 start is 0 (reported); it is not tuned afterwards. For `TRB`-owned and unowned provinces `stabMod = 0` exactly. Terms are *deviations from a reference state* (an average state in good order has `mod ≈ 0`), so M2's calibrated balance is preserved for it.

**Bounds:** `stabMod ∈ [MOD_MIN, MOD_MAX]`, finite, validated on load. Stability itself keeps M2's limits (0..100, ≤ 3 points/month, 15 % of gap), so a modifier jump of 25 takes ≥ 9 months to be fully felt: no instantaneous collapses.

**Update order (monthly).** `economy` (settles last month, reads `stabMod` written *last* month, moves stability toward `T'`) → `polity` (reads this month's output, stability, food ratio; steps: 1 finance, 2 legitimacy/corruption, 3 unrest counters, 4 rebellion/formation/collapse → changes owners, 5 recompute `dist` if needed, 6 **recompute `stabMod` for every province from the final state**) → `trade` (weekly; uses stability as route security). One month of lag between a political cause and its stability effect is intentional and documented; writing `stabMod` last guarantees it never describes a stale owner.

**Feedback loop.** Low stability lowers collection (√ term) → revenue → balance → fiscal pressure and the tax rule → lower `mod` → lower target: a positive feedback. Damping: the tax step is rate-limited (5 points/yr), `mod` is clamped at −25, stability has the M2 step limit, and the √ in collection halves the elasticity. The M3.2 gate includes a **shock test**: a ±10-point stability shock in a controlled world must decay (no growth in a 20-year window) for states in good order, and a sustained fiscal shortfall may drive a state down but must stay inside all bounds.

**Zero-modifier regression requirements (gate for M3.0, M3.1, M3.2):**
1. **Pinned baseline.** `docs/evidence/m2_golden_baseline.txt` (script `m2_golden_baseline.mts.txt`; digest over seed, rngState, tick, provinceOwner, provinceStability, econ, trade; real map, seed 610, reproduced twice): tick 0 `b460d4c0`; 1 y `990993be`; 10 y `2ded93e0`; 100 y `70be375b`; 300 y `e925e24e`; 900 y `b2a994af`.
2. With the polity system **not registered**, the same digests at the same ticks. (M3.0 must not change M2.)
3. With the polity system registered and every coupling constant forced to 0 (`KT=KL=KC=KF=KA=MOD_BIAS=0`), the same digests (proves the coupling is the only channel into M2).
4. Property test: `stabilityTarget'(r,c,o,0) === stabilityTarget(r,c,o)` over random inputs.
5. Static test: `economy.ts` reads polity state only through `stabMod`.
6. The M2 suite (88 tests) passes unmodified.

## 7. Rebellion, secession, collapse, formation

### 7.1 Unrest counters (monthly, step 3)
Per owned province: `unrest[p]` (Uint8). If `stability_p < S_REBEL` and (`L_o < L_REBEL` or `φ_o < 0.8`): `unrest += 1`; otherwise `unrest = max(0, unrest − 1)`. Provisional `S_REBEL = 35, L_REBEL = 50`. A province with `unrest ≥ U_REBEL (= 6)` is a **rebel candidate**. (Hysteresis: one good month does not erase the build-up.) In M2's baseline stability is 54..72, so rebellion needs real political stress, and a baseline long run is expected to show few or no rebellions: a calibration result to report, not a target.

### 7.2 Grouping
Candidates are grouped **per owner** into connected components using M2 province adjacency (BFS in ascending province id; components ordered by their lowest province id). Components are disjoint by construction, so a province belongs to exactly one group.

### 7.3 Capital revolt
A component containing the owner's capital is not a secession. Outcome (**deposition**): the ruler is replaced through the succession procedure (§8) with cause `DEPOSED` and a new house; legitimacy reset to `L_USURP = 40`; `crisis = 1` (timer 12 months); the component's `unrest` cleared. This is how a one-province state experiences rebellion.

### 7.4 Cohesion test and outcome (components without the capital)
For component `C`:
```
size        = |C|
meanDev     = pop-weighted mean of econ.dev over C
organisation = (meanDev/100) · (0.5 + 0.5·min(1, size/3))          ∈ [0,1]
viable      = Σ_C foodCapacity(dev) > 0  and  Σ_C pop ≥ POP_STATE_MIN (50,000)
```
- If `viable` and `organisation ≥ ORG_REBEL (0.35)` ⇒ **new state** (§7.5).
- Otherwise ⇒ provinces become `TRB` (anarchy/tribal land).
The outcome is a deterministic function of the simulated state (no coin flip); randomness enters only in generating the new state's *person* attributes. Because development is bounded by M2's saturation (documented, M5), `organisation` will be high in late game; the M5 development rework must keep this test meaningful, and the M3 report must show the distribution of `organisation` at rebellion time.

### 7.5 Creating a state
1. Slot issue (§3.1); bump `gen`; `status = alive`.
2. **Capital:** population rule inside `C` (model), flagged; ties lowest id.
3. **Kind and rule:** `kind = "successor"` inheriting the succession rule of the parent's kind (rebellion) or elective-among-kin (from `TRB`).
4. **Ruler/house/heirs:** drawn exactly as §4 using keyed RNG domain `FORM` keyed by `(slot, gen, tick)`; new house.
5. **Legitimacy:** `L0 = clamp(40 + 20·organisation, 30, 60)`; `crisis = 0`.
6. **Finance:** `balance = 0` (the parent keeps its treasury; no transfer in M3), `taxRate = balance-point` per §4, `revEMA/spendEMA` from the initial computation, `corruption = parent's value`.
7. **Ownership:** provinces change owner through the existing `OWNER_CHANGED` mechanism; `unrest` cleared; stability continues from its current value (no reset).
8. **Claims:** the parent receives `FORMER_OWNER` claims on every province of `C` (strength 60).
9. **Name:** display only, generated from ids ("Successor of <parent> (<year> AD)", "State formed from stateless land (<year> AD)"); never a historical name.
10. **Parent:** loses provinces; recompute its capital distances; if it now owns none, it collapses (§7.7).

### 7.6 Competing groups
- Several components of the same owner in the same month are processed independently in ascending lowest-province-id order, each taking its own slot; the parent's state is updated between them (so a parent reduced to zero provinces collapses and its slot becomes a tombstone before the next group is evaluated; later groups are then former `TRB`-style groups owned by a dead polity, handled as `TRB`).
- Components of **different owners** that are adjacent are independent: no cross-owner merging in M3 (documented limitation; unions need diplomacy or war, M4).
- When several candidate **new states** compete for the **same free slot** (only possible at capacity), the one with higher `organisation` is served first, ties by lowest province id; the others degrade to `TRB` (overflow policy).
- Formation from `TRB` (monthly): a connected `TRB` component with `organisation ≥ ORG_FORM (0.50)`, every province `stability ≥ 55` for `FORM_MONTHS = 24` consecutive months (counter per province), forms a state by §7.5 (rule: elective-among-kin, no parent, no claims). This is the data's own stated possibility ("tribal confederations may form polities during play").

### 7.7 Collapse
A polity collapses (`status = tombstone`, `collapsedTick`) when (a) it owns no provinces, or (b) `φ < 0.2` for 24 consecutive months **and** `L < 20`. In case (b) its provinces are grouped and processed exactly as rebel components (organisation test → new states or `TRB`), (a dead state holds no claims; claims it held are removed). Neighbour effects flow only through M2 (trade security via stability, trade routes).

## 8. Rulers, succession, legitimacy

**Annual (1 Jan, after economy's annual step).** For each alive state in slot order:
1. *Ruler death:* annual hazard `q = 1 − exp(−h)`, `h = H0·exp(H1·(age−20))` with `H0 = 0.004, H1 = 0.085` (Gompertz-like; model, no source), keyed draw domain `DEATH` `(slot, gen, year)`.
2. *Heir aging/death* by the same hazard, adult age 16.
3. *Succession on ruler death* (also deposition, §7.3):
   - **Hereditary:** eldest living adult heir succeeds. No adult heir but a minor heir ⇒ `regency = 1` until the heir is 16 (admin penalty). No heir ⇒ **claims check** (§8.2), else elective fallback with a new house and `crisis = 1`.
   - **Elective (kin or open):** candidates = living adult heirs plus one generated "notable" (domain `ELECT`), chosen by highest `admin + 0.05·L` with keyed tiebreak; a new house if the notable wins.
   - **Contest:** `P_CONTEST = clamp(0.05 + 0.25·(1 − L/100) + 0.10·rivalHeirs, 0, 0.6)`, keyed draw; a contested succession sets `crisis = 1`, timer `6 + floor(24·(1 − adminEff/100))` months, legitimacy `−10`.
4. Legitimacy shock on any succession: `L −= 8`, plus `+3·(heirAdmin − 5.5)` for the new ruler.

**Monthly legitimacy:** `Lt = clamp(50 + 3·(admin − 5.5) + min(10, reignYears/3) + 0.25·(meanStab − 60) − 20·crisis − 15·fp, 0, 100)`; `L += clamp(0.10·(Lt − L), −2, +2)·(dt·12)`.

### 8.1 Famine consequences (the chain required by the brief)
Famine lowers `output` (M2) → lowers revenue → raises fiscal pressure → lowers `mod` and `Lt` → lowers stability → feeds unrest → rebellion/collapse. No special-case code; the chain is covered by a *causal test* in a controlled world.

### 8.2 Reunification by inheritance (the only M3 route)
When a state has no heir and the ruler dies (or a regency ends without an heir), eligible claimants are alive states holding a `FORMER_OWNER` claim of strength ≥ `UNION_MIN (30)` on this state's **capital province**, whose own capital is within `D_UNION (3)` administrative hops. The strongest claimant (ties by lowest slot) inherits **all** provinces (a union recorded as such; the heir house is the claimant's). If none: elective fallback. Without marriages (M4) this is rare by design; the acceptance test is that it is **possible and correct in controlled worlds**, and a baseline long run reports how often it occurs. No quota.

## 9. Update order and cadence (summary)
Per simulated month: `economy` → `polity` (finance → legitimacy/corruption → unrest → rebellion/formation/collapse → distances → `stabMod`) → `trade` (weekly). Per year (1 Jan, after economy's annual step): rulers, heirs, succession, claim decay, sweep. Within every step, entities are processed in ascending slot/province id; iteration over `Map`/`Set` is banned in the polity module (lint rule).

## 10. Determinism strategy
- The existing `rngState` stream is **not touched** by M3. M2's annual draw count/order is unchanged.
- **Keyed RNG:** `rand01(seed, domain, a, b, k) = fmix32(fmix32(fmix32(seed ^ domain·0x9E3779B1) ^ a·0x85EBCA6B) ^ b·0xC2B2AE35) + k·0x27D4EB2F) / 2^32` (murmur3 finaliser chain; pure, stateless). Entity keys: `a = slot | gen<<8`, `b = tick` or year. Domains (constants): `INIT, FORM, DEATH, ELECT, CONTEST, HEIR`.
- Consequences: adding, removing or reordering systems, migrating a save, or projecting cannot change another system's random values; call order is irrelevant.
- Tests: uniformity (chi-square over 10^6 draws, fixed seed), no correlation between adjacent keys, identical results under shuffled call order, same seed ⇒ same state hash after N years, save/load continuation identical (including a mid-crisis and mid-unrest save), and the zero-modifier regression (§6).
- Floating-point rule: reductions over provinces run in ascending id; no parallel or order-dependent accumulation.

## 11. Save schema v4
- `WorldState.polity` block (arrays up to the high-water mark; persons/houses/claims as counted lists; `stabMod`, `unrest`, formation counters per province; `capacityOverflow, personOverflow, houseOverflow, claimEvictions` counters; `projected`).
- `MIGRATIONS[3]` builds it per §4 with `ready = 0`; `Game.load` initialises it (like M2's `projectLegacy`) from the loaded M2 state, with no campaign RNG use and `rngState` untouched.
- **Validation** in the M2 style: `validateRaw` before typed arrays (types, integers, lengths, ranges, counts ≤ capacity, generations, references pointing to alive/valid slots, `alive` consistent with owned provinces, each polity's province set non-empty if alive, `TRB` special-cased), then `polityInvariantError` and a map-consistency check (`capital` owned by its polity). Rejected saves leave the running game untouched; each rule has a regression and a mutation check. Lesson applied from the `routeSig` correction: **every length is checked against its true source** (slots, high-water mark, demand/edge/province counts), not assumed.
- v1/v2/v3 saves keep migrating through every step; v3 fixtures are added at M3.0c.

## 12. Performance
Per month: finance O(P_o) per state, grouping O(provinces + adjacency), `stabMod` O(provinces); distances only on change (Dijkstra ≈ O(E log V) on ~300 edges). Budget: polity ≤ 0.2 ms per simulated year on the existing perf harness, zero allocation in the tick loop (pools and scratch arrays fixed at construction), heap flat over 900 years (checked as in M2), save+parse ≤ 5 ms typical. Measured at every gate.

## 13. Test strategy
- **Unit:** finance arithmetic and conservation; cap and φ; all zero/NaN/Infinity guards; keyed RNG; slot issue/tombstone/reuse/generation; person/house/claim pools and eviction orders; succession per rule; contest probabilities; legitimacy bounds; unrest hysteresis; components/BFS order; cohesion and creation; formation from `TRB`; collapse; reunification by inheritance.
- **Invariants** (checked every few years in long runs): every owned province's owner is alive or `TRB`; no alive state without provinces; `status/gen` consistent; references valid; all finite/ranged; overflow counters 0.
- **Property/fuzz:** random worlds, 300 years, extreme data, no NaN, no capacity violations, capacity-stress worlds that force overflow and check the specified degradation.
- **Causal tests** in controlled worlds: famine → revenue → pressure → stability; tax increase → `mod` ↓; succession crisis → legitimacy ↓ → rebellion probability path; collapse of a state changes neighbours only through M2 channels.
- **Emergence checks (distributions, not scripted events)** over 900 years: number of alive states stays within a band, secession/collapse/formation each occur or the report says plainly that they did not and why; no unbounded growth; no cascade that empties the map (a stated acceptance gate).
- **Regression:** §6 zero-modifier list; M2 suite unmodified; legacy RNG preservation; corrective-pass mutation style for every validator.
- **Honesty tests:** every generated ruler/house/capital carries `basis: "model"` (or the sourced basis for capitals); UI strings contain no personal names or claims of history for generated data.

## 14. Implementation sequence (each step independently testable and reviewed before the next)

| Step | Content | Explicitly NOT included | Exit gate (owner + ChatGPT review) |
|---|---|---|---|
| **M3.0a** | Data task: `capital_province` + confidence + citation for the 48 states (research and owner approval); `buildPolityData` strict validation | any sim code | Data reviewed; every capital sourced or flagged "approximate/disputed"; owner approves list |
| **M3.0b** | Keyed RNG module + tests | state, polity logic | Uniformity, order-independence, no M2 change (golden digests equal) |
| **M3.0c** | `WorldState.polity` structures, capacity management, schema v4, migration, validation, v3 fixtures; **no behaviour** | finance, rulers | Golden digests equal with the system unregistered; save/load/validation/mutation tests; save-size measurement |
| **M3.1** | Initialisation (§4) + finance (§5) + tax rule + read-only panel | stability coupling (`stabMod` stays 0), rulers moving, rebellion | Conservation, invariants, calibration report (§5.3 band); golden digests equal (coupling off) |
| **M3.2** | Stability coupling (§6) | legitimacy dynamics beyond static, rebellion | All 6 zero-modifier items; shock test; baseline long-run report |
| **M3.3** | Rulers, heirs, succession, legitimacy, crisis, houses | rebellion, claims | Succession tests per rule, pool/house tests, distributions report |
| **M3.4** | Unrest, rebellion, capital revolt, secession, collapse, claims, `TRB` handling | formation from `TRB`, inheritance unions | Grouping/cohesion/creation tests, capacity-stress tests, no map-emptying cascade |
| **M3.5** | Formation from `TRB`, reunification by inheritance | AI, war | Controlled-world tests; baseline report |
| **M3.6** | 900-year calibration and emergence report, UI polish for labels | M4 | Full acceptance; limitations documented |

Each step is its own commit(s) on a `m3-*` branch off merged `main`, with its own evidence file and mutation checks. No step starts before the previous gate is approved. M4 (military, diplomacy, AI) is designed only after M3.5.

## 15. Decisions needed from the owner
1. **Capitals (M3.0a):** do you want to supply/approve a sourced capital list, or accept my proposed list for review with each entry's confidence? (Needed before any finance code.)
2. Accept the crude **kind → succession rule** table as a stated assumption, to be overridden later by sourced data?
3. Accept **balance-point tax initialisation** (no invented per-kind rates)?
4. Accept that **claims are former-owner only** and unions happen only by heirless inheritance in M3 (no marriages until M4)?
5. Accept that a **dead static state is never revived** under its old tag; successors get new slots and generated names?

## 16. Limitations stated up front
All numeric constants, the kind→rule table, the age/ability distributions and the hazard curve are unsourced model assumptions; 38 of 48 states cannot split; no cross-owner merging; no military costs until M4; rebellion calibration is a report not a target; development saturation (M5) weakens the `organisation` test late in the game; capital fallback for new states is a population rule.
