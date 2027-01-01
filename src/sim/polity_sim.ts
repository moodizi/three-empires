/** M3.1: starting political world (design §4) and polity finance (design §5). Pure TS, deterministic.
 *  Reads M2 state (ownership, output, development, stability); writes ONLY WorldState.polity. Stability coupling (stabMod) stays 0 until M3.2,
 *  so M2 results are unchanged (golden digests). Every constant is a MODEL assumption, not a sourced figure; generated rulers and houses carry no names. */
import { isMonthStart, prevMonthDays } from "../core/calendar";
import { RNG_DOMAIN, keyed01, keyedNormal } from "../core/keyed_rng";
import { POLITY, FIN, SLOT_ALIVE, SLOT_FREE, SLOT_TOMB, activateStatic, addHeir, addHouse, tombstone, polityStructureError, type PolityState } from "./polity";
import type { CapitalRecord } from "./polity_data";
import type { TradeGraph } from "./trade";
import type { System, WorldState } from "./types";

export const PFIN = {
  ADM_BASE: 70, DIST_LOSS: 0.5, CORR_MAX: 0.5, KAPPA: 0.04, DELTA: 0.15, GAMMA: 0.015, D_MAX: 8, TAU_YEARS: 1.0,
  ADMIN_FIXED: 4000,                 // value units per province per year; small against typical provincial output (see docs/evidence/m3_1_evidence.md)
  C_UP: 0.05, C_DOWN: 0.05,          // corruption drift per year
  CORRUPTION0: 0.2, CASH_MONTHS: 3, EPS: 1e-9,
} as const;
/** Stability coupling constants (design §6; MODEL assumptions). All zero reproduces M2 exactly (zero-modifier regression, item 3). */
export interface Coupling { TAX_REF: number; L_REF: number; ADM_REF: number; KT: number; KL: number; KC: number; KF: number; KA: number; MOD_BIAS: number; MOD_MIN: number; MOD_MAX: number }
export const COUPLING: Coupling = { TAX_REF: 0.10, L_REF: 60, ADM_REF: 60, KT: 10, KL: 20, KC: 8, KF: 10, KA: 10, MOD_BIAS: -1.44, MOD_MIN: -25, MOD_MAX: 10 };   // MOD_BIAS chosen once (M3.2): per-state median of the unbiased modifier at the 610 start was +1.443, so the biased median is ~0
export const COUPLING_OFF: Coupling = { ...COUPLING, KT: 0, KL: 0, KC: 0, KF: 0, KA: 0, MOD_BIAS: 0 };
const YEAR = 365;
/** Non-finite or negative inputs count as zero: a corrupted value can never propagate into the ledger. */
const fin = (x: number) => (Number.isFinite(x) && x > 0 ? x : 0);
const clamp = (x: number, lo: number, hi: number) => (x < lo ? lo : x > hi ? hi : x);

/** Static political data: slot per country (tag index + 1), kind, sourced capitals, administrative graph. */
export interface PolityData {
  provinceCount: number; slotCount: number; tags: string[]; kinds: string[];
  capital: Uint16Array;                 // by slot, province id (1-based), 0 = none
  adjOffset: Int32Array; adj: Int32Array; adjW: Uint8Array;   // CSR over province indices (0-based): neighbours with weight 1, trade links with weight 2
}
export type SuccessionRule = "hereditary" | "elective_kin" | "elective";
/** Crude kind -> rule table (assumption; stated in the design §4). Unknown kinds are rejected by the builder. */
export const RULE_BY_KIND: Record<string, SuccessionRule | undefined> = { kingdom: "hereditary", empire: "hereditary", principalities: "hereditary", principality: "hereditary", confederation: "elective_kin", khaganate: "elective_kin", city_states: "elective" };
export function successionRule(kind: string): SuccessionRule | undefined { return RULE_BY_KIND[kind]; }

export interface PolityInput {
  provinceCount: number; countries: { tag: string; kind: string }[]; capitals: CapitalRecord[];
  neighbors: { id: number; neighbors: number[] }[]; tradeLinks: [number, number][];   // pairs of province ids joined by a trade edge
}
export function buildPolityData(inp: PolityInput): PolityData {
  const n = inp.provinceCount, slots = inp.countries.length;
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`polity data: bad provinceCount ${n}`);
  if (slots < 1 || slots > POLITY.STATIC_SLOTS) throw new Error(`polity data: ${slots} countries exceed the ${POLITY.STATIC_SLOTS} static slots`);
  const tags = inp.countries.map((c) => c.tag), kinds = inp.countries.map((c) => c.kind);
  if (new Set(tags).size !== tags.length) throw new Error("polity data: duplicate country tag");
  const capital = new Uint16Array(POLITY.MAX_SLOTS), seen = new Set<string>();
  for (const r of inp.capitals) {
    const i = tags.indexOf(r.tag); if (i < 0) throw new Error(`polity data: capital for unknown tag ${r.tag}`);
    if (seen.has(r.tag)) throw new Error(`polity data: duplicate capital for ${r.tag}`); seen.add(r.tag);
    if (!Number.isInteger(r.capital_province) || r.capital_province < 1 || r.capital_province > n) throw new Error(`polity data: capital ${r.capital_province} of ${r.tag} is not a province`);
    capital[i + 1] = r.capital_province;
  }
  for (let i = 0; i < slots; i++) { if (kinds[i] !== "stateless" && !capital[i + 1]) throw new Error(`polity data: no capital for ${tags[i]}`); if (kinds[i] !== "stateless" && !RULE_BY_KIND[kinds[i]!]) throw new Error(`polity data: unknown kind ${kinds[i]} for ${tags[i]}`); }
  const links: number[][] = Array.from({ length: n }, () => []), wts: number[][] = Array.from({ length: n }, () => []);
  const add = (a: number, b: number, w: number) => { if (a === b || a < 1 || b < 1 || a > n || b > n) return; const x = links[a - 1]!, k = x.indexOf(b - 1); if (k >= 0) { if (wts[a - 1]![k]! > w) wts[a - 1]![k] = w; } else { x.push(b - 1); wts[a - 1]!.push(w); } };
  for (const r of inp.neighbors) for (const m of r.neighbors) { add(r.id, m, 1); add(m, r.id, 1); }
  for (const [a, b] of inp.tradeLinks) { add(a, b, 2); add(b, a, 2); }
  const adjOffset = new Int32Array(n + 1); let tot = 0; for (let i = 0; i < n; i++) { adjOffset[i] = tot; tot += links[i]!.length; } adjOffset[n] = tot;
  const adj = new Int32Array(tot), adjW = new Uint8Array(tot); let k = 0;
  for (let i = 0; i < n; i++) { const idx = links[i]!.map((_, j) => j).sort((a, b) => links[i]![a]! - links[i]![b]!); for (const j of idx) { adj[k] = links[i]![j]!; adjW[k] = wts[i]![j]!; k++; } }
  return { provinceCount: n, slotCount: slots, tags, kinds, capital, adjOffset, adj, adjW };
}

export interface PolitySystem extends System {
  data: PolityData;
  /** Initialise the starting political world from the CURRENT M2 state (design §4). Uses only keyed randomness (domain INIT): never touches the campaign stream. */
  init(state: WorldState, projected: boolean): void;
  /** Administrative distance (0..D_MAX) of a province (1-based id) from its owner's capital, as of the last recompute. */
  distance(province: number): number;
  /** Finance read-out for one slot (panel and tests). */
  finance(state: WorldState, slot: number): FinanceView | null;
  /** Cumulative diagnostics since this system object was created (NOT saved): per slot inflow, paid and written-off debt, for the conservation tests. */
  coupling: Coupling; rawMods(state: WorldState, out: number[]): void;
  audit: { inflow: Float64Array; paid: Float64Array; writtenOff: Float64Array };
}
export interface FinanceView { provinces: number; base: number; revenue: number; spendDemand: number; taxRate: number; balance: number; debt: number; cap: number; phi: number; arrears: number; corruption: number; adminEff: number }

export function createPolitySystem(d: PolityData, graph?: TradeGraph, coupling: Coupling = COUPLING): PolitySystem {
  void graph;
  const n = d.provinceCount, S = POLITY.MAX_SLOTS;
  const dist = new Uint8Array(n), snapOwner = new Uint16Array(n);
  let distValid = false;
  // scratch (fixed size, no allocation in the tick loop)
  const cnt = new Float64Array(S), devSum = new Float64Array(S), base = new Float64Array(S), adminEffA = new Float64Array(S), gross = new Float64Array(S), spend = new Float64Array(S);
  const audit = { inflow: new Float64Array(S), paid: new Float64Array(S), writtenOff: new Float64Array(S) };
  const cost = new Uint8Array(n);

  /** Dial's algorithm from a capital over the administrative graph; entering a province the polity does not own costs +1. Costs are capped at D_MAX. */
  function distancesFor(state: WorldState, slot: number): void {
    const own = state.provinceOwner, cap = d.capital[slot]!;
    cost.fill(255);
    let start = cap && own[cap - 1] === slot ? cap - 1 : -1;
    if (start < 0) { // capital not owned (or none): nearest owned province by lowest id becomes the start so every owned province still gets a finite distance
      for (let i = 0; i < n; i++) if (own[i] === slot) { start = i; break; }
      if (start < 0) return;
    }
    const buckets: number[][] = []; for (let b = 0; b <= PFIN.D_MAX; b++) buckets.push([]);
    cost[start] = 0; buckets[0]!.push(start);
    for (let b = 0; b <= PFIN.D_MAX; b++) {
      const q = buckets[b]!;
      for (let qi = 0; qi < q.length; qi++) {
        const u = q[qi]!; if (cost[u] !== b) continue;
        for (let e = d.adjOffset[u]!; e < d.adjOffset[u + 1]!; e++) {
          const v = d.adj[e]!, c = b + d.adjW[e]! + (own[v] === slot ? 0 : 1);
          if (c <= PFIN.D_MAX && c < cost[v]!) { cost[v] = c; buckets[c]!.push(v); }
        }
      }
    }
  }
  function recomputeDistances(state: WorldState): void {
    dist.fill(PFIN.D_MAX); const p = state.polity;
    for (let s = 1; s <= d.slotCount; s++) {
      if (p.status[s] !== SLOT_ALIVE || s === POLITY.TRB_SLOT) continue;
      distancesFor(state, s);
      for (let i = 0; i < n; i++) if (state.provinceOwner[i] === s) dist[i] = cost[i]! <= PFIN.D_MAX ? cost[i]! : PFIN.D_MAX;
    }
    snapOwner.set(state.provinceOwner); distValid = true;
  }
  const ownersChanged = (state: WorldState) => { if (!distValid) return true; const o = state.provinceOwner; for (let i = 0; i < n; i++) if (o[i] !== snapOwner[i]) return true; return false; };

  /** Per-slot aggregates for the current month. Reductions run in ascending province id (determinism rule). */
  function aggregate(state: WorldState): void {
    const e = state.econ, o = state.provinceOwner, p = state.polity;
    cnt.fill(0); devSum.fill(0); base.fill(0);
    for (let i = 0; i < n; i++) { const s = o[i]!; if (!s) continue; cnt[s] = cnt[s]! + 1; devSum[s] = devSum[s]! + fin(e.dev[i]!); base[s] = base[s]! + fin(e.output[i]!); }
    for (let s = 1; s <= d.slotCount; s++) {
      if (!cnt[s]) { adminEffA[s] = 0; continue; }
      adminEffA[s] = clamp(PFIN.ADM_BASE + 3 * (p.rulerAdmin[s]! - 5.5) - 6 * Math.log2(cnt[s]!) + 0.1 * (devSum[s]! / cnt[s]!) - 15 * p.regency[s]! - 10 * p.crisis[s]!, 0, 100);
    }
  }
  /** Revenue-at-rate-1 (`gross`) and spending demand per slot, from aggregates; fundEff uses each slot's last phi. */
  function flows(state: WorldState, useFundEff: boolean): void {
    const e = state.econ, o = state.provinceOwner, p = state.polity, st = state.provinceStability;
    gross.fill(0); spend.fill(0);
    for (let i = 0; i < n; i++) {
      const s = o[i]!; if (!s || p.status[s] !== SLOT_ALIVE || s === POLITY.TRB_SLOT) continue;
      const out = fin(e.output[i]!), dd = dist[i]!;
      const fund = useFundEff ? 0.5 + 0.5 * p.phi[s]! : 1;
      const collect = clamp((adminEffA[s]! / 100) * fund * (1 - PFIN.DIST_LOSS * dd / PFIN.D_MAX) * (1 - PFIN.CORR_MAX * p.corruption[s]!) * Math.sqrt(Math.max(0, st[i]!) / 100), 0, 1);
      gross[s] = gross[s]! + out * collect; spend[s] = spend[s]! + PFIN.KAPPA * out * (1 + PFIN.DELTA * dd);
    }
    for (let s = 1; s <= d.slotCount; s++) if (cnt[s] && s !== POLITY.TRB_SLOT) spend[s] = spend[s]! + PFIN.GAMMA * base[s]! + PFIN.ADMIN_FIXED * cnt[s]!;
  }

  function init(state: WorldState, projected: boolean): void {
    const p = state.polity, e = state.econ, tick = state.tick, seed = state.seed;
    if (!e.ready) throw new Error("polity init needs an initialised economy");
    if (p.ready) throw new Error("polity already initialised");
    const o = state.provinceOwner; cnt.fill(0); for (let i = 0; i < n; i++) if (o[i]) cnt[o[i]!] = cnt[o[i]!]! + 1;
    // slots: every static country with at least one province is alive; one with none is a tombstone (its tag is never reissued)
    for (let s = 1; s <= d.slotCount; s++) { if (cnt[s]) activateStatic(p, s); else { activateStatic(p, s); tombstone(p, s, tick); } }
    for (let s = 1; s <= d.slotCount; s++) {
      if (p.status[s] !== SLOT_ALIVE || s === POLITY.TRB_SLOT) continue;
      // capital: the sourced one if the state still owns it, else its most populous province (lowest id on ties): flagged by the caller's notice
      let cap = d.capital[s]!; if (!cap || o[cap - 1] !== s) { cap = 0; let best = -1; for (let i = 0; i < n; i++) if (o[i] === s && e.pop[i]! > best) { best = e.pop[i]!; cap = i + 1; } }
      p.capital[s] = cap;
      const rule = successionRule(d.kinds[s - 1]!)!;
      const key = s | (p.gen[s]! << 8);
      const u1 = keyed01(seed, RNG_DOMAIN.INIT, key, tick, 0), u2 = keyed01(seed, RNG_DOMAIN.INIT, key, tick, 1), u3 = keyed01(seed, RNG_DOMAIN.INIT, key, tick, 2);
      const N = keyedNormal(seed, RNG_DOMAIN.INIT, key, tick, 3);
      const age = 18 + Math.round(52 * (u1 + u2) / 2), accessionAge = 16 + Math.floor(u3 * (age - 16)), reignYears = age - accessionAge;
      p.rulerBorn[s] = tick - age * YEAR; p.rulerAccession[s] = tick - reignYears * YEAR;
      p.rulerAdmin[s] = clamp(Math.round(5.5 + 2 * N), 1, 10);
      const house = addHouse(p, tick, s); p.rulerHouse[s] = house; p.houseMembers[house] = 1; p.houseRuling[house] = 1;
      p.legitimacy[s] = clamp(55 + 3 * (p.rulerAdmin[s]! - 5.5) + Math.min(10, reignYears / 3) + 2 * N, 30, 85);
      p.corruption[s] = PFIN.CORRUPTION0; p.phi[s] = 1; p.arrears[s] = 0; p.regency[s] = 0; p.crisis[s] = 0;
      // heirs
      const hered = rule === "hereditary", factor = hered ? 1 : 0.5, maxH = hered ? POLITY.MAX_HEIRS : 2;
      const expected = clamp((age - 20) / 12, 0, 3) * factor, count = Math.min(maxH, Math.floor(expected + keyed01(seed, RNG_DOMAIN.INIT, key, tick, 4)));
      for (let h = 0; h < count; h++) {
        const kk = 10 + h * 4, born = p.rulerBorn[s]! + (20 + Math.floor(keyed01(seed, RNG_DOMAIN.INIT, key, tick, kk) * 15) + 2 * h) * YEAR;
        if (born > tick) continue;
        const Nh = keyedNormal(seed, RNG_DOMAIN.INIT, key, tick, kk + 1);
        if (addHeir(p, s, house, born, clamp(Math.round(5.5 + 2 * Nh), 1, 10), h)) p.houseMembers[house] = p.houseMembers[house]! + 1;
      }
    }
    recomputeDistances(state); aggregate(state);
    flows(state, false);
    for (let s = 1; s <= d.slotCount; s++) {
      if (p.status[s] !== SLOT_ALIVE || s === POLITY.TRB_SLOT) continue;
      const g = gross[s]!, sd = spend[s]!;
      const rate = g > PFIN.EPS ? clamp(sd / g, FIN.TAX_MIN, FIN.TAX_MAX) : FIN.TAX_MIN;
      p.taxRate[s] = rate; p.balance[s] = 0.25 * sd; p.spendEMA[s] = sd; p.revEMA[s] = rate * g;
    }
    p.projected = projected ? 1 : 0; p.ready = 1;
    const bad = polityStructureError(p, n); if (bad) throw new Error(`polity init produced an invalid state: ${bad}`);
  }

  /** Step 6 (design §6): recompute stabMod for every province from the FINAL state of this month; read by economy next month (intentional one-month lag). */
  function computeStabMod(state: WorldState): void {
    const p = state.polity, o = state.provinceOwner, c = coupling, mod = p.stabMod;
    for (let i = 0; i < n; i++) {
      const s = o[i]!;
      if (!s || s === POLITY.TRB_SLOT || p.status[s] !== SLOT_ALIVE) { mod[i] = 0; continue; }
      const cap = FIN.DEBT_YEARS * p.revEMA[s]!, fp = Math.max(clamp(Math.max(0, -p.balance[s]!) / Math.max(cap, PFIN.EPS), 0, 1), p.arrears[s]!);
      const dTax = (p.taxRate[s]! - c.TAX_REF) / (FIN.TAX_MAX - c.TAX_REF);
      const raw = -c.KT * dTax + c.KL * (p.legitimacy[s]! - c.L_REF) / 100 - c.KC * p.crisis[s]! - c.KF * fp + c.KA * (adminEffA[s]! - c.ADM_REF) / 100 + c.MOD_BIAS;
      mod[i] = clamp(raw, c.MOD_MIN, c.MOD_MAX);
    }
  }
  /** Unbiased modifiers at the current state (for the one-off MOD_BIAS calibration and the report). */
  function rawMods(state: WorldState, out: number[]): void { const save = coupling.MOD_BIAS; coupling.MOD_BIAS = 0; aggregate(state); computeStabMod(state); coupling.MOD_BIAS = save; const p = state.polity; for (let i = 0; i < n; i++) if (state.provinceOwner[i] && state.provinceOwner[i] !== POLITY.TRB_SLOT) out.push(p.stabMod[i]!); }

  function monthly(state: WorldState): void {
    const p = state.polity, dt = prevMonthDays(state.tick) / YEAR;
    if (ownersChanged(state)) recomputeDistances(state);
    aggregate(state); flows(state, true);
    const tauStep = Math.min(1, dt / PFIN.TAU_YEARS);
    for (let s = 1; s <= d.slotCount; s++) {
      if (p.status[s] !== SLOT_ALIVE || s === POLITY.TRB_SLOT || !cnt[s]) continue;   // a state with no provinces is not processed until M3.4 handles collapse
      const revenue = p.taxRate[s]! * gross[s]!, inflow = revenue * dt, need = spend[s]! * dt;
      const cap = FIN.DEBT_YEARS * p.revEMA[s]!;
      const paid = Math.min(need, inflow + Math.max(0, p.balance[s]! + cap));
      let bal = p.balance[s]! + inflow - paid;
      // phi, arrears
      const phi = need > PFIN.EPS ? paid / need : 1;
      p.arrears[s] = clamp(p.arrears[s]! + ((1 - phi) - p.arrears[s]!) * tauStep, 0, 1);
      // revenue EMA first, then enforce the cap on the NEW cap: any debt above it is repudiated (explicit conservation term), keeping the hard invariant
      p.revEMA[s] = Math.max(0, p.revEMA[s]! + (revenue - p.revEMA[s]!) * tauStep);
      p.spendEMA[s] = Math.max(0, p.spendEMA[s]! + (spend[s]! - p.spendEMA[s]!) * tauStep);
      const newCap = FIN.DEBT_YEARS * p.revEMA[s]!;
      if (bal < -newCap) { p.writtenOff[s] = p.writtenOff[s]! + (-newCap - bal); bal = -newCap; }
      audit.inflow[s] = audit.inflow[s]! + inflow; audit.paid[s] = audit.paid[s]! + paid; audit.writtenOff[s] = audit.writtenOff[s]! + (bal - (p.balance[s]! + inflow - paid));
      p.balance[s] = bal; p.phi[s] = phi;
      // tax rule: fixed, rate-limited
      if (base[s]! > PFIN.EPS) {
        if (phi < 1 - 1e-9 || bal < 0) p.taxRate[s] = clamp(p.taxRate[s]! + FIN.TAX_STEP * dt, FIN.TAX_MIN, FIN.TAX_MAX);
        else if (bal > 1.0 * p.spendEMA[s]!) p.taxRate[s] = clamp(p.taxRate[s]! - 0.5 * FIN.TAX_STEP * dt, FIN.TAX_MIN, FIN.TAX_MAX);
      }
      // corruption: slow state; legitimacy is static in M3.1
      p.corruption[s] = clamp(p.corruption[s]! + (PFIN.C_UP * (1 - p.legitimacy[s]! / 100) - PFIN.C_DOWN * adminEffA[s]! / 100) * dt, 0, 1);
    }
    computeStabMod(state);
  }

  return {
    name: "polity", data: d, init, audit, coupling, rawMods,
    distance: (province) => dist[province - 1] ?? PFIN.D_MAX,
    finance(state, s) {
      const p = state.polity; if (!p.ready || s < 1 || s > d.slotCount || p.status[s] !== SLOT_ALIVE || s === POLITY.TRB_SLOT) return null;
      aggregate(state); flows(state, true);
      const rev = p.taxRate[s]! * gross[s]!;
      return { provinces: cnt[s]!, base: base[s]!, revenue: rev, spendDemand: spend[s]!, taxRate: p.taxRate[s]!, balance: p.balance[s]!, debt: Math.max(0, -p.balance[s]!), cap: FIN.DEBT_YEARS * p.revEMA[s]!, phi: p.phi[s]!, arrears: p.arrears[s]!, corruption: p.corruption[s]!, adminEff: adminEffA[s]! };
    },
    run(state) {
      if (!state.polity.ready || !state.econ.ready || state.tick === 0 || !isMonthStart(state.tick)) return;
      monthly(state);
    },
  };
}
void SLOT_FREE; void SLOT_TOMB;
