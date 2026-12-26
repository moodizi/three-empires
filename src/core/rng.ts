/** Seeded PRNG (mulberry32). State is a single uint32 so it lives inside WorldState and saves/loads exactly. */
export function nextRandom(state: { rngState: number }): number {
  let t = (state.rngState = (state.rngState + 0x6d2b79f5) >>> 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
export function randInt(state: { rngState: number }, maxExclusive: number): number {
  return Math.floor(nextRandom(state) * maxExclusive);
}
