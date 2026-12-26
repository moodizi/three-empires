/** Trade-route appearance, kept separate from drawing so it can be reused and tested.
 *  Two ideas:
 *   - corridor TIER: how important a route is as infrastructure. Derived from the route's modelled capacity relative to the whole network
 *     (top quarter = major corridor, bottom quarter = minor route). It is a property of the candidate network, not of any economy.
 *   - VOLUME: how much trade the route currently carries. Today this is the simulation's flow from placeholder test demands.
 *     When a real economy exists, pass its realised trade volume as TradeView.volume and nothing else here changes. */
export type Tier = 0 | 1 | 2;   // 0 minor, 1 standard, 2 major
export type Kind = "land" | "sea" | "river";

export function capacityTiers(capacity: ArrayLike<number>): Tier[] {
  const sorted = Array.from(capacity).sort((a, b) => a - b); const n = sorted.length;
  if (!n) return [];
  const lo = sorted[Math.floor((n - 1) * 0.25)]!, hi = sorted[Math.floor((n - 1) * 0.75)]!;
  return Array.from(capacity, (c) => (c >= hi && hi > lo ? 2 : c <= lo && hi > lo ? 0 : 1));
}

/** Screen-pixel width of an idle (open, no flow) route. */
export function idleWidth(tier: Tier): number { return tier === 2 ? 2.4 : tier === 1 ? 1.5 : 1.0; }
/** Screen-pixel width of a route carrying `volume`, relative to the busiest route (`maxVolume`). Square-root scaling keeps small flows visible. */
export function activeWidth(tier: Tier, volume: number, maxVolume: number): number {
  const rel = maxVolume > 0 ? Math.min(1, volume / maxVolume) : 0;
  return (tier === 2 ? 2.8 : tier === 1 ? 2.1 : 1.6) + 4.6 * Math.sqrt(rel);
}
