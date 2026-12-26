import { isMonthStart, prevMonthDays } from "../core/calendar";
import { nextRandom } from "../core/rng";
import type { TradeGraph } from "./trade";
import type { SimEvent, System, WorldState } from "./types";

/**
 * M2 provincial population and economy. Portable, deterministic, no DOM.
 *
 * Units: one RATION = one person's food for one year. Capacities are rations per year; output is in abstract "value units".
 * EVERY constant below is a MODELLING ASSUMPTION chosen for plausible, stable behaviour. None is a sourced historical figure.
 *
 * Cadence: the system acts on the first day of each month (and settles the month that just ended). On 1 January it also
 * draws the year's harvest and updates development. Order inside a month is fixed and acyclic (each stage reads values from
 * the previous month where the dependency would otherwise be circular):
 *   1. production  = f(development, labour, stability[last month], harvest)
 *   2. food balance (production vs population need, granary)         -> foodRatio
 *   3. population growth / famine / crowding                          -> pop
 *   4. distress migration to neighbours with spare capacity           -> pop
 *   5. economic output (+ transit commerce from last trade update)    -> output, surplus
 *   6. stability moves toward a causal target                         -> stability (read by trade next update and by stage 1 next month)
 */

// ---- tunable assumptions -------------------------------------------------------------------------------------------
export const ECON = {
  DEV_BASE: 0.75, DEV_SLOPE: 0.5,        // devMult = 0.75 + 0.5*dev/100  (dev 0 -> 0.75x, 100 -> 1.25x food capacity)
  STAB_BASE: 0.85, STAB_SLOPE: 0.15,     // stabMult = 0.85 + 0.15*stab/100 (unrest costs up to 15% of production)
  LABOUR_SHARE: 0.6,                      // population needed (as share of capacity) to work all the land; below it production scales with population
  STOCK_CAP: 0.25,                        // granary holds up to a quarter year (3 months) of the province's consumption
  SPOILAGE: 0.10,                         // granary loses 10% per year
  GROWTH_MAX: 0.008,                      // max natural growth, per year, with ample food
  RATIO_FULL_GROWTH: 1.5,                 // food ratio at which growth reaches GROWTH_MAX
  FAMINE_MORT: 0.30,                      // extra annual mortality at food ratio 0 (scaled linearly by shortfall)
  CROWD_START: 0.7, CROWD_SPAN: 0.3,      // crowding pressure ramps from 0 to 1 as pop/capacity goes 0.7 -> 1.0
  CROWD_MORT: 0.004,                      // annual mortality at full crowding: lumped proxy for density-dependent disease. NOT specific epidemics.
  POP_FLOOR: 100,                         // a populated province never drops below this (no extinction / divide-by-zero)
  MIG_MAX: 0.08,                          // annual share of a starving province's people that try to leave (at ratio 0)
  MIG_SPARE: 0.9,                         // neighbours accept people up to this share of their capacity
  MIG_FRACTION: 0.5,                      // never move more than half of the receivers' combined spare room in one month
  HARVEST_SD_LOCAL: 0.10, HARVEST_SD_REGION: 0.10,   // harvest = 1 + local noise + a shock shared by the province's region cluster (droughts are regional)
  HARVEST_MIN: 0.4, HARVEST_MAX: 1.35,
  DEV_GAIN: 0.10, DEV_LOSS: 0.05,         // per year: intensification when crowded and orderly; neglect when unstable
  DEV_PRESSURE: 0.8, DEV_GAIN_STAB: 50, DEV_LOSS_STAB: 30,
  MAT_VALUE: 2.0,                         // value of one unit of materials relative to one ration
  TRADE_VALUE_PER_FLOW: 3000,             // value units/yr per unit of trade flow passing through a province. ARBITRARY scale: flows come from placeholder demands.
  STAB_TARGET_BASE: 70,                   // stability of an orderly, fed, uncrowded province
  STAB_FOOD: 45, STAB_CROWD: 15, STAB_ECON: 10, // target penalties/bonus (points)
  OUT_REF: 1.1,                           // reference output per person (value units/yr) for the economic-conditions term
  STAB_RATE: 0.15, STAB_MAX_STEP: 3,      // stability closes 15% of the gap to target per month, at most 3 points
  FAMINE_RATIO: 0.7,                      // a FAMINE event fires when food ratio falls below this from above
} as const;

/** Static per-province economic inputs (DATA, not state). Arrays indexed by province id - 1. */
export interface EconData {
  provinceCount: number;
  pop0: Float64Array; dev0: Float32Array;
  capFarm: Float64Array; capPastoral: Float64Array; capMarine: Float64Array; capMaterials: Float64Array;
  cluster: Int16Array; clusterCount: number;   // climate cluster (region) of each province: harvests are correlated within it
  adjOffset: Int32Array; adj: Int32Array;   // CSR adjacency of provinces (0-based indices)
}
export interface EconInput {
  provinceCount: number;
  provinces: { id: number; pop0: number; dev0: number; capFarm: number; capPastoral: number; capMarine: number; capMaterials: number; cluster?: number }[];
  neighbors: { id: number; neighbors: number[] }[];   // province ids (1-based)
}
export function buildEconData(inp: EconInput): EconData {
  const n = inp.provinceCount;
  const d: EconData = { provinceCount: n, pop0: new Float64Array(n), dev0: new Float32Array(n), capFarm: new Float64Array(n), capPastoral: new Float64Array(n),
    capMarine: new Float64Array(n), capMaterials: new Float64Array(n), cluster: new Int16Array(n), clusterCount: 1, adjOffset: new Int32Array(n + 1), adj: new Int32Array(0) };
  for (const p of inp.provinces) {
    const i = p.id - 1; if (i < 0 || i >= n) throw new Error(`econ record for unknown province ${p.id}`);
    for (const v of [p.pop0, p.dev0, p.capFarm, p.capPastoral, p.capMarine, p.capMaterials]) if (!Number.isFinite(v) || v < 0) throw new Error(`econ record ${p.id} has a non-finite or negative value`);
    if (p.dev0 > 100) throw new Error(`econ record ${p.id}: development above 100`);
    if (p.pop0 > 0 && p.capFarm + p.capPastoral + p.capMarine <= 0) throw new Error(`econ record ${p.id}: population without any food capacity`);
    d.pop0[i] = p.pop0; d.dev0[i] = p.dev0; d.capFarm[i] = p.capFarm; d.capPastoral[i] = p.capPastoral; d.capMarine[i] = p.capMarine; d.capMaterials[i] = p.capMaterials;
    d.cluster[i] = p.cluster ?? 0; if ((p.cluster ?? 0) + 1 > d.clusterCount) d.clusterCount = (p.cluster ?? 0) + 1;
  }
  const lists: number[][] = Array.from({ length: n }, () => []);
  for (const r of inp.neighbors) for (const nb of r.neighbors) { const a = r.id - 1, b = nb - 1; if (a >= 0 && b >= 0 && a < n && b < n && a !== b) { if (!lists[a]!.includes(b)) lists[a]!.push(b); if (!lists[b]!.includes(a)) lists[b]!.push(a); } }
  const flat: number[] = [];
  for (let i = 0; i < n; i++) { lists[i]!.sort((x, y) => x - y); d.adjOffset[i] = flat.length; flat.push(...lists[i]!); }
  d.adjOffset[n] = flat.length; d.adj = Int32Array.from(flat);
  return d;
}

// ---- pure helpers (exported for tests) -------------------------------------------------------------------------------
export const devMult = (dev: number) => ECON.DEV_BASE + ECON.DEV_SLOPE * dev / 100;
export const stabMult = (stab: number) => ECON.STAB_BASE + ECON.STAB_SLOPE * stab / 100;
const clamp = (x: number, lo: number, hi: number) => (x < lo ? lo : x > hi ? hi : x);
/** Food capacity in rations/year at the given development (the carrying capacity before stability and harvest). */
export const foodCapacity = (d: EconData, i: number, dev: number) => (d.capFarm[i]! + d.capPastoral[i]! + d.capMarine[i]!) * devMult(dev);
export const labourFactor = (pop: number, k0: number) => (k0 > 0 ? Math.min(1, pop / (ECON.LABOUR_SHARE * k0)) : 0);
export const crowding = (pop: number, k0: number) => (k0 > 0 ? clamp((pop / k0 - ECON.CROWD_START) / ECON.CROWD_SPAN, 0, 1) : 0);
/** Annual population growth rate (fraction/year) from the food ratio and crowding. */
export function growthRate(ratio: number, crowd: number): number {
  const g = ratio >= 1 ? ECON.GROWTH_MAX * Math.min(1, (ratio - 1) / (ECON.RATIO_FULL_GROWTH - 1)) : -ECON.FAMINE_MORT * (1 - ratio);
  return g - ECON.CROWD_MORT * crowd;
}
/** The stability the causes pull toward. Causes: food shortage, population crowding, economic conditions. Taxation, legitimacy, war: not modelled (no data/mechanics yet). */
export function stabilityTarget(ratio: number, crowd: number, outputPerCapita: number): number {
  const econ = clamp(outputPerCapita / ECON.OUT_REF - 1, -0.5, 0.5);
  return clamp(ECON.STAB_TARGET_BASE - ECON.STAB_FOOD * clamp(1 - ratio, 0, 1) - ECON.STAB_CROWD * crowd + ECON.STAB_ECON * econ, 0, 100);
}

/** Fill a new (or migrated) world's economy from data, with derived values and stability at their balance point. No time passes. */
export function initEconomy(state: WorldState, d: EconData, transit?: Float64Array): void {
  const e = state.econ, n = state.provinceCount;
  for (let i = 0; i < n && i < d.provinceCount; i++) {
    e.pop[i] = d.pop0[i]!; e.dev[i] = d.dev0[i]!; e.harvest[i] = 1;
    e.stock[i] = 0.25 * d.pop0[i]!;
    const k0 = foodCapacity(d, i, e.dev[i]!), pop = e.pop[i]!;
    if (k0 <= 0 || pop <= 0) { e.foodRatio[i] = 1; e.output[i] = 0; e.surplus[i] = 0; e.stabTarget[i] = ECON.STAB_TARGET_BASE; state.provinceStability[i] = ECON.STAB_TARGET_BASE; continue; }
    const lab = labourFactor(pop, k0), sm = stabMult(ECON.STAB_TARGET_BASE);
    const prod = k0 * lab * sm, mat = d.capMaterials[i]! * devMult(e.dev[i]!) * lab * sm;
    e.foodRatio[i] = prod / pop; e.surplus[i] = prod - pop;
    e.output[i] = prod + ECON.MAT_VALUE * mat + ECON.TRADE_VALUE_PER_FLOW * (transit?.[i] ?? 0);
    const tgt = stabilityTarget(e.foodRatio[i]!, crowding(pop, k0), e.output[i]! / pop);
    e.stabTarget[i] = tgt; state.provinceStability[i] = tgt;
  }
  e.ready = 1;
}


/**
 * Distress migration: a province with food ratio < 1 sends pop*MIG_MAX*(1-ratio)*dt people to adjacent provinces with ratio >= 1 and room,
 * split in proportion to room. Room is tracked live (pop + inflow already assigned this month), so several senders cannot overfill one receiver
 * beyond MIG_SPARE*capacity. Senders are processed in index order (deterministic). Applies the result to `pop` in place; `delta` is scratch.
 * Total population is conserved (sum of deltas is 0 up to floating-point rounding) and no province drops below POP_FLOOR through migration.
 */
export function migrateDistress(d: EconData, pop: Float64Array, ratio: ArrayLike<number>, k0: ArrayLike<number>, dt: number, delta: Float64Array): void {
  const n = d.provinceCount; delta.fill(0);
  const room = (q: number) => (ratio[q]! >= 1 ? Math.max(0, ECON.MIG_SPARE * k0[q]! - pop[q]! - delta[q]!) : 0);
  for (let i = 0; i < n; i++) {
    const p = pop[i]!, r = ratio[i]!; if (r >= 1 || p <= ECON.POP_FLOOR) continue;
    let roomTotal = 0;
    for (let j = d.adjOffset[i]!; j < d.adjOffset[i + 1]!; j++) roomTotal += room(d.adj[j]!);
    if (roomTotal <= 0) continue;
    const moved = Math.min(p * ECON.MIG_MAX * (1 - r) * dt, ECON.MIG_FRACTION * roomTotal, p - ECON.POP_FLOOR);
    if (!(moved > 0)) continue;
    delta[i] = delta[i]! - moved;
    for (let j = d.adjOffset[i]!; j < d.adjOffset[i + 1]!; j++) { const q = d.adj[j]!, sp = room(q); if (sp > 0) delta[q] = delta[q]! + moved * sp / roomTotal; }
  }
  for (let i = 0; i < n; i++) if (delta[i]) pop[i] = pop[i]! + delta[i]!;
}

/** Sum of trade flow touching each province (half of each edge's flow to each endpoint's province). */
function computeTransit(graph: TradeGraph | undefined, state: WorldState, out: Float64Array): void {
  out.fill(0); if (!graph) return;
  const f = state.trade.flow; if (f.length !== graph.edgeCount) return;
  for (let e = 0; e < graph.edgeCount; e++) {
    const fl = f[e]!; if (fl <= 0) continue;
    const pa = graph.nodeProvince[graph.edgeA[e]!]!, pb = graph.nodeProvince[graph.edgeB[e]!]!;
    if (pa) out[pa - 1] = out[pa - 1]! + fl / 2; if (pb) out[pb - 1] = out[pb - 1]! + fl / 2;
  }
}

export interface EconomySystem extends System { data: EconData; settle(state: WorldState): void }
export function createEconomySystem(d: EconData, graph?: TradeGraph): EconomySystem {
  const n = d.provinceCount;
  const regional = new Float64Array(d.clusterCount), transit = new Float64Array(n), delta = new Float64Array(n), k0s = new Float64Array(n);   // scratch, fixed size
  const settle = (state: WorldState) => { computeTransit(graph, state, transit); initEconomy(state, d, transit); };

  function annual(state: WorldState): void {
    const e = state.econ;
    const normal = () => (nextRandom(state) + nextRandom(state) + nextRandom(state) - 1.5) / 0.5;   // ~N(0,1), 3 draws
    for (let c = 0; c < d.clusterCount; c++) regional[c] = normal();   // fixed draw order and count => deterministic RNG consumption
    for (let i = 0; i < n; i++) {
      e.harvest[i] = clamp(1 + ECON.HARVEST_SD_REGION * regional[d.cluster[i]!]! + ECON.HARVEST_SD_LOCAL * normal(), ECON.HARVEST_MIN, ECON.HARVEST_MAX);
      const k0 = foodCapacity(d, i, e.dev[i]!); if (k0 <= 0) continue;
      const stab = state.provinceStability[i]!, pressure = e.pop[i]! / k0;
      if (stab >= ECON.DEV_GAIN_STAB && e.foodRatio[i]! >= 1 && pressure >= ECON.DEV_PRESSURE) e.dev[i] = Math.min(100, e.dev[i]! + ECON.DEV_GAIN);
      else if (stab < ECON.DEV_LOSS_STAB) e.dev[i] = Math.max(0, e.dev[i]! - ECON.DEV_LOSS);
    }
  }

  function monthly(state: WorldState, events: SimEvent[]): void {
    const e = state.econ, dt = prevMonthDays(state.tick) / 365;
    computeTransit(graph, state, transit);
    delta.fill(0);
    // stages 1-3: production, food balance, growth
    for (let i = 0; i < n; i++) {
      const k0 = foodCapacity(d, i, e.dev[i]!); k0s[i] = k0;
      const pop = e.pop[i]!; if (k0 <= 0 || pop <= 0) continue;
      const lab = labourFactor(pop, k0), sm = stabMult(state.provinceStability[i]!);
      const prod = k0 * lab * sm * e.harvest[i]!;
      const need = pop * dt, supply = prod * dt;
      let stock = e.stock[i]! * (1 - ECON.SPOILAGE * dt), ratio: number;
      if (supply >= need) { stock = Math.min(stock + (supply - need), ECON.STOCK_CAP * pop); ratio = supply / need; }
      else { const draw = Math.min(stock, need - supply); stock -= draw; ratio = (supply + draw) / need; }
      const prev = e.foodRatio[i]!;
      e.stock[i] = stock; e.foodRatio[i] = ratio;
      if (prev >= ECON.FAMINE_RATIO && ratio < ECON.FAMINE_RATIO) events.push({ type: "FAMINE", tick: state.tick, province: i, ratio });
      const g = growthRate(ratio, crowding(pop, k0));
      e.pop[i] = Math.max(ECON.POP_FLOOR, pop * (1 + g * dt));
      e.surplus[i] = prod - pop;
    }
    // stage 4: distress migration (conserves people)
    migrateDistress(d, e.pop, e.foodRatio, k0s, dt, delta);
    // stages 5-6: output, causal stability
    for (let i = 0; i < n; i++) {
      const k0 = k0s[i]!, pop = e.pop[i]!; if (k0 <= 0 || pop <= 0) continue;
      const lab = labourFactor(pop, k0), sm = stabMult(state.provinceStability[i]!), dv = devMult(e.dev[i]!);
      const prod = k0 * lab * sm * e.harvest[i]!, mat = d.capMaterials[i]! * dv * lab * sm;
      e.output[i] = prod + ECON.MAT_VALUE * mat + ECON.TRADE_VALUE_PER_FLOW * transit[i]!;
      const tgt = stabilityTarget(e.foodRatio[i]!, crowding(pop, k0), e.output[i]! / pop);
      e.stabTarget[i] = tgt;
      const s = state.provinceStability[i]!;
      state.provinceStability[i] = clamp(s + clamp((tgt - s) * ECON.STAB_RATE, -ECON.STAB_MAX_STEP, ECON.STAB_MAX_STEP), 0, 100);
    }
  }

  return {
    name: "economy", data: d, settle,
    run(state, events) {
      if (!state.econ.ready || state.tick === 0 || !isMonthStart(state.tick)) return;
      if (state.econ.pop.length !== n) throw new Error("economy data does not match world size");
      if (state.tick % 365 === 0) annual(state);
      monthly(state, events);
    },
  };
}
