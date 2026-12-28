// Relief shading (pure typed-array code). Properties, not pictures.
import test from "node:test";
import assert from "node:assert/strict";
import { distanceTransform, boxBlur, valueNoise, heightProxy, hillshade, composeRelief, composeShelf, type ReliefMasks } from "../src/render/relief";

const W = 60, H = 40;
const disc = (cx: number, cy: number, r: number) => { const m = new Uint8Array(W * H); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) m[y * W + x] = 1; return m; };
test("distance transform: 0 outside, grows by ~1 per pixel inside, approximates Euclidean distance", () => {
  const m = disc(30, 20, 15), d = distanceTransform(m, W, H, 1);
  assert.equal(d[0], 0); assert.ok(d[20 * W + 30]! > 13 && d[20 * W + 30]! < 16.5, `centre ${d[20 * W + 30]}`);
  assert.ok(Math.abs(d[20 * W + 25]! - 10) < 1.6);
  const e = distanceTransform(m, W, H, 0); assert.equal(e[20 * W + 30], 0); assert.ok(e[0]! > 14 && e[0]! < 40);
});
test("value noise is deterministic, in [0,1], and smooth", () => {
  for (let i = 0; i < 500; i++) { const v = valueNoise(i * 1.37, i * 0.71, 12); assert.ok(v >= 0 && v <= 1); assert.equal(v, valueNoise(i * 1.37, i * 0.71, 12)); }
  assert.ok(Math.abs(valueNoise(10.0, 10.0, 20) - valueNoise(10.1, 10.0, 20)) < 0.05);
});
test("box blur preserves the mean and smooths an impulse", () => {
  const a = new Float32Array(W * H); a[20 * W + 30] = 100; const sum = (x: Float32Array) => x.reduce((s, v) => s + v, 0);
  boxBlur(a, W, H, 2, 2); assert.ok(Math.abs(sum(a) - 100) < 1e-3); assert.ok(a[20 * W + 30]! < 100 && a[20 * W + 30]! > 0);
});
function masks(): ReliefMasks { const land = new Uint8Array(W * H).fill(1); return { mountain: disc(30, 20, 14), plateau: new Uint8Array(W * H), desert: new Uint8Array(W * H), land }; }
test("height proxy: zero outside regions and at sea, highest in the interior, deterministic", () => {
  const m = masks(), h1 = heightProxy(m, W, H), h2 = heightProxy(m, W, H);
  assert.deepEqual(h1, h2); assert.equal(h1[0], 0);
  assert.ok(h1[20 * W + 30]! > h1[20 * W + 19]!, "core higher than flank"); assert.ok(h1[20 * W + 30]! > 0.4);
  const sea = { ...m, land: new Uint8Array(W * H) }; assert.ok(heightProxy(sea, W, H).every((v) => v === 0), "no relief on sea");
  assert.ok(h1.every((v) => Number.isFinite(v) && v >= 0 && v < 1.6));
});
test("hillshade: faces towards the north-west light are brighter than south-east faces; flat ground is neutral", () => {
  const h = heightProxy(masks(), W, H), s = hillshade(h, W, H);
  assert.equal(s[2 * W + 2], 0, "flat ground");
  const nw = s[13 * W + 24]!, se = s[27 * W + 36]!;   // north-west flank vs south-east flank of the same dome
  assert.ok(nw > 0 && se < 0, `nw ${nw} se ${se}`); assert.ok(s.every((v) => v >= -1 && v <= 1));
});
test("composed layers: sea untouched, alpha within range, shelf only in water", () => {
  const m = masks(); m.land[0] = 0; const h = heightProxy(m, W, H), s = hillshade(h, W, H), des = new Float32Array(W * H);
  const rel = composeRelief(m, h, s, des, W, H); assert.equal(rel[3], 0, "sea pixel has no relief");
  assert.ok(rel[(20 * W + 24) * 4 + 3]! > 0, "relief on mountain land");
  const land = new Uint8Array(W * H); for (let y = 0; y < H; y++) for (let x = 0; x < 30; x++) land[y * W + x] = 1;
  const shelf = composeShelf(land, W, H, 10); assert.equal(shelf[(5 * W + 5) * 4 + 3], 0, "no shelf on land"); assert.ok(shelf[(5 * W + 31) * 4 + 3]! > shelf[(5 * W + 38) * 4 + 3]!, "stronger near the coast"); assert.equal(shelf[(5 * W + 50) * 4 + 3], 0, "none beyond reach");
});
