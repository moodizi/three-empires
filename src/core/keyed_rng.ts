/**
 * Keyed (stateless, counter-based) random numbers for M3 and later systems.
 * A value depends ONLY on (seed, domain, a, b, k): there is no stream state, so adding, removing or reordering systems, migrating a save or
 * projecting a world can never change another system's randomness, and call order is irrelevant. The campaign stream in rng.ts (mulberry32,
 * used by the M2 harvest draws) is untouched and never consumed by this module.
 */
export const RNG_DOMAIN = { INIT: 1, FORM: 2, DEATH: 3, ELECT: 4, CONTEST: 5, HEIR: 6 } as const;
export type RngDomain = (typeof RNG_DOMAIN)[keyof typeof RNG_DOMAIN];

/** murmur3 32-bit finaliser: a bijective avalanche mix. */
function fmix32(h: number): number {
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16; return h >>> 0;
}
/** 32 well-mixed bits for the key. `a` is typically an entity key (slot | gen << 8), `b` a tick or year, `k` the draw index within one decision. */
export function keyedU32(seed: number, domain: number, a: number, b: number, k = 0): number {
  let h = fmix32((seed ^ Math.imul(domain, 0x9e3779b1)) >>> 0);
  h = fmix32((h ^ Math.imul(a | 0, 0x85ebca6b)) >>> 0);
  h = fmix32((h ^ Math.imul(b | 0, 0xc2b2ae35)) >>> 0);
  h = fmix32((h + Math.imul(k | 0, 0x27d4eb2f)) >>> 0);
  return h;
}
/** Uniform in [0, 1). */
export const keyed01 = (seed: number, domain: number, a: number, b: number, k = 0): number => keyedU32(seed, domain, a, b, k) / 4294967296;
/** ~N(0,1) from 3 uniform draws (k, k+1, k+2), the same construction as the M2 harvest noise. */
export function keyedNormal(seed: number, domain: number, a: number, b: number, k = 0): number {
  return (keyed01(seed, domain, a, b, k) + keyed01(seed, domain, a, b, k + 1) + keyed01(seed, domain, a, b, k + 2) - 1.5) / 0.5;
}
/** Integer in [0, maxExclusive). */
export const keyedInt = (seed: number, domain: number, a: number, b: number, maxExclusive: number, k = 0): number => Math.floor(keyed01(seed, domain, a, b, k) * maxExclusive);
