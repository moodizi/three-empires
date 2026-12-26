import { dateFromTick } from "../core/calendar";
import type { SimEvent, System, WorldState } from "./types";

/**
 * Trade network = static topology (TradeGraph) + dynamic condition arrays (WorldState.trade).
 * No route is permanent. Each trade tick every demand is re-routed over the CURRENT effective cost of every edge:
 *   cost = distance x difficulty x (1 + risk from insecurity) x infrastructure factor x season factor x congestion
 * Closed edges (war, embargo, blockade) are impassable. Busy edges gain infrastructure, idle ones decay.
 * Overland (Silk Road families), river and sea (Red Sea, Gulf, Arabian Sea, Indian Ocean) edges all use the same rules;
 * sea edges may carry monsoon windows (season masks), which is how maritime routes respond to the calendar.
 */
export interface TradeGraph {
  nodeCount: number;
  edgeCount: number;
  nodeProvince: Uint16Array;     // administrative province of each node (0 = none); security comes from its stability
  edgeA: Uint16Array;
  edgeB: Uint16Array;
  baseCost: Float32Array;        // distance x difficulty
  baseCap: Float32Array;
  seasonAB: Uint16Array;         // 12-bit month masks (bit 0 = January); 0xFFF = open all year
  seasonBA: Uint16Array;
  adjOffset: Int32Array;         // CSR adjacency over edge ids
  adjEdge: Int32Array;
}
export interface TradeDemand { from: number; to: number; volume: number }

export interface GraphInput {
  nodeProvince: number[];
  edges: { a: number; b: number; cost: number; capacity: number; season_ab?: number; season_ba?: number }[];
}
export function buildTradeGraph(g: GraphInput): TradeGraph {
  const n = g.nodeProvince.length, m = g.edges.length;
  const deg = new Int32Array(n + 1);
  for (const e of g.edges) { deg[e.a + 1] = deg[e.a + 1]! + 1; deg[e.b + 1] = deg[e.b + 1]! + 1; }
  for (let i = 0; i < n; i++) deg[i + 1] = deg[i + 1]! + deg[i]!;
  const pos = deg.slice(0, n), adjEdge = new Int32Array(2 * m);
  g.edges.forEach((e, i) => {
    adjEdge[pos[e.a]!] = i; pos[e.a] = pos[e.a]! + 1;
    adjEdge[pos[e.b]!] = i; pos[e.b] = pos[e.b]! + 1;
  });
  return {
    nodeCount: n, edgeCount: m,
    nodeProvince: Uint16Array.from(g.nodeProvince),
    edgeA: Uint16Array.from(g.edges, (e) => e.a), edgeB: Uint16Array.from(g.edges, (e) => e.b),
    baseCost: Float32Array.from(g.edges, (e) => e.cost), baseCap: Float32Array.from(g.edges, (e) => e.capacity),
    seasonAB: Uint16Array.from(g.edges, (e) => e.season_ab ?? 0xfff), seasonBA: Uint16Array.from(g.edges, (e) => e.season_ba ?? 0xfff),
    adjOffset: deg, adjEdge,
  };
}

export const TRADE_INTERVAL = 7;        // ticks (days) between trade updates
const CHUNKS = 8;                        // each demand is assigned in this many increments so flow splits across alternatives
const RISK = 3.0, SEASON_PENALTY = 4.0;

function edgeCost(g: TradeGraph, st: WorldState, e: number, forward: boolean, month: number, extraFlow: Float32Array): number {
  const t = st.trade;
  if (t.closed[e]) return Infinity;
  const mask = forward ? g.seasonAB[e]! : g.seasonBA[e]!;
  const season = (mask >> (month - 1)) & 1 ? 1 : SEASON_PENALTY;
  const risk = 1 + RISK * (100 - t.security[e]!) / 100;
  const infra = 1.5 - t.infra[e]! / 100;                       // 1.5x (none) .. 0.5x (excellent)
  const cap = g.baseCap[e]! * (0.5 + t.infra[e]! / 100);
  const load = extraFlow[e]! / cap;
  return g.baseCost[e]! * risk * infra * season * (1 + load * load);
}

function heapPush(h: { k: number[]; v: number[] }, key: number, val: number) {
  let i = h.k.length; h.k.push(key); h.v.push(val);
  while (i > 0) { const p = (i - 1) >> 1; if (h.k[p]! <= key) break; h.k[i] = h.k[p]!; h.v[i] = h.v[p]!; i = p; }
  h.k[i] = key; h.v[i] = val;
}
function heapPop(h: { k: number[]; v: number[] }): [number, number] {
  const k0 = h.k[0]!, v0 = h.v[0]!, key = h.k.pop()!, val = h.v.pop()!;
  const n = h.k.length;
  if (n > 0) {
    let i = 0;
    for (;;) {
      let c = 2 * i + 1; if (c >= n) break;
      if (c + 1 < n && h.k[c + 1]! < h.k[c]!) c++;
      if (h.k[c]! >= key) break;
      h.k[i] = h.k[c]!; h.v[i] = h.v[c]!; i = c;
    }
    h.k[i] = key; h.v[i] = val;
  }
  return [k0, v0];
}

/** Cheapest path under current conditions. Returns edge ids in order, or null if unreachable. */
export function findRoute(g: TradeGraph, st: WorldState, from: number, to: number, month: number, load: Float32Array): number[] | null {
  const dist = new Float64Array(g.nodeCount).fill(Infinity), prevEdge = new Int32Array(g.nodeCount).fill(-1);
  const heap = { k: [] as number[], v: [] as number[] };
  dist[from] = 0; heapPush(heap, 0, from);
  while (heap.k.length) {
    const [d, u] = heapPop(heap);
    if (d > dist[u]!) continue;
    if (u === to) break;
    for (let j = g.adjOffset[u]!; j < g.adjOffset[u + 1]!; j++) {
      const e = g.adjEdge[j]!, forward = g.edgeA[e] === u, w = forward ? g.edgeB[e]! : g.edgeA[e]!;
      const nd = d + edgeCost(g, st, e, forward, month, load);
      if (nd < dist[w]!) { dist[w] = nd; prevEdge[w] = e; heapPush(heap, nd, w); }
    }
  }
  if (!Number.isFinite(dist[to]!)) return null;
  const path: number[] = [];
  for (let n = to; n !== from; ) { const e = prevEdge[n]!; path.push(e); n = g.edgeA[e] === n ? g.edgeB[e]! : g.edgeA[e]!; }
  return path.reverse();
}

export function routeSignature(path: number[] | null): number {
  if (!path) return 1;
  let h = 0x811c9dc5;
  for (const e of path) { h ^= e + 1; h = Math.imul(h, 0x01000193) >>> 0; }
  return h || 2;
}

/** The trade system runs weekly. `update` recomputes immediately (used after orders such as closing a route, and when a world is first shown),
 *  without applying the slow infrastructure growth/decay, which belongs only to the weekly tick. */
export type TradeSystem = System & { update(state: WorldState, events: SimEvent[], settleInfra?: boolean): void };
export function createTradeSystem(g: TradeGraph, demands: TradeDemand[]): TradeSystem {
  const update = (state: WorldState, events: SimEvent[], settleInfra = true) => {
      const t = state.trade;
      if (t.edgeCount !== g.edgeCount) throw new Error("trade state does not match graph");
      if (t.routeSig.length !== demands.length) t.routeSig = new Uint32Array(demands.length);
      const month = dateFromTick(state.tick).month;
      // 1. security from the stability of the provinces each route runs between
      for (let e = 0; e < g.edgeCount; e++) {
        const pa = g.nodeProvince[g.edgeA[e]!]!, pb = g.nodeProvince[g.edgeB[e]!]!;
        const sa = pa ? state.provinceStability[pa - 1] ?? 100 : 100, sb = pb ? state.provinceStability[pb - 1] ?? 100 : 100;
        t.security[e] = Math.min(sa, sb);
      }
      // 2. re-route every demand over the current network (incremental assignment => flow splits when routes saturate or degrade)
      const load = new Float32Array(g.edgeCount);
      demands.forEach((d, i) => {
        for (let c = 0; c < CHUNKS; c++) {
          const path = findRoute(g, state, d.from, d.to, month, load);
          if (c === 0) {
            const sig = routeSignature(path);
            if (t.routeSig[i] !== 0 && t.routeSig[i] !== sig)
              events.push({ type: "TRADE_ROUTE_SHIFT", tick: state.tick, demand: i, from: d.from, to: d.to, oldSig: t.routeSig[i]!, newSig: sig });
            t.routeSig[i] = sig;
          }
          if (path) for (const e of path) load[e] = load[e]! + d.volume / CHUNKS;
        }
      });
      t.flow.set(load);
      // 3. infrastructure follows use (profit proxy): busy routes improve, idle ones decay slowly
      const slow = (state.tick / TRADE_INTERVAL) % 4 === 0;
      if (settleInfra) for (let e = 0; e < g.edgeCount; e++) {
        const util = load[e]! / (g.baseCap[e]! * (0.5 + t.infra[e]! / 100));
        if (util > 0.6) t.infra[e] = Math.min(100, t.infra[e]! + 1);
        else if (util < 0.1 && slow) t.infra[e] = Math.max(0, t.infra[e]! - 1);
      }
  };
  return { name: "trade", update, run(state, events) { if (state.tick % TRADE_INTERVAL === 0) update(state, events); } };
}
