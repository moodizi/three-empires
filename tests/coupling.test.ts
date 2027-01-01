// M3.2: stability coupling. Zero-modifier regression (design §6 items 2-5), bounds, causal tests, shock test, coupled baseline.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadMapData } from "../src/mapdata/types";
import { Game } from "../src/app/game";
import { hashState } from "../src/core/hash";
import { stabilityTarget } from "../src/sim/economy";
import { COUPLING, COUPLING_OFF, buildPolityData, createPolitySystem } from "../src/sim/polity_sim";
import { createWorld } from "../src/sim/state";
import { POLITY } from "../src/sim/polity";

const loader = { loadJSON: async (p: string) => JSON.parse(readFileSync("web/" + p, "utf8")), loadBinary: async (p: string) => { const b = readFileSync("web/" + p); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; } };
const data = () => loadMapData(loader, "data/");
const Y = 365;
const M2 = (w: any) => hashState({ seed: w.seed, rngState: w.rngState, tick: w.tick, provinceOwner: w.provinceOwner, provinceStability: w.provinceStability, econ: w.econ, trade: w.trade });
const GOLD: [number, string][] = [[10, "2ded93e0"], [100, "70be375b"]];

test("zero-modifier item 2: with the polity system NOT registered, M2 digests are the golden values", async () => {
  const g = new Game(await data()); g.systems = g.systems.filter((s) => s.name !== "polity"); let t = 0;
  for (const [y, h] of GOLD) { g.advance(y * Y - t); t = y * Y; assert.equal(M2(g.world), h, `year ${y}`); }
});
test("zero-modifier item 3: polity registered with every coupling constant 0 -> golden digests (the coupling is the only channel into M2)", async () => {
  const g = new Game(await data(), 610, { coupling: { ...COUPLING_OFF } }); let t = 0;
  for (const [y, h] of GOLD) { g.advance(y * Y - t); t = y * Y; assert.equal(M2(g.world), h, `year ${y}`); }
  assert.ok(g.world.polity.stabMod.every((x) => x === 0));
});
test("zero-modifier item 4: stabilityTarget(r,c,o,0) === the M2 formula over 20000 random inputs; mod shifts it by exactly mod inside the clamp", () => {
  let s = 12345; const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
  const m2 = (r: number, c: number, o: number) => Math.min(100, Math.max(0, 70 - 45 * Math.min(1, Math.max(0, 1 - r)) - 15 * c + 10 * Math.min(0.5, Math.max(-0.5, o / 1.1 - 1))));
  for (let i = 0; i < 20000; i++) { const r = rnd() * 3, c = rnd(), o = rnd() * 3; assert.equal(stabilityTarget(r, c, o, 0), m2(r, c, o)); assert.equal(stabilityTarget(r, c, o), m2(r, c, o)); }
  assert.equal(stabilityTarget(1, 0, 1.1, -10), 60); assert.equal(stabilityTarget(1, 0, 1.1, 50), 100); assert.equal(stabilityTarget(0, 1, 0, -25), 0);
});
test("zero-modifier item 5: economy.ts reads polity state only through stabMod", () => {
  const src = readFileSync("src/sim/economy.ts", "utf8"), hits = src.split("\n").filter((l) => /polity/i.test(l.replace(/\/\/.*$/, "")));
  assert.equal(hits.length, 1, hits.join("\n")); assert.match(hits[0]!, /state\.polity\.stabMod\[i\]!/);
  for (const f of ["trade", "sim", "state"]) assert.ok(!/polity\./.test(readFileSync(`src/sim/${f}.ts`, "utf8").replace(/\/\/.*$/gm, "").replace(/emptyPolity|growPolity/g, "")), `${f}.ts`);
});

test("calibration: per-state median of the biased modifier at the 610 start is ~0 (bias chosen once, reported)", async () => {
  const g = new Game(await data()), w = g.world; g.advance(32);   // the first monthly step (tick 31) writes stabMod
  const per = new Map<number, number>(); for (let i = 0; i < 150; i++) { const s = w.provinceOwner[i]!; if (s && s !== POLITY.TRB_SLOT && !per.has(s)) per.set(s, w.polity.stabMod[i]!); }
  const v = [...per.values()].sort((a, b) => a - b), med = (v[23]! + v[24]!) / 2; console.log(`# 610 modifier per state: min ${v[0]!.toFixed(2)} median ${med.toFixed(3)} max ${v[47]!.toFixed(2)}`);
  assert.ok(Math.abs(med) < 0.1, `median ${med}`);
});
test("bounds over 300 years: stabMod within [-25,+10] and finite; TRB-owned and unowned provinces exactly 0; stability within 0..100", async () => {
  const g = new Game(await data()), w = g.world; let lo = 0, hi = 0;
  for (let y = 0; y < 300; y++) { g.advance(Y); for (let i = 0; i < 150; i++) { const m = w.polity.stabMod[i]!; assert.ok(Number.isFinite(m) && m >= -25 && m <= 10, `p${i + 1} ${m}`); lo = Math.min(lo, m); hi = Math.max(hi, m);
    const s = w.provinceOwner[i]!; if (!s || s === POLITY.TRB_SLOT) assert.equal(m, 0); assert.ok(w.provinceStability[i]! >= 0 && w.provinceStability[i]! <= 100); } }
  console.log(`# stabMod range over 300 years: ${lo.toFixed(2)} .. ${hi.toFixed(2)}`);
});
test("the channel is live: with the default coupling the M2 digest differs from golden, deterministically, and survives save/load", async () => {
  const d = await data(), a = new Game(d), b = new Game(d); a.advance(30 * Y); b.advance(30 * Y); assert.equal(M2(a.world), M2(b.world)); assert.notEqual(M2(a.world), "2ded93e0");
  const c = new Game(d); c.advance(10 * Y + 77); const e = new Game(d); e.load(c.save()); c.advance(20 * Y); e.advance(20 * Y); assert.equal(M2(c.world), M2(e.world)); assert.equal(hashState(c.world.polity), hashState(e.world.polity));
});

// ---- causal tests in a controlled world: modifier terms, each pinned to the design formula ----
function mini() {
  const dd = buildPolityData({ provinceCount: 2, countries: [{ tag: "A", kind: "kingdom" }], capitals: [{ tag: "A", capital_province: 1, seat: "x", confidence: "approximate", rationale: "test record", basis: "test" }], neighbors: [{ id: 1, neighbors: [2] }], tradeLinks: [] });
  const sys = createPolitySystem(dd, undefined, { ...COUPLING, MOD_BIAS: 0 }), w = createWorld(1, 2, [1, 1]); w.econ.ready = 1; w.econ.output.fill(1e6); w.provinceStability.fill(60); sys.init(w, false); return { sys, w, p: w.polity };
}
const step = (sys: any, w: any) => { w.tick = 31; sys.run(w, []); };
test("modifier terms: tax up -> lower; legitimacy up -> higher; crisis -> lower by KC; fiscal pressure -> lower by KF; administration up -> higher", () => {
  const read = (f: (p: any) => void) => { const { sys, w, p } = mini(); p.taxRate[1] = 0.10; p.legitimacy[1] = 60; p.crisis[1] = 0; p.rulerAdmin[1] = 6; f(p); step(sys, w); return w.polity.stabMod[0]!; };
  const base = read(() => {}); assert.ok(Math.abs(base) < 3, `reference state is near 0, got ${base}`);
  assert.ok(read((p) => (p.taxRate[1] = 0.30)) < base - 5); assert.ok(read((p) => (p.taxRate[1] = 0.03)) > base);
  assert.ok(read((p) => (p.legitimacy[1] = 90)) > base + 4); assert.ok(read((p) => (p.legitimacy[1] = 30)) < base - 4);
  assert.ok(read((p) => (p.crisis[1] = 1)) < base - 5);   // crisis also lowers adminEff, so at least KC
  assert.ok(read((p) => { p.balance[1] = -1e5; p.revEMA[1] = 1e5; }) < base - 5, "debt at the cap");
  assert.ok(read((p) => (p.rulerAdmin[1] = 10)) > base);
});
test("a failing state is bounded: worst case clamps at -25 and a sustained shortfall stays inside every bound", () => {
  const { sys, w, p } = mini(); p.taxRate[1] = 0.30; p.legitimacy[1] = 0; p.crisis[1] = 1; p.rulerAdmin[1] = 1; p.balance[1] = -9e9; p.revEMA[1] = 1; p.arrears[1] = 1;
  step(sys, w); assert.ok(w.polity.stabMod[0]! >= -25 && w.polity.stabMod[0]! <= -20, `${w.polity.stabMod[0]}`);
  const g = mini(); g.p.legitimacy[1] = 100; g.p.rulerAdmin[1] = 10; g.p.taxRate[1] = 0.03; step(g.sys, g.w); assert.ok(g.w.polity.stabMod[0]! <= 10 && g.w.polity.stabMod[0]! > 3);
});

test("shock test (§6): a +-10 stability shock applied to every province of a state decays; it does not grow over 20 years (checked for all well-run states)", async () => {
  const d = await data(), base = new Game(d); base.advance(40 * Y);
  const json = base.save();
  for (const sign of [10, -10]) {
    const a = new Game(d), b = new Game(d); a.load(json); b.load(json);
    const slots: number[] = []; for (let s = 1; s <= 48; s++) { const f = a.polSys.finance(a.world, s); if (f && f.phi > 0.99 && a.world.polity.arrears[s]! < 0.05) slots.push(s); }
    assert.ok(slots.length >= 30, `${slots.length} states in good order`);
    for (let i = 0; i < 150; i++) if (slots.includes(b.world.provinceOwner[i]!)) b.world.provinceStability[i] = Math.min(100, Math.max(0, b.world.provinceStability[i]! + sign));
    let dev0 = 0; const dev = () => { let m = 0, n = 0; for (let i = 0; i < 150; i++) if (slots.includes(a.world.provinceOwner[i]!)) { m += Math.abs(a.world.provinceStability[i]! - b.world.provinceStability[i]!); n++; } return m / n; };
    dev0 = dev(); let peak = 0; for (let m = 0; m < 240; m++) { a.advance(30); b.advance(30); peak = Math.max(peak, dev()); }
    const end = dev(); console.log(`# shock ${sign}: initial mean |dev| ${dev0.toFixed(2)}, peak ${peak.toFixed(2)}, after 20y ${end.toFixed(2)}`);
    assert.ok(peak <= dev0 + 1.5, `shock amplified: peak ${peak} vs initial ${dev0}`); assert.ok(end < 0.5 * dev0, `did not decay: ${end} vs ${dev0}`);
  }
});

test("coupled baseline (M3.3): pinned digests of the default behaviour at 1, 10, 100, 300, 900 years", async () => {
  const g = new Game(await data()); let t = 0; const got: string[] = [];
  for (const y of [1, 10, 100, 300, 900]) { g.advance(y * Y - t); t = y * Y; got.push(`${y}:${M2(g.world)}`); }
  console.log("# coupled baseline", got.join(" ")); assert.equal(got.join(" "), COUPLED_BASELINE);
});
const COUPLED_BASELINE = "1:ea64d563 10:163c67b0 100:baf421a8 300:87a2f98d 900:ba46d38e";   // recorded on the M3.3 code (rulers, succession and legitimacy dynamics on; the M3.2 digests were 5914764a b75ad9e1 3e8375d5 de9e6a92 10e95cff with static legitimacy); a deliberate change to any M2 or polity constant must update this and say why
