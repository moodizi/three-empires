# M3 design: political simulation (PROPOSAL, NOT IMPLEMENTED)

Status: design for review by ChatGPT and the product owner. No M3 code exists. M3 builds on M2 (branch `m2-population-economy`) and must not start until M2 is merged and this document is approved.

## 0. What the data actually gives us (measured, `data/countries.json`, `data/scenarios/610/ownership.json`)
- 49 polities, all owning at least one province at 610. Kinds: 29 kingdoms, 6 principalities, 4 confederations, 4 khaganates, 3 empires, 2 city-state groups, 1 "stateless".
- Size distribution (provinces): 39, 22, 17, 15, 5, 3, 3, 2, 2, 2, 2, then **38 polities with exactly one province**.
- Evidence quality of the 610 ownership: 91 consensus, 52 approximate, 7 disputed (of 150 provinces). Polity records: 30 consensus, 18 approximate, 1 disputed.
- There are **no rulers, dynasties, treasuries, administrations or claims in the data**. Any such start values are modelling assumptions unless sourced later.

Consequences that shape the design:
1. The province is the smallest unit of territory. 38 of 49 states cannot split territorially. They can only be conquered, collapse, or be inherited.
2. Everything about rulers/dynasties at 610 is unsourced. M3 must not invent named historical rulers. It may generate anonymous, clearly labelled model rulers, and accept an optional sourced data file later (each record with confidence and citation).

## 1. Scope and where I disagree with the brief
The brief lists reunification, conquest-like territorial change and independent state AI. Those need **war, armies and diplomacy (M4)**; without them "reunification" and "AI decisions" would be scripted or random expansion, which the brief forbids. Proposed split:

| In M3 | Deferred (needs M4 military/diplomacy) |
|---|---|
| Polity ledger, finances, tax, treasury | Conquest, reunification by force |
| Rulers, succession, legitimacy, claims | Diplomacy, alliances, relations |
| Stability coupling (tax, legitimacy, succession, admin) | War as a stability input (hook only) |
| Rebellion, secession, collapse, state formation | State AI decisions (M3 has only non-discretionary institutional behaviour: tax-rate policy rule, succession rule) |
| Dynastic union / inheritance | Reunification (non-violent route: only via inheritance and claims) |

Second disagreement: **no full genealogy**. Individual-person family trees multiply state and unsourced data. M3 uses a Dynasty ("House") record with a ruler and a small bounded heir list. Genealogy depth can grow later.

## 2. Architecture
New pure-TS system `polity` in `src/sim/polity.ts` (no DOM, timers, Math.random, Date.now; boundary linter applies). Host (`Game`) creates it like economy/trade. Static data `PolityData` (tags, kinds, capital province, start ownership) built by a strict `buildPolityData` (same rigour as `buildEconData`). Dynamic state in `WorldState.polity` (schema v4).

### Data structures (struct-of-arrays, fixed capacity, no per-tick allocation)
Capacity `MAX_POLITIES = 256` (ids fit Uint16 already used by `provinceOwner`; 49 initial + successors; slots are reused only after a tombstone period so ids stay unambiguous).
```
PolityState {
  alive: Uint8[P]; tagId: Int32[P]            // static tag index, or -1 for a successor (named by template "Successor of <tag> (<year>)")
  capital: Uint16[P]
  treasury: Float64[P]; debt: Float64[P]
  taxRate: Float32[P]            // 0..1 share of provincial output claimed
  adminCap: Float32[P]           // 0..100, derived: f(provinces, distance to capital, development, rulerAdmin)
  legitimacy: Float32[P]         // 0..100
  crisis: Uint8[P]; crisisSince: Int32[P]   // succession/fiscal crisis flags
  ruler: Int32[P]                // index into rulers
  founded: Int32[P]; collapsed: Int32[P]
  lastRevenue/lastSpend: Float64[P]         // for the UI and the stability term
}
Ruler pool (ring of 1024): born, ability{admin,martial?(M4)}: Uint8, house: Int32, polity, alive
House table (append-only, capped): id, name template, founderYear, polity of origin
Claims: sparse list (polity, province, strength 0..100, basis enum: inheritance | former-owner | dynastic), capped
Per-province: polityStabMod: Float32[provinces] (written by polity, read by economy), provinceUnrestMonths: Uint8
```
Confidence: every static record carries a basis/confidence as in M2. Every constant lives in an exported `POLITY` object, labelled "model", not "documented".

## 3. Mechanics
All rates are annual, applied with `dt = days/365` as in M2.
1. **Revenue.** `tax_p = taxRate · output_p · collection_p` summed over owned provinces. `output` is M2's annual "value units". `collection = admin_eff(distance to capital, adminCap) · (stability_p/100)^0.5`. Value units are an abstract currency; no coin economy in M3.
2. **Expenditure.** Administration `A = a0·provinces^1.2 · (1 + corruptionDrift)`; court `c·ruler`; defence upkeep is a placeholder proportional to border exposure, stubbed to a documented constant until M4 replaces it with real armies (declared, not hidden).
3. **Treasury and fiscal pressure.** `treasury += (revenue − spend)·dt`. Debt is negative treasury bounded by a cap. `fiscalPressure = clamp(−treasury/annualRevenue, 0, 1)`. The only discretionary behaviour in M3 is a fixed policy rule: raise `taxRate` by a bounded step when pressure > 0, lower it when surplus is large. Rule is data-free, deterministic and testable. (Real choices come with M4 AI.)
4. **Stability coupling.** `stabilityTarget` (M2) gains an additive term from `polityStabMod[p]`: `−k1·taxBurden − k2·(100−legitimacy)/100 − k3·crisis − k4·fiscalPressure + k5·(adminCap/100)`. The polity system writes the array; economy reads it the next month. M2 stays pure and still computes its own target; with the array at 0 the M2 behaviour is bit-identical (a required regression test).
5. **Rulers and succession.** Annual per polity: ruler death by an age-hazard curve (model constant) using keyed RNG (§5). On death, successor by a rule per polity `kind` (hereditary / elective / confederal). Outcome draws `ability` from a distribution; a weak or contested succession sets `crisis` and lowers legitimacy; length of crisis depends on claimants (heir list size) and adminCap.
6. **Legitimacy.** Drifts toward a target from: ruler ability, years in power, recent crisis, fiscal pressure, stability of the capital province; drops on succession crisis, famine in the capital. Bounded 0..100 with the monthly step cap pattern from M2.
7. **Rebellion and secession.** Per province each month: `unrest` counter rises while `stability < REBEL_STAB` and the owner's legitimacy is low, falls otherwise (hysteresis). When the counter passes a threshold, the province rebels: it becomes a new polity if it has food capacity and, together with contiguous rebelling neighbours, passes a cohesion test; otherwise it becomes ownerless "stateless/tribal" (the existing TRB entity). A one-province state cannot split; it can only collapse to TRB.
8. **Collapse.** A polity with no provinces, or with legitimacy and treasury both at floor for N months, collapses: its provinces go to TRB or to successors from rebelling provinces. Neighbour effects flow through M2 trade security (stability) and, once M4 exists, through war.
9. **Formation of states.** TRB provinces (and rebels) can form a polity under the cohesion test of §7, with a model ruler. No scripted historical formations.
10. **Dynastic union.** On a succession with no heir, claims are generated by ruler-house links; a polity with the strongest claim and adjacent capital may inherit (non-violent absorption). This is the only reunification route in M3.
11. **Famine consequences (the brief's example).** Famine lowers provincial output, so lowers revenue, so raises fiscal pressure, lowers stability and legitimacy, can trigger crisis and rebellion. All through existing M2 outputs, no special-case code.

## 4. Update order and cadence
Per tick the host runs: `economy` (monthly settle) → `polity` → `trade`. Polity monthly (fiscal, stability mod, rebellion counters) runs on the same month boundary as economy, reading values it just produced. Annual (1 January): rulers, legitimacy, claims. Event-driven: succession and collapse are processed in a fixed order by ascending polity id. One-month lag between polity effects and economy target is intentional and documented (avoids circular updates within a tick).

## 5. Determinism strategy (the lesson of the corrective pass)
- The existing `rngState` stream is **not** used by M3. M2's annual harvest draw count and order stay exactly as they are, so M2 saves reproduce.
- M3 uses a **keyed counter RNG**: `rand(seed, domain, entityId, tick, k) = hash32(...)`, stateless, so adding or reordering systems or migrating a save can never shift another system's randomness, and projection/migration code consumes nothing.
- Fixed iteration order (ascending ids), no Map/Set iteration over unordered keys, no floating-point reductions in data-dependent order.
- Required tests: same seed ⇒ same state hash after N years; save/load continuation identical; `polityStabMod = 0` ⇒ M2 results bit-identical to the M2 baseline hash.

## 6. Save schema implications (v3 → v4)
- `polity` block added; `MIGRATIONS[3]` builds it deterministically from ownership at the save's tick without consuming `rngState`. **Honest limitation:** a v3 save at year 750 has no political history. The block is initialised from the current ownership with model defaults and flagged `polity.projected = 1` (same pattern and UI note as M2), not presented as simulated history.
- `validateRaw` and invariant checks extended in the same style: lengths, finite values, ranges, polity ids ≤ capacity, ruler/house references valid, `alive` consistent with owned provinces.
- v1/v2 saves keep migrating through every step; fixtures for v3 saves added.
- Size estimate: ~40 bytes × 256 polities + ruler/house pools ≈ 25–40 KB extra raw JSON. Mitigation: ring-bounded histories; compact only the alive entries if needed (to be measured at M3.0, not assumed).

## 7. Performance
49–256 polities, 150 provinces. Monthly polity work is O(provinces + polities + claims), a few thousand operations; M2 economy already costs 0.16 ms/year. Budget: polity ≤ 0.2 ms per simulated year, no allocation in the tick loop, measured by the existing perf harness. Pools are fixed-size, so heap stays flat (checked as in M2).

## 8. Test strategy
Unit: tax and revenue arithmetic, treasury bounds, succession rules per kind, legitimacy bounds, unrest hysteresis, cohesion test, formation and collapse transitions, claims capping.
Invariants (checked every N years in long runs, like `econInvariantError`): every province owned by an alive polity or TRB; no polity alive with zero provinces; treasury finite; ids unique; pools within capacity.
Property/fuzz: random worlds, 300 years, no NaN, no id corruption.
Emergence checks (not scripted outcomes): over a 900-year run, assert distributions, not events: number of polities stays within a sane band, some secessions and some collapses occur, no polity grows without bound from nothing, famine→revenue→stability chain observable (causal test with controlled worlds).
Regression: M2 bit-identical with zero modifier; legacy RNG preservation; mutation checks on the new validators; fixtures for v3.
Honesty tests: every generated ruler/house is flagged `basis: "model"`; UI strings never present them as historical.

## 9. Risks and open questions
- Tuning: with no sourced fiscal data the constants are assumptions; the acceptance test is plausibility bands plus causal tests, not historical matching. Say so in UI and docs.
- Single-province states (38/49) mean most secessions are rebellions that create stateless land or tiny successors. Need a decision on whether to add sub-province units later (not in M3).
- Collapse cascades could depopulate the political map. Needs a long-run distribution test and tuning knobs before UI.
- Q1 for owner: accept anonymous model rulers at 610, or fund a sourced-rulers research task first?
- Q2: accept moving reunification/AI to M4?
- Q3: should `taxRate` ever feed back into M2 food (grain levy removing stock), or only stability? Proposal: stability only in M3.

## 10. Implementation sequence (each step small, tested, committed on its own)
- M3.0 Keyed RNG module + `PolityData`/state/schema v4 + migration + validation + fixtures. No behaviour. Gate: M2 hash unchanged.
- M3.1 Fiscal: revenue, expenditure, treasury, tax-rate rule, read-only UI panel.
- M3.2 Stability coupling via `polityStabMod`. Gate: zero-modifier bit-identity; causal tests.
- M3.3 Rulers, succession, legitimacy, claims.
- M3.4 Unrest, rebellion, secession, collapse.
- M3.5 State formation and dynastic union.
- M3.6 Long-run calibration report and review.
Review gate after each step; M4 (military, diplomacy, AI) is designed after M3.5.
