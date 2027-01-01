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
const MAX_PROVINCES = 65535, MAX_CLUSTER = 32767;   // limits of the typed arrays that hold them (province ids/owners: Uint16, cluster: Int16)
/**
 * Builds the static economic inputs. Strict by design: every province 1..provinceCount must have exactly one record, ids must be valid integers,
 * cluster ids must fit Int16, and neighbour lists must reference existing provinces, have no duplicates or self-references and be symmetric.
 * Anything else throws an Error naming the offending input. (The real map data satisfies all of this, see tests.)
 */
export function buildEconData(inp: EconInput): EconData {
  const n = inp.provinceCount, bad = (msg: string): never => { throw new Error(`buildEconData: ${msg}`); };
  if (!Number.isInteger(n) || n < 1 || n > MAX_PROVINCES) bad(`provinceCount must be an integer 1..${MAX_PROVINCES}, got ${n}`);
  const d: EconData = { provinceCount: n, pop0: new Float64Array(n), dev0: new Float32Array(n), capFarm: new Float64Array(n), capPastoral: new Float64Array(n),
    capMarine: new Float64Array(n), capMaterials: new Float64Array(n), cluster: new Int16Array(n), clusterCount: 1, adjOffset: new Int32Array(n + 1), adj: new Int32Array(0) };
  const seen = new Uint8Array(n);
  for (const p of inp.provinces) {
    if (!Number.isInteger(p.id) || p.id < 1 || p.id > n) bad(`invalid province id ${p.id} (expected an integer 1..${n})`);
    const i = p.id - 1; if (seen[i]) bad(`duplicate economic record for province ${p.id}`); seen[i] = 1;
    for (const [k, v] of [["pop0", p.pop0], ["dev0", p.dev0], ["capFarm", p.capFarm], ["capPastoral", p.capPastoral], ["capMarine", p.capMarine], ["capMaterials", p.capMaterials]] as const)
      if (typeof v !== "number" || !Number.isFinite(v) || v < 0) bad(`province ${p.id}: ${k} must be a finite number >= 0, got ${v}`);
    if (p.dev0 > 100) bad(`province ${p.id}: dev0 ${p.dev0} is above 100`);
    if (p.pop0 > 0 && p.capFarm + p.capPastoral + p.capMarine <= 0) bad(`province ${p.id}: population ${p.pop0} without any food capacity`);
    const c = p.cluster ?? 0;
    if (!Number.isInteger(c) || c < 0 || c > MAX_CLUSTER) bad(`province ${p.id}: cluster ${c} must be an integer 0..${MAX_CLUSTER} (Int16 storage)`);
    d.pop0[i] = p.pop0; d.dev0[i] = p.dev0; d.capFarm[i] = p.capFarm; d.capPastoral[i] = p.capPastoral; d.capMarine[i] = p.capMarine; d.capMaterials[i] = p.capMaterials;
    d.cluster[i] = c; if (c + 1 > d.clusterCount) d.clusterCount = c + 1;
  }
  const missing: number[] = []; for (let i = 0; i < n; i++) if (!seen[i]) missing.push(i + 1);
  if (missing.length) bad(`${missing.length} province(s) have no economic record: ${missing.slice(0, 10).join(", ")}${missing.length > 10 ? ", ..." : ""}`);
  const lists: Set<number>[] = Array.from({ length: n }, () => new Set<number>()), listed = new Uint8Array(n);
  for (const r of inp.neighbors) {
    if (!Number.isInteger(r.id) || r.id < 1 || r.id > n) bad(`neighbour record for unknown province ${r.id}`);
    const a = r.id - 1; if (listed[a]) bad(`duplicate neighbour record for province ${r.id}`); listed[a] = 1;
    for (const nb of r.neighbors) {
      if (!Number.isInteger(nb) || nb < 1 || nb > n) bad(`province ${r.id} lists neighbour ${nb}, which is not a province (1..${n})`);
      if (nb === r.id) bad(`province ${r.id} lists itself as a neighbour`);
      if (lists[a]!.has(nb - 1)) bad(`province ${r.id} lists neighbour ${nb} twice`);
      lists[a]!.add(nb - 1);
    }
  }
  for (let a = 0; a < n; a++) for (const b of lists[a]!) if (!lists[b]!.has(a)) bad(`province ${a + 1} lists ${b + 1} as a neighbour but ${b + 1} does not list ${a + 1}`);
  const flat: number[] = [];
  for (let i = 0; i < n; i++) { d.adjOffset[i] = flat.length; flat.push(...[...lists[i]!].sort((x, y) => x - y)); }
  d.adjOffset[n] = flat.length; d.adj = Int32Array.from(flat);
  return d;
}

/**
 * Limits derived from the model itself (see the equations above), used to validate saves. Nothing here is a free-standing guess:
 *  - harvest is clamped to [HARVEST_MIN, HARVEST_MAX] when drawn (or is exactly 1);
 *  - food ratio = supply/need <= stabMult * harvest * labour-limited production / pop, and production/pop <= HARVEST_MAX / LABOUR_SHARE (2.25);
 *  - stock is capped at STOCK_CAP * pop when stored; pop can then shrink a little (crowding/famine) before the next clip, hence STOCK_SLACK;
 *  - a populated province has pop >= POP_FLOOR; nothing can push pop above what the best harvest of a fully developed province produces, and
 *    POP_CEIL_FACTOR (2) is deliberately loose headroom on that (pop above it would be in famine and could never have arisen from play);
 *  - development and stability are 0..100 by construction; surplus = production - pop >= -pop.
 * Float32 storage rounds values, hence F32_EPS.
 */
export const ECON_LIMITS = { RATIO_MAX: ECON.HARVEST_MAX / ECON.LABOUR_SHARE, STOCK_SLACK: 1.1, POP_CEIL_FACTOR: 2, F32_EPS: 1e-5 } as const;

/** Model-invariant check of a world's economy + stability arrays. Returns a message naming the offending province/field, or null if valid. */
export function econInvariantError(w: WorldState): string | null {
  const e = w.econ, n = w.provinceCount, L = ECON_LIMITS;
  if (e.ready !== 0 && e.ready !== 1) return `econ.ready must be 0 or 1, got ${e.ready}`;
  if (e.projected !== 0 && e.projected !== 1) return `econ.projected must be 0 or 1, got ${e.projected}`;
  if (e.projected === 1 && e.ready !== 1) return "econ.projected is set but the economy is not initialised";
  for (const k of ["pop", "dev", "stock", "harvest", "foodRatio", "output", "surplus", "stabTarget"] as const) if (e[k].length !== n) return `econ.${k} has ${e[k].length} entries for ${n} provinces`;
  if (w.provinceStability.length !== n) return `provinceStability has ${w.provinceStability.length} entries for ${n} provinces`;
  for (let i = 0; i < n; i++) {
    const id = i + 1, pop = e.pop[i]!, st = w.provinceStability[i]!;
    for (const [k, v] of [["pop", pop], ["dev", e.dev[i]!], ["stock", e.stock[i]!], ["harvest", e.harvest[i]!], ["foodRatio", e.foodRatio[i]!], ["output", e.output[i]!], ["surplus", e.surplus[i]!], ["stabTarget", e.stabTarget[i]!], ["stability", st]] as const)
      if (!Number.isFinite(v)) return `province ${id}: ${k} is not finite (${v})`;
    if (st < 0 || st > 100) return `province ${id}: stability ${st} outside 0..100`;
    if (e.dev[i]! < 0 || e.dev[i]! > 100) return `province ${id}: dev ${e.dev[i]} outside 0..100`;
    if (e.stabTarget[i]! < 0 || e.stabTarget[i]! > 100) return `province ${id}: stabTarget ${e.stabTarget[i]} outside 0..100`;
    if (pop < 0) return `province ${id}: negative population ${pop}`;
    if (e.stock[i]! < 0) return `province ${id}: negative food stock ${e.stock[i]}`;
    if (e.harvest[i]! < ECON.HARVEST_MIN - L.F32_EPS || e.harvest[i]! > ECON.HARVEST_MAX + L.F32_EPS) return `province ${id}: harvest ${e.harvest[i]} outside ${ECON.HARVEST_MIN}..${ECON.HARVEST_MAX}`;
    if (e.foodRatio[i]! < 0 || e.foodRatio[i]! > L.RATIO_MAX + L.F32_EPS) return `province ${id}: foodRatio ${e.foodRatio[i]} outside 0..${L.RATIO_MAX}`;
    if (e.output[i]! < 0) return `province ${id}: negative output ${e.output[i]}`;
    if (e.surplus[i]! < -pop * (1 + 1e-6) - 1) return `province ${id}: surplus ${e.surplus[i]} is below minus the population`;
    if (e.ready === 0) { if (pop !== 0 || e.stock[i]! !== 0) return `province ${id}: population or stock present in an uninitialised economy`; continue; }
    if (pop > 0 && pop < ECON.POP_FLOOR - 1e-9) return `province ${id}: population ${pop} below the floor ${ECON.POP_FLOOR}`;
    if (e.stock[i]! > ECON.STOCK_CAP * pop * L.STOCK_SLACK + 1e-3) return `province ${id}: food stock ${e.stock[i]} exceeds the granary cap for population ${pop}`;
  }
  return null;
}

/** Consistency of a loaded economy with the map's economic data (the "province references"): populated provinces must have food capacity and a plausible size. */
export function econDataError(w: WorldState, d: EconData): string | null {
  if (w.provinceCount !== d.provinceCount) return `world has ${w.provinceCount} provinces but economic data covers ${d.provinceCount}`;
  for (let i = 0; i < w.provinceCount; i++) {
    const pop = w.econ.pop[i]!; if (pop <= 0) continue;
    const k0max = foodCapacity(d, i, 100);
    if (k0max <= 0) return `province ${i + 1} has population ${pop} but no food capacity in the economic data`;
    if (pop > ECON_LIMITS.POP_CEIL_FACTOR * ECON.HARVEST_MAX * k0max) return `province ${i + 1}: population ${pop} exceeds what its land can feed (${Math.round(ECON_LIMITS.POP_CEIL_FACTOR * ECON.HARVEST_MAX * k0max)})`;
  }
  return null;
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
export function stabilityTarget(ratio: number, crowd: number, outputPerCapita: number, mod = 0): number {
  const econ = clamp(outputPerCapita / ECON.OUT_REF - 1, -0.5, 0.5);
  return clamp(ECON.STAB_TARGET_BASE - ECON.STAB_FOOD * clamp(1 - ratio, 0, 1) - ECON.STAB_CROWD * crowd + ECON.STAB_ECON * econ + mod, 0, 100);   // `mod` = polity stability modifier (M3.2); 0 reproduces M2 exactly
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

export interface EconomySystem extends System {
  data: EconData; settle(state: WorldState): void;
  /** Advance `state` (a scratch world at tick 0) economy-only to `toTick` using MEAN harvests (1.0): consumes no random numbers, so it can never disturb a campaign's RNG stream. */
  project(state: WorldState, toTick: number): void;
}
export function createEconomySystem(d: EconData, graph?: TradeGraph): EconomySystem {
  const n = d.provinceCount;
  const regional = new Float64Array(d.clusterCount), transit = new Float64Array(n), delta = new Float64Array(n), k0s = new Float64Array(n);   // scratch, fixed size
  const settle = (state: WorldState) => { computeTransit(graph, state, transit); initEconomy(state, d, transit); };

  let projecting = false;   // true only inside project(): harvests stay at their mean and no RNG is used

  function annual(state: WorldState): void {
    const e = state.econ;
    const normal = () => (nextRandom(state) + nextRandom(state) + nextRandom(state) - 1.5) / 0.5;   // ~N(0,1), 3 draws
    if (!projecting) for (let c = 0; c < d.clusterCount; c++) regional[c] = normal();   // fixed draw order and count => deterministic RNG consumption
    for (let i = 0; i < n; i++) {
      e.harvest[i] = projecting ? 1 : clamp(1 + ECON.HARVEST_SD_REGION * regional[d.cluster[i]!]! + ECON.HARVEST_SD_LOCAL * normal(), ECON.HARVEST_MIN, ECON.HARVEST_MAX);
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
      const tgt = stabilityTarget(e.foodRatio[i]!, crowding(pop, k0), e.output[i]! / pop, state.polity.stabMod[i]!);   // the ONLY channel from polity into M2
      e.stabTarget[i] = tgt;
      const s = state.provinceStability[i]!;
      state.provinceStability[i] = clamp(s + clamp((tgt - s) * ECON.STAB_RATE, -ECON.STAB_MAX_STEP, ECON.STAB_MAX_STEP), 0, 100);
    }
  }

  return {
    name: "economy", data: d, settle,
    project(state, toTick) {
      if (state.tick !== 0 || !state.econ.ready) throw new Error("project() needs an initialised world at tick 0");
      const rng = state.rngState, ev: SimEvent[] = []; projecting = true;
      try { while (state.tick < toTick) { this.run(state, ev); state.tick++; ev.length = 0; } } finally { projecting = false; }
      if (state.rngState !== rng) throw new Error("economy projection consumed random numbers");   // invariant: must never happen
    },
    run(state, events) {
      if (!state.econ.ready || state.tick === 0 || !isMonthStart(state.tick)) return;
      if (state.econ.pop.length !== n) throw new Error("economy data does not match world size");
      if (state.tick % 365 === 0) annual(state);
      monthly(state, events);
    },
  };
}
