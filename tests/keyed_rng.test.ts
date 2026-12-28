// M3.0b: keyed RNG properties. Pure module; must not touch the M2 stream.
import test from "node:test";
import assert from "node:assert/strict";
import { keyedU32, keyed01, keyedNormal, keyedInt, RNG_DOMAIN } from "../src/core/keyed_rng";

test("deterministic: same key, same value; every argument matters", () => {
  assert.equal(keyedU32(610, 1, 7, 100, 0), keyedU32(610, 1, 7, 100, 0));
  const base = keyedU32(610, 1, 7, 100, 0);
  for (const v of [keyedU32(611, 1, 7, 100, 0), keyedU32(610, 2, 7, 100, 0), keyedU32(610, 1, 8, 100, 0), keyedU32(610, 1, 7, 101, 0), keyedU32(610, 1, 7, 100, 1)]) assert.notEqual(v, base);
});
test("values are in range and uniform (chi-square, 10 bins, 1e6 draws, fixed seed)", () => {
  const N = 1_000_000, bins = new Array(10).fill(0);
  for (let i = 0; i < N; i++) { const u = keyed01(2026, RNG_DOMAIN.INIT, i & 255, i >> 8, 0); assert.ok(u >= 0 && u < 1); bins[Math.floor(u * 10)]++; }
  const exp = N / 10, chi = bins.reduce((s, o) => s + (o - exp) ** 2 / exp, 0);
  assert.ok(chi < 27.88, `chi-square ${chi.toFixed(2)} (9 dof, p=0.001 limit 27.88)`);   // fixed seed => fixed outcome, not flaky
});
test("adjacent keys are not correlated (lag-1 correlation of consecutive ticks)", () => {
  const n = 200_000; let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
  for (let t = 0; t < n; t++) { const x = keyed01(5, 3, 12, t), y = keyed01(5, 3, 12, t + 1); sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; }
  const cov = sxy / n - (sx / n) * (sy / n), r = cov / Math.sqrt((sxx / n - (sx / n) ** 2) * (syy / n - (sy / n) ** 2));
  assert.ok(Math.abs(r) < 0.01, `lag-1 correlation ${r.toFixed(4)}`);
});
test("order independence: any call order gives the same values", () => {
  const keys: [number, number, number, number][] = []; for (let a = 0; a < 20; a++) for (let b = 0; b < 20; b++) keys.push([a, b, a * 31 + b, 3]);
  const forward = keys.map(([a, b]) => keyed01(9, 4, a, b)), shuffled = keys.map((k, i) => [k, i] as const).sort((x, y) => ((x[1] * 7919) % 401) - ((y[1] * 7919) % 401));
  const back = new Array(keys.length); for (const [k, i] of shuffled) back[i] = keyed01(9, 4, k[0], k[1]);
  assert.deepEqual(back, forward);
});
test("normal has mean ~0 and sd ~1", () => {
  const n = 200_000; let s = 0, ss = 0; for (let i = 0; i < n; i++) { const z = keyedNormal(1, 5, i, 0); s += z; ss += z * z; }
  const mean = s / n, sd = Math.sqrt(ss / n - mean * mean); assert.ok(Math.abs(mean) < 0.02 && Math.abs(sd - 1) < 0.02, `mean ${mean.toFixed(3)} sd ${sd.toFixed(3)}`);
});
test("keyedInt stays within bounds and covers the range", () => {
  const seen = new Set<number>(); for (let i = 0; i < 5000; i++) { const v = keyedInt(3, 6, i, 0, 7); assert.ok(Number.isInteger(v) && v >= 0 && v < 7); seen.add(v); } assert.equal(seen.size, 7);
});
test("negative/large keys are handled (no NaN, stays unsigned 32-bit)", () => {
  for (const [a, b] of [[-1, -1], [2 ** 31, 2 ** 32 + 5], [0, 0], [65535 | (255 << 8), 328500]]) { const v = keyedU32(0xffffffff, 6, a!, b!, 3); assert.ok(Number.isInteger(v) && v >= 0 && v <= 0xffffffff); }
});
