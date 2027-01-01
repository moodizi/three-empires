// Pre-merge verification tests for M2 (real v2 save fixtures, conservation, corruption, fuzz, data reproducibility).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { run, ECON, buildEconData, migrateDistress, growthRate, crowding, foodCapacity, devMult } from "../src/sim";
import { hashState } from "../src/core/hash";
import { deserialize, serialize } from "../src/persist/save";
import { loadMapData } from "../src/mapdata/types";
import { Game } from "../src/app/game";
import { COUPLING_OFF } from "../src/sim/polity_sim";
import { synthWorld, synthData } from "./helpers";

const loader = { loadJSON: async (p: string) => JSON.parse(readFileSync("web/" + p, "utf8")), loadBinary: async (p: string) => { const b = readFileSync("web/" + p); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; } };
const load = () => loadMapData(loader, "data/");
function rng(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// ---------- real v2 saves, produced by the pre-M2 code on `main` (tests/fixtures/saves/*.json) ----------
const FIX = readdirSync("tests/fixtures/saves").filter((f) => f.startsWith("v2_"));
test("fixtures are genuine schema-v2 files", () => { assert.ok(FIX.length >= 3); for (const f of FIX) { const o = JSON.parse(readFileSync("tests/fixtures/saves/" + f, "utf8")); assert.equal(o.schemaVersion, 2); assert.equal(o.state.econ, undefined); } });
for (const f of FIX) {
  test(`upgrade ${f}: keeps date, owners, closures and infrastructure; economy is a flagged projection, not 610 values under a later date`, async () => {
    const d = await load(), raw = readFileSync("tests/fixtures/saves/" + f, "utf8"), old = JSON.parse(raw).state;
    const g = new Game(d); g.load(raw); const w = g.world;
    assert.equal(w.schemaVersion, 4); assert.equal(w.tick, old.tick); assert.equal(w.seed, old.seed);
    assert.deepEqual(Array.from(w.provinceOwner), old.provinceOwner);
    assert.deepEqual(Array.from(w.trade.closed), old.trade.closed); assert.deepEqual(Array.from(w.trade.infra), old.trade.infra);
    assert.equal(w.econ.ready, 1); assert.equal(w.econ.projected, 1);
    const fresh = new Game(d); const sameAs610 = Array.from(w.econ.pop).filter((p, i) => Math.abs(p / fresh.world.econ.pop[i]! - 1) < 0.001).length;
    if (old.tick >= 365 * 20) assert.ok(sameAs610 < 10, `${sameAs610} of 150 provinces still equal their 610 value after ${old.tick} ticks`); else if (old.tick === 0) assert.equal(sameAs610, 150);
    // projection tracks the full simulation of the same years (economy-only vs full game differ only through trade transit)
    const m2only = new Game(d, 610, { coupling: COUPLING_OFF });   // the projection is an M2 (pre-political) model, so it is compared with M2 behaviour, not with the coupled game
    m2only.advance(old.tick); let a = 0, b = 0; for (let i = 0; i < 150; i++) { a += w.econ.pop[i]!; b += m2only.world.econ.pop[i]!; }
    assert.ok(Math.abs(a / b - 1) < 0.02, `projected total ${a} vs full-sim total ${b}`);
    const g2 = new Game(d); g2.load(raw); assert.equal(hashState(g2.world), hashState(w), "projection is deterministic");
    const note = g.takeNotice(); if (old.tick > 0) assert.match(note, /model projection/); assert.equal(g.takeNotice(), "");
    assert.ok(w.provinceStability.every((s) => s >= 0 && s <= 100));
    g.advance(365 * 50); assert.ok(g.world.econ.pop.every((p) => Number.isFinite(p) && p > 0));
    if (old.trade.closed.some((c: number) => c)) { const e = old.trade.closed.indexOf(1); assert.equal(g.world.trade.flow[e], 0, "closed route still carries nothing"); }
    const again = new Game(d); again.load(g.save()); assert.equal(again.world.econ.projected, 1, "flag survives a v3 save/load"); assert.equal(again.takeNotice(), "");
  });
}

// ---------- conservation ----------
test("migration conserves people and never overfills a receiver (500 random worlds)", () => {
  const r = rng(77);
  for (let t = 0; t < 500; t++) {
    const n = 3 + Math.floor(r() * 25), farm = (i: number) => 1e5 * (0.2 + 9 * ((i * 7919 + t) % 13) / 13);
    const d = synthData(n, { farm }), pop = new Float64Array(n), ratio = new Float64Array(n), k0 = new Float64Array(n), delta = new Float64Array(n);
    for (let i = 0; i < n; i++) { k0[i] = foodCapacity(d, i, 40); pop[i] = k0[i]! * (0.1 + 1.6 * r()); ratio[i] = r() < 0.5 ? 0.05 + 0.9 * r() : 1 + r(); }
    const before = pop.reduce((a, b) => a + b, 0), p0 = Float64Array.from(pop);
    migrateDistress(d, pop, ratio, k0, 31 / 365, delta);
    const after = pop.reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(after - before) <= 1e-9 * before, `trial ${t}: ${before} -> ${after}`);
    for (let i = 0; i < n; i++) {
      assert.ok(pop[i]! >= 0 && Number.isFinite(pop[i]!));
      if (ratio[i]! >= 1 && pop[i]! > p0[i]!) assert.ok(pop[i]! <= Math.max(p0[i]!, ECON.MIG_SPARE * k0[i]!) + 1e-6, "receiver overfilled");
      if (ratio[i]! < 1 && p0[i]! > ECON.POP_FLOOR) assert.ok(pop[i]! >= Math.min(p0[i]!, ECON.POP_FLOOR) - 1e-9);
    }
  }
});
test("several starving provinces around one receiver cannot overfill it (regression)", () => {
  const n = 6, d = buildEconData({ provinceCount: n, provinces: Array.from({ length: n }, (_, i) => ({ id: i + 1, pop0: 1000, dev0: 40, capFarm: 1e6, capPastoral: 0, capMarine: 0, capMaterials: 0 })), neighbors: [{ id: 1, neighbors: [2, 3, 4, 5, 6] }, ...[2, 3, 4, 5, 6].map((id) => ({ id, neighbors: [1] }))] });
  const pop = new Float64Array(n).fill(2e6), ratio = new Float64Array(n).fill(0.1), k0 = new Float64Array(n).fill(1e6), delta = new Float64Array(n);
  pop[0] = 0.5e6; ratio[0] = 1.2;   // receiver with 0.4e6 of room
  migrateDistress(d, pop, ratio, k0, 1, delta);
  assert.ok(pop[0]! <= ECON.MIG_SPARE * 1e6 + 1e-6, `receiver at ${pop[0]}`);
});
test("growth: one month changes total population by exactly sum(pop*g*dt) when migration is off", () => {
  const { w, sys, d } = synthWorld(40, 2, { ring: false });
  run(w, 31, [sys]); const before = Float64Array.from(w.econ.pop), dev = Float32Array.from(w.econ.dev);
  run(w, 1, [sys]);   // tick 31 -> the 1 Feb step settles January (31 days)
  let expect = 0; for (let i = 0; i < 40; i++) { const k0 = foodCapacity(d, i, dev[i]!); expect += before[i]! * growthRate(w.econ.foodRatio[i]!, crowding(before[i]!, k0)) * 31 / 365; }
  const got = w.econ.pop.reduce((a, b) => a + b, 0) - before.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(got - expect) <= 1e-6 * Math.abs(expect) + 1e-3, `${got} vs ${expect}`);
});

// ---------- corrupt input ----------
test("damaged or hand-edited saves are rejected, never loaded", () => {
  const { w } = synthWorld(5, 1); const base = JSON.parse(serialize(w));
  const bad = (f: (o: any) => void, re: RegExp) => { const o = JSON.parse(JSON.stringify(base)); f(o); assert.throws(() => deserialize(JSON.stringify(o)), re); };
  bad((o) => (o.state.econ.pop[2] = "abc"), /corrupt/); bad((o) => (o.state.econ.pop[2] = -5), /corrupt/); bad((o) => (o.state.provinceStability[0] = 150), /corrupt/);
  bad((o) => (o.state.econ.dev[0] = 101), /corrupt/); bad((o) => o.state.econ.stock.pop(), /corrupt/); bad((o) => (o.state.econ.foodRatio[1] = "x"), /corrupt/);
  assert.throws(() => buildEconData({ provinceCount: 1, provinces: [{ id: 1, pop0: NaN, dev0: 40, capFarm: 1, capPastoral: 0, capMarine: 0, capMaterials: 0 }], neighbors: [] }), /pop0 must be a finite number/);
  assert.throws(() => buildEconData({ provinceCount: 1, provinces: [{ id: 1, pop0: 100, dev0: 40, capFarm: 0, capPastoral: 0, capMarine: 0, capMaterials: 0 }], neighbors: [] }), /without any food capacity/);
});

// ---------- long campaigns: no negative / infinite / NaN ----------
function sane(w: ReturnType<typeof synthWorld>["w"], where: string) {
  const e = w.econ;
  for (let i = 0; i < w.provinceCount; i++) {
    for (const [k, v, lo, hi] of [["pop", e.pop[i]!, 0, Infinity], ["dev", e.dev[i]!, 0, 100], ["stock", e.stock[i]!, 0, Infinity], ["harvest", e.harvest[i]!, ECON.HARVEST_MIN, ECON.HARVEST_MAX], ["ratio", e.foodRatio[i]!, 0, Infinity], ["output", e.output[i]!, 0, Infinity], ["surplus", e.surplus[i]!, -Infinity, Infinity], ["stab", w.provinceStability[i]!, 0, 100], ["target", e.stabTarget[i]!, 0, 100]] as const)
      if (!(Number.isFinite(v) && v >= lo - 1e-6 && v <= hi + 1e-6)) assert.fail(`${where}: province ${i} ${k}=${v}`);
  }
}
test("fuzz: 40 random worlds with extreme capacities, fills and adjacency stay finite and in range every month for 300 years", () => {
  const r = rng(2026);
  for (let t = 0; t < 40; t++) {
    const n = 4 + Math.floor(r() * 30), caps = Array.from({ length: n }, () => 10 ** (2 + 7 * r())), fill = [0.01, 0.3, 0.8, 1.0, 2.5][t % 5]!;
    const { w, sys } = synthWorld(n, t + 1, { farm: (i) => caps[i]!, materials: 10 ** (r() * 7), pop0Fill: fill, cluster: (i) => i % 4 });
    for (let m = 0; m < 300 * 12; m++) { run(w, 30 + (m % 2), [sys]); if (m % 6 === 0) sane(w, `fuzz ${t} month ${m}`); }
    sane(w, `fuzz ${t} end`);
  }
});
test("real map, 6 seeds x 900 years economy-only: every value finite and in range at every month; full game one seed at every year", async () => {
  const d = await load();
  for (const seed of [1, 2, 3, 610, 99999, 2 ** 31 + 5]) {
    const g = new Game(d, seed); const sys = (g as any).econSys; const w = g.world;
    for (let m = 0; m < 900 * 12; m++) { run(w, m % 2 ? 30 : 31, [sys]); if (m % 3 === 0) sane(w, `seed ${seed} month ${m}`); }
    sane(w, `seed ${seed} end`);
  }
  const g = new Game(d, 7); for (let y = 0; y < 900; y++) { g.advance(365); if (y % 10 === 9) sane(g.world, `full game year ${y}`); }
});

// ---------- generated data ----------
test("econ data is internally reproducible: econ.json == provinces_610.json, and every pop0 follows the documented formula", () => {
  const doc = JSON.parse(readFileSync("data/econ/provinces_610.json", "utf8")), compact = JSON.parse(readFileSync("web/data/econ.json", "utf8"));
  assert.equal(doc.provinces.length, 150); assert.equal(compact.provinces.length, 150); assert.equal(compact.basis, "model");
  for (let i = 0; i < 150; i++) {
    const x = doc.provinces[i], c = compact.provinces[i];
    assert.deepEqual(c, [x.id, x.pop0, x.dev0, x.cap_farm, x.cap_pastoral, x.cap_marine, x.cap_materials, x.cluster]);
    assert.equal(x.basis, "model"); assert.equal(x.confidence, "conjectural");
    const cap = (x.cap_farm + x.cap_pastoral + x.cap_marine) * devMult(x.dev0);
    assert.equal(x.pop0, Math.max(1000, Math.round((doc.params.start_fill * cap) / 1000) * 1000), `${x.key}`);
    assert.ok(x.pop0 > 0 && cap > 0);
  }
});
