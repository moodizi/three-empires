import { buildEconData, createEconomySystem, createWorld, type EconData, type EconomySystem, type TradeGraph, type WorldState } from "../src/sim";

/** SYNTHETIC world for economy tests (not historical): province i has capacity that varies deterministically; ring adjacency. */
export function synthData(n: number, opts: { farm?: (i: number) => number; materials?: number; ring?: boolean; pop0Fill?: number; cluster?: (i: number) => number } = {}): EconData {
  const farm = opts.farm ?? ((i) => 1_000_000 + 37_000 * (i % 11)), fill = opts.pop0Fill ?? 0.8;
  const provinces = Array.from({ length: n }, (_, i) => ({ id: i + 1, pop0: Math.round(fill * farm(i) * 0.95), dev0: 40, capFarm: farm(i), capPastoral: 0, capMarine: 0, capMaterials: opts.materials ?? 100_000, cluster: opts.cluster ? opts.cluster(i) : i % 3 }));
  const neighbors = Array.from({ length: n }, (_, i) => ({ id: i + 1, neighbors: opts.ring === false ? [] : [...new Set([((i + 1) % n) + 1, ((i + n - 1) % n) + 1])].filter((x) => x !== i + 1) }));
  return buildEconData({ provinceCount: n, provinces, neighbors });
}
export function synthWorld(n: number, seed = 1, opts: Parameters<typeof synthData>[1] = {}, graph?: TradeGraph): { w: WorldState; sys: EconomySystem; d: EconData } {
  const d = synthData(n, opts), sys = createEconomySystem(d, graph), w = createWorld(seed, n, undefined, graph?.edgeCount ?? 0);
  sys.settle(w); return { w, sys, d };
}
