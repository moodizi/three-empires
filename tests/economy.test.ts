import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { run, step, buildTradeGraph, createTradeSystem, ECON, devMult, stabMult, foodCapacity, labourFactor, crowding, growthRate, stabilityTarget } from "../src/sim";
import { hashState } from "../src/core/hash";
import { serialize, deserialize } from "../src/persist/save";
import { loadMapData } from "../src/mapdata/types";
import { Game } from "../src/app/game";
import { synthWorld } from "./helpers";

const M = 32;   // ticks to run so that exactly one monthly step (1 Feb, tick 31, settling January = 31 days) has executed

// ---------------- food balance ----------------
test("food balance: one month matches the formulas exactly (no granary, harvest 1)", () => {
  const { w, sys, d } = synthWorld(3, 1, { ring: false });
  const i = 0; w.econ.stock[i] = 0; const pop = w.econ.pop[i]!, s0 = w.provinceStability[i]!;
  const k0 = foodCapacity(d, i, w.econ.dev[i]!), prod = k0 * labourFactor(pop, k0) * stabMult(s0) * 1;
  run(w, M, [sys]);
  assert.ok(Math.abs(w.econ.foodRatio[i]! - prod / pop) < 1e-4, `ratio ${w.econ.foodRatio[i]} vs ${prod / pop}`);
  assert.ok(Math.abs(w.econ.surplus[i]! - (prod - pop)) < 1);
});
test("food shortage: granary is drawn first, then ratio falls below 1 and population declines", () => {
  const { w, sys } = synthWorld(2, 1, { ring: false, pop0Fill: 1.0 });
  w.econ.harvest.fill(0.45); const pop0 = w.econ.pop[0]!, stock0 = w.econ.stock[0]!;
  run(w, M, [sys]);
  assert.ok(w.econ.stock[0]! < stock0, "granary drawn down");
  assert.ok(Math.abs(w.econ.foodRatio[0]! - 1) < 1e-6, "granary still covers need after month 1");
  run(w, 200, [sys]);
  assert.ok(w.econ.foodRatio[0]! < 0.6, `ratio below need once the granary is empty: ${w.econ.foodRatio[0]}`);
  assert.ok(w.econ.pop[0]! < pop0, "population declines under shortage");
  assert.equal(w.econ.stock[0]!, 0, "granary empty");
});
test("famine event fires once when food ratio crosses below the threshold", () => {
  const { w, sys } = synthWorld(2, 1, { ring: false }); w.econ.harvest.fill(0.2); w.econ.stock.fill(0);
  const ev = run(w, 120, [sys]).filter((e) => e.type === "FAMINE");
  assert.equal(ev.filter((e) => e.type === "FAMINE" && e.province === 0).length, 1);
});

// ---------------- population growth ----------------
test("growth: well-fed province grows, slows near capacity and never exceeds it materially; starved province shrinks", () => {
  const { w, sys, d } = synthWorld(2, 1, { ring: false, pop0Fill: 0.3 });
  w.econ.harvest.fill(1); const p0 = w.econ.pop[0]!; run(w, 365 - 1, [sys]);   // stay inside the first year (harvest is redrawn on 1 Jan)
  const yearly = w.econ.pop[0]! / p0 - 1;
  assert.ok(yearly > 0.003 && yearly <= ECON.GROWTH_MAX * 1.01, `year-1 growth ${yearly}`);
  run(w, 365 * 600, [sys]);
  const cap = foodCapacity(d, 0, 100);   // development can only raise capacity up to dev 100
  assert.ok(w.econ.pop[0]! < cap * 1.02, "bounded by capacity");
  assert.ok(w.econ.pop[0]! > p0 * 1.5, "grew substantially");
  // pure functions
  assert.ok(growthRate(2, 0) === ECON.GROWTH_MAX && growthRate(1, 0) === 0 && growthRate(0, 0) === -ECON.FAMINE_MORT && growthRate(1.2, 1) < growthRate(1.2, 0));
  assert.ok(crowding(0.7, 1) === 0 && crowding(1, 1) === 1);
});
test("population is a pure function of data and seed: same seed identical hash, different seed differs (harvest RNG)", () => {
  const a = synthWorld(40, 5), b = synthWorld(40, 5), c = synthWorld(40, 6);
  run(a.w, 365 * 30, [a.sys]); run(b.w, 365 * 30, [b.sys]); run(c.w, 365 * 30, [c.sys]);
  assert.equal(hashState(a.w), hashState(b.w)); assert.notEqual(hashState(a.w), hashState(c.w));
});

// ---------------- migration ----------------
test("distress migration moves people to a neighbour with room and conserves the total", () => {
  const farm = (i: number) => (i === 0 ? 200_000 : 2_000_000);
  const mk = (ring: boolean) => { const x = synthWorld(2, 1, { farm, ring, pop0Fill: 0.8 }); x.w.econ.pop[0] = 1_000_000; x.w.econ.stock.fill(0); x.w.econ.pop[1] = 500_000; return x; };
  const a = mk(true), b = mk(false);
  run(a.w, M, [a.sys]); run(b.w, M, [b.sys]);
  assert.ok(a.w.econ.pop[0]! < b.w.econ.pop[0]!, "starving province loses people to migration");
  assert.ok(a.w.econ.pop[1]! > b.w.econ.pop[1]!, "neighbour gains them");
  assert.ok(Math.abs(a.w.econ.pop[0]! + a.w.econ.pop[1]! - b.w.econ.pop[0]! - b.w.econ.pop[1]!) < 1e-6, "migration conserves people");
});
test("no migration when no neighbour has spare capacity", () => {
  const mk = (ring: boolean) => { const x = synthWorld(2, 1, { farm: () => 500_000, ring }); x.w.econ.pop.fill(600_000); x.w.econ.stock.fill(0); return x; };
  const a = mk(true), b = mk(false); run(a.w, M, [a.sys]); run(b.w, M, [b.sys]);
  assert.deepEqual(Array.from(a.w.econ.pop), Array.from(b.w.econ.pop));
});

// ---------------- economic output ----------------
test("economic output = food + materials (+ transit commerce) and falls with a bad harvest", () => {
  const { w, sys, d } = synthWorld(3, 1, { ring: false, materials: 200_000 }); const i = 0;
  run(w, M, [sys]); const pop = w.econ.pop[i]!, k0 = foodCapacity(d, i, w.econ.dev[i]!), lab = labourFactor(pop, k0);
  const sm = stabMult(w.provinceStability[i]! + 0 );   // stability moved <= 3 points during the month; tolerance below covers it
  const expect = k0 * lab * sm + ECON.MAT_VALUE * 200_000 * devMult(w.econ.dev[i]!) * lab * sm;
  assert.ok(Math.abs(w.econ.output[i]! - expect) / expect < 0.01, `${w.econ.output[i]} vs ${expect}`);
  const good = w.econ.output[i]!; w.econ.harvest.fill(0.6); run(w, 31, [sys]); assert.ok(w.econ.output[i]! < good);
});
test("trade connects to the economy: flow through a province adds commerce output, and surplus/deficit is exposed for trade", () => {
  const g = buildTradeGraph({ nodeProvince: [1, 2], edges: [{ a: 0, b: 1, cost: 10, capacity: 50 }] });
  const withTrade = synthWorld(3, 1, { ring: false }, g), without = synthWorld(3, 1, { ring: false }, g);
  const ts = createTradeSystem(g, [{ from: 0, to: 1, volume: 10 }]);
  run(withTrade.w, M, [withTrade.sys, ts]); run(without.w, M, [without.sys]);
  assert.ok(withTrade.w.trade.flow[0]! > 0, "flow exists");
  assert.ok(withTrade.w.econ.output[0]! > without.w.econ.output[0]! * 1.0001, "transit commerce raises output");
  assert.equal(withTrade.w.econ.output[2]!, without.w.econ.output[2]!, "uninvolved province unchanged");
  for (let i = 0; i < 3; i++) assert.ok(Number.isFinite(withTrade.w.econ.surplus[i]!));
  const starving = synthWorld(2, 1, { ring: false, pop0Fill: 1.5 }); run(starving.w, M, [starving.sys]);
  assert.ok(starving.w.econ.surplus[0]! < 0, "over-populated province shows an import need");
});

// ---------------- stability (causal) ----------------
test("stability target: monotonic in food and crowding, bounded, and ignores causes that are not modelled", () => {
  assert.ok(stabilityTarget(1.2, 0, 1.1) > stabilityTarget(0.8, 0, 1.1));
  assert.ok(stabilityTarget(0.8, 0, 1.1) > stabilityTarget(0.3, 0, 1.1));
  assert.ok(stabilityTarget(1.2, 0, 1.1) > stabilityTarget(1.2, 1, 1.1));
  assert.ok(stabilityTarget(1.2, 0, 2) > stabilityTarget(1.2, 0, 0.5));
  for (const r of [0, 0.5, 1, 3]) for (const c of [0, 1]) for (const o of [0, 1, 100]) { const t = stabilityTarget(r, c, o); assert.ok(t >= 0 && t <= 100); }
});
test("stability falls under famine, recovers when food returns, moves at most 3 points a month, and is NOT a random walk", () => {
  const { w, sys } = synthWorld(2, 1, { ring: false, pop0Fill: 1.0 });
  const s0 = w.provinceStability[0]!; let maxStep = 0, prev = s0;
  w.econ.stock.fill(0); w.econ.harvest.fill(0.3);
  for (let t = 0; t < 180; t++) { run(w, 1, [sys]); const s = w.provinceStability[0]!; maxStep = Math.max(maxStep, Math.abs(s - prev)); prev = s; w.econ.harvest.fill(0.3); }
  assert.ok(w.provinceStability[0]! < s0 - 8, `stability dropped: ${s0} -> ${w.provinceStability[0]}`);
  assert.ok(maxStep <= ECON.STAB_MAX_STEP + 1e-6);
  w.econ.harvest.fill(1.3); w.econ.pop[0] = w.econ.pop[0]! * 0.7;
  for (let m = 0; m < 30; m++) { run(w, 30, [sys]); w.econ.harvest.fill(1.3); }
  assert.ok(w.provinceStability[0]! > s0 - 6, "recovers once fed");
  // no drift without causes: a balanced province keeps its stability within a couple of points for most of a year
  const q = synthWorld(2, 3, { ring: false, pop0Fill: 0.8 }); const b0 = q.w.provinceStability[0]!; run(q.w, 300, [q.sys]);
  assert.ok(Math.abs(q.w.provinceStability[0]! - b0) < 3, "no random drift");
  assert.ok(q.w.provinceStability.every((v) => v >= 0 && v <= 100));
});
test("stability feeds trade security: a famine province lowers the security of its trade edges", () => {
  const g = buildTradeGraph({ nodeProvince: [1, 2], edges: [{ a: 0, b: 1, cost: 10, capacity: 50 }] });
  const { w, sys } = synthWorld(2, 1, { ring: false, pop0Fill: 1.0 }, g); const ts = createTradeSystem(g, [{ from: 0, to: 1, volume: 1 }]);
  w.trade = { ...w.trade, edgeCount: 1, security: new Uint8Array(1).fill(100), infra: new Uint8Array(1).fill(40), closed: new Uint8Array(1), flow: new Float32Array(1), routeSig: new Uint32Array(0) };
  run(w, 7, [sys, ts]); const before = w.trade.security[0]!;
  w.econ.stock.fill(0); for (let m = 0; m < 10; m++) { w.econ.harvest[0] = 0.25; run(w, 30, [sys, ts]); }
  assert.ok(w.trade.security[0]! < before, `security ${before} -> ${w.trade.security[0]}`);
});

// ---------------- long run: bounded, finite, no memory growth ----------------
test("900-year synthetic run stays finite and bounded; state size and save size do not grow", () => {
  const { w, sys } = synthWorld(150, 9); const len0 = w.econ.pop.length; run(w, 365 * 100, [sys]); const size100 = serialize(w).length;
  run(w, 365 * 800, [sys]); const size900 = serialize(w).length;
  for (let i = 0; i < 150; i++) {
    for (const v of [w.econ.pop[i]!, w.econ.dev[i]!, w.econ.stock[i]!, w.econ.foodRatio[i]!, w.econ.output[i]!, w.provinceStability[i]!]) assert.ok(Number.isFinite(v));
    assert.ok(w.econ.pop[i]! >= ECON.POP_FLOOR && w.provinceStability[i]! >= 0 && w.provinceStability[i]! <= 100 && w.econ.dev[i]! <= 100 && w.econ.dev[i]! >= 0);
  }
  assert.equal(w.econ.pop.length, len0);
  assert.ok(size900 < size100 * 1.15, `save size ${size100} -> ${size900}`);
});

// ---------------- save / load / migration ----------------
test("save/load mid-run: identical hash, and continuing is identical to never having saved (economy included)", () => {
  const a = synthWorld(30, 4); run(a.w, 1234, [a.sys]); const b = deserialize(serialize(a.w));
  assert.equal(hashState(a.w), hashState(b)); run(a.w, 800, [a.sys]); run(b, 800, [a.sys]); assert.equal(hashState(a.w), hashState(b));
});
test("schema v2 -> v3 migration: v2 save loads, keeps tick/owners/trade, economy starts uninitialised, and the game then initialises it", async () => {
  const d = await loadMapData({ loadJSON: async (p: string) => JSON.parse(readFileSync("web/" + p, "utf8")), loadBinary: async (p: string) => { const b = readFileSync("web/" + p); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; } }, "data/");
  const g = new Game(d); g.advance(400);
  // hand-build the exact v2 on-disk shape: Uint8 stability random-walk values, no econ block
  const v3 = JSON.parse(g.save()); const st = v3.state; delete st.econ; delete st.polity; st.provinceStability = st.provinceStability.map((x: number) => Math.round(x)); st.schemaVersion = 2; v3.schemaVersion = 2;
  const v2json = JSON.stringify(v3);
  const w = deserialize(v2json);
  assert.equal(w.schemaVersion, 4); assert.equal(w.econ.ready, 0); assert.equal(w.econ.pop.length, 150); assert.equal(w.tick, g.world.tick);
  const g2 = new Game(d); g2.load(v2json);
  assert.equal(g2.world.econ.ready, 1); assert.equal(g2.world.tick, g.world.tick); assert.deepEqual(Array.from(g2.world.provinceOwner), Array.from(g.world.provinceOwner));
  assert.ok(g2.world.econ.pop.every((p) => p > 0) && g2.world.provinceStability.every((s) => s >= 0 && s <= 100));
  g2.advance(365); assert.ok(g2.world.econ.pop.every((p) => Number.isFinite(p)));
  assert.throws(() => deserialize(JSON.stringify({ format: "three-empires-save", schemaVersion: 5, savedAtTick: 0, state: {} })), /newer/);
});

// ---------------- real data ----------------
test("real data: 150 provinces populated from model assumptions, total in the sanity band, 100 simulated years stay sane, Game save/load exact", async () => {
  const d = await loadMapData({ loadJSON: async (p: string) => JSON.parse(readFileSync("web/" + p, "utf8")), loadBinary: async (p: string) => { const b = readFileSync("web/" + p); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; } }, "data/");
  assert.equal(d.econ.basis, "model");
  const g = new Game(d); const e = g.world.econ; let total = 0; for (let i = 0; i < 150; i++) { assert.ok(e.pop[i]! >= 1000); total += e.pop[i]!; }
  assert.ok(total > 100e6 && total < 170e6, `total ${total}`);
  const hash0 = hashState(g.world); g.advance(365 * 100);
  assert.notEqual(hashState(g.world), hash0);
  for (let i = 0; i < 150; i++) { assert.ok(Number.isFinite(e.pop[i]!) && e.pop[i]! > 0); assert.ok(g.world.provinceStability[i]! >= 0 && g.world.provinceStability[i]! <= 100); }
  assert.ok(g.world.trade.flow.some((f) => f > 0), "trade still carries flow");
  const g2 = new Game(d); g2.load(g.save()); assert.equal(hashState(g2.world), hashState(g.world));
  g.advance(500); g2.advance(500); assert.equal(hashState(g2.world), hashState(g.world));
  void step;
});
