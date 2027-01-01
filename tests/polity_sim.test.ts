// M3.1: starting political world (init) and finance, on the real map and in small controlled worlds.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadMapData } from "../src/mapdata/types";
import { Game } from "../src/app/game";
import { COUPLING_OFF } from "../src/sim/polity_sim";
import { hashState } from "../src/core/hash";
import { createWorld } from "../src/sim/state";
import { POLITY, FIN, polityStructureError, SLOT_ALIVE } from "../src/sim/polity";
import { PFIN, buildPolityData, createPolitySystem, successionRule } from "../src/sim/polity_sim";
import { serialize, deserialize } from "../src/persist/save";

const loader = { loadJSON: async (p: string) => JSON.parse(readFileSync("web/" + p, "utf8")), loadBinary: async (p: string) => { const b = readFileSync("web/" + p); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; } };
const data = () => loadMapData(loader, "data/");
const YEAR = 365;
const M2 = (w: any) => hashState({ seed: w.seed, rngState: w.rngState, tick: w.tick, provinceOwner: w.provinceOwner, provinceStability: w.provinceStability, econ: w.econ, trade: w.trade });

test("610 start: every state alive with a sourced capital it owns, a ruler, a house, legitimacy and tax in band; TRB has none", async () => {
  const g = new Game(await data()), w = g.world, p = w.polity, d = g.polSys.data;
  assert.equal(p.ready, 1); assert.equal(p.projected, 0); assert.equal(polityStructureError(p, w.provinceCount), "");
  for (let s = 1; s <= 48; s++) {
    assert.equal(p.status[s], SLOT_ALIVE, d.tags[s - 1]); assert.equal(p.capital[s], d.capital[s], `${d.tags[s - 1]} keeps its sourced capital`); assert.equal(w.provinceOwner[p.capital[s]! - 1], s);
    assert.ok(p.rulerAdmin[s]! >= 1 && p.rulerAdmin[s]! <= 10); assert.ok(p.legitimacy[s]! >= 30 && p.legitimacy[s]! <= 85); assert.ok(p.rulerHouse[s]! > 0);
    assert.ok(p.taxRate[s]! >= FIN.TAX_MIN - 1e-6 && p.taxRate[s]! <= FIN.TAX_MAX + 1e-6); assert.ok(p.balance[s]! > 0); assert.ok(p.rulerBorn[s]! < 0 && p.rulerAccession[s]! >= p.rulerBorn[s]! + 16 * YEAR);
    assert.equal(p.corruption[s], Math.fround(PFIN.CORRUPTION0)); assert.equal(p.phi[s], 1);
  }
  assert.equal(p.status[POLITY.TRB_SLOT], SLOT_ALIVE); for (const k of ["rulerAdmin", "rulerHouse", "legitimacy", "taxRate", "balance"] as const) assert.equal(p[k][POLITY.TRB_SLOT], 0, `TRB ${k}`);
  assert.equal(g.polSys.finance(w, POLITY.TRB_SLOT), null);
  assert.equal(p.houseMembers.reduce((a, b) => a + b, 0), 48 + p.heirCount);   // every house member is the ruler or a registered heir
});

test("calibration gate (design §5.3): at least 90% of states have a balance-point tax rate in [4%, 20%]; reported, not tuned", async () => {
  const g = new Game(await data()), p = g.world.polity; const r: number[] = []; for (let s = 1; s <= 48; s++) r.push(p.taxRate[s]!);
  const inBand = r.filter((x) => x >= 0.04 && x <= 0.2).length; r.sort((a, b) => a - b);
  console.log(`# tax rate at 610: min ${r[0]!.toFixed(3)} median ${r[23]!.toFixed(3)} max ${r[47]!.toFixed(3)}; ${inBand}/48 in [4%,20%]`);
  assert.ok(inBand / 48 >= 0.9, `${inBand}/48 in band`);
});

test("initialisation is a pure function of the seed (keyed RNG): same seed same world, other seed other rulers, campaign stream untouched", async () => {
  const d = await data(), a = new Game(d, 610), b = new Game(d, 610), c = new Game(d, 777);
  assert.equal(hashState(a.world.polity), hashState(b.world.polity)); assert.notEqual(hashState(a.world.polity), hashState(c.world.polity));
  assert.equal(a.world.rngState, 610);   // seed == initial rngState and nothing drew from it
  const ages = Array.from({ length: 48 }, (_, i) => Math.round(-a.world.polity.rulerBorn[i + 1]! / YEAR)); assert.ok(Math.min(...ages) >= 18 && Math.max(...ages) <= 70, `ages ${Math.min(...ages)}..${Math.max(...ages)}`);
});

test("succession rules by kind: table is complete for every kind in the data; heirs respect bounds and birth order", async () => {
  const d = await data(); for (const c of d.countries) if (c.kind !== "stateless") assert.ok(successionRule(c.kind), c.kind);
  const g = new Game(d), p = g.world.polity, per = new Uint8Array(POLITY.MAX_SLOTS);
  for (let i = 0; i < p.heirCount; i++) { const s = p.heirPolity[i]!; per[s] = per[s]! + 1; assert.ok(p.heirBorn[i]! > p.rulerBorn[s]! + 19 * YEAR); assert.ok(p.heirBorn[i]! <= 0); assert.equal(p.heirHouse[i], p.rulerHouse[s]); }
  assert.ok(Math.max(...per) <= POLITY.MAX_HEIRS);
});

test("M2 is untouched with the polity system registered: 100 years from a fresh game reaches the golden digest; polity never writes M2 state", async () => {
  const g = new Game(await data(), 610, { coupling: COUPLING_OFF }); g.advance(100 * YEAR); assert.equal(M2(g.world), "70be375b");
  assert.ok(g.world.polity.stabMod.every((x) => x === 0), "with the coupling constants at 0, stabMod is exactly 0");
});

test("finance invariants and conservation over 150 years on the real map (checked every year)", async () => {
  const g = new Game(await data()), w = g.world, p = w.polity, a = g.polSys.audit; const b0 = Float64Array.from(p.balance);
  for (let y = 0; y < 150; y++) { g.advance(YEAR); const bad = polityStructureError(p, w.provinceCount); assert.equal(bad, "", `year ${y}`); }
  for (let s = 1; s <= 48; s++) {
    const lhs = p.balance[s]! - b0[s]!, rhs = a.inflow[s]! - a.paid[s]! + a.writtenOff[s]!, scale = Math.max(1, a.inflow[s]!);
    assert.ok(Math.abs(lhs - rhs) <= 1e-6 * scale, `slot ${s}: Δbalance ${lhs} vs inflow-paid+writeoff ${rhs}`);
    assert.ok(Math.abs(p.writtenOff[s]! - a.writtenOff[s]!) <= 1e-6 * scale);
  }
});

test("save in the middle of a run and continue: identical to the uninterrupted run (polity and M2)", async () => {
  const d = await data(), a = new Game(d), b = new Game(d); a.advance(60 * YEAR + 100); b.load(a.save());
  assert.equal(hashState(b.world.polity), hashState(a.world.polity)); a.advance(40 * YEAR); b.advance(40 * YEAR);
  assert.equal(hashState(b.world.polity), hashState(a.world.polity)); assert.equal(M2(b.world), M2(a.world));
});

test("legacy upgrade at a later tick: political world is generated from that save's economy, flagged projected, with a notice, no campaign RNG use", async () => {
  const d = await data(), g = new Game(d), f = readFileSync("tests/fixtures/saves/v3_year810_closed_edge.json", "utf8"), old = JSON.parse(f).state; g.load(f);
  assert.equal(g.world.polity.projected, 1); assert.equal(g.world.rngState, old.rngState); assert.match(g.takeNotice(), /generated by the model, not simulated history/);
  const ages = Array.from({ length: 48 }, (_, i) => Math.round((g.world.tick - g.world.polity.rulerBorn[i + 1]!) / YEAR)); assert.ok(Math.min(...ages) >= 18);
  assert.equal(polityStructureError(g.world.polity, g.world.provinceCount), "");
});

// ---- controlled worlds ----
// provinces 1-2-3-4 in a chain; A owns 1,2,4; B owns 3. Province 5 is isolated and owned by A.
function mini(opts: { out?: number[]; stab?: number } = {}) {
  const data = buildPolityData({ provinceCount: 5, countries: [{ tag: "A", kind: "kingdom" }, { tag: "B", kind: "kingdom" }], capitals: [{ tag: "A", capital_province: 1, seat: "x", confidence: "approximate", rationale: "test record", basis: "test" }, { tag: "B", capital_province: 3, seat: "y", confidence: "sole_province", rationale: "test record", basis: "test" }],
    neighbors: [{ id: 1, neighbors: [2] }, { id: 2, neighbors: [1, 3] }, { id: 3, neighbors: [2, 4] }, { id: 4, neighbors: [3] }, { id: 5, neighbors: [] }], tradeLinks: [] });
  const sys = createPolitySystem(data), w = createWorld(5, 5, [1, 1, 2, 1, 1]);
  w.econ.ready = 1; (opts.out ?? [1e6, 1e6, 1e6, 1e6, 1e6]).forEach((v, i) => (w.econ.output[i] = v)); w.provinceStability.fill(opts.stab ?? 70);
  sys.init(w, false); return { sys, w, p: w.polity };
}
const MONTH_START = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
const monthCount = new WeakMap<object, number>();
function months(sys: ReturnType<typeof mini>["sys"], w: ReturnType<typeof mini>["w"], n: number, each?: () => void) {
  let m = monthCount.get(w) ?? 0;
  for (let i = 0; i < n; i++) { m++; w.tick = Math.floor(m / 12) * 365 + MONTH_START[m % 12]!; if (each) each(); sys.run(w, []); }
  monthCount.set(w, m);
}
test("administrative distance: adjacency 1, foreign crossing +1, unreachable = D_MAX, capital 0", () => {
  const { sys } = mini();
  assert.equal(sys.distance(1), 0); assert.equal(sys.distance(2), 1);
  assert.equal(sys.distance(4), 4, "1->2 (1) ->3 foreign (1+1) ->4 (1) = 5? crossing counted once on entry: 1 + 2 + 1");
  assert.equal(sys.distance(5), PFIN.D_MAX, "isolated province"); assert.equal(sys.distance(3), 0, "B's own capital");
});
test("zero-output world: phi falls, arrears rise, debt stays inside the cap, tax frozen, nothing is NaN, state is not immortal-by-accident", () => {
  const { sys, w, p } = mini(); const a = sys.audit;
  for (let y = 0; y < 8; y++) { months(sys, w, 12, () => w.econ.output.fill(0)); assert.equal(polityStructureError(p, 5), ""); }
  assert.ok(p.phi[1]! < 0.05, `phi ${p.phi[1]}`); assert.ok(p.arrears[1]! > 0.9, `arrears ${p.arrears[1]}`); assert.ok(Number.isFinite(p.balance[1]!)); assert.ok(p.balance[1]! >= -FIN.DEBT_YEARS * p.revEMA[1]! - 1e-6);
  assert.ok(a.inflow[1]! >= 0 && a.paid[1]! > 0, "it spent its cushion first");
});
test("non-finite, negative and huge inputs are treated safely (NaN, Infinity, -1)", () => {
  const { sys, w, p } = mini({ out: [NaN, Infinity, -5, 1e6, 2e6] });
  months(sys, w, 24); assert.equal(polityStructureError(p, 5), ""); for (const k of ["balance", "revEMA", "taxRate", "phi", "arrears"] as const) assert.ok(Number.isFinite(p[k][1]!), k);
});
test("tax rule: deficit raises the rate by TAX_STEP per year (clamped); a large surplus lowers it at half speed; never outside the band", () => {
  const { sys, w, p } = mini(); p.taxRate[1] = 0.05; p.balance[1] = -1; p.revEMA[1] = 1e9;   // in debt => deficit branch
  const r0 = p.taxRate[1]!; months(sys, w, 12); assert.ok(p.taxRate[1]! > r0 + 0.04 && p.taxRate[1]! <= r0 + FIN.TAX_STEP + 1e-4, `rate ${r0} -> ${p.taxRate[1]}`);
  months(sys, w, 12 * 20); assert.ok(p.taxRate[1]! <= FIN.TAX_MAX + 1e-6);
  const m2 = mini(); m2.p.taxRate[1] = 0.2; m2.p.balance[1] = 1e12; m2.p.spendEMA[1] = 1; const q0 = m2.p.taxRate[1]!; months(m2.sys, m2.w, 12); assert.ok(m2.p.taxRate[1]! < q0 && m2.p.taxRate[1]! >= q0 - FIN.TAX_STEP * 0.5 - 1e-4, `rate ${q0} -> ${m2.p.taxRate[1]}`);
  months(m2.sys, m2.w, 12 * 30); assert.ok(m2.p.taxRate[1]! >= FIN.TAX_MIN - 1e-6);
});
test("debt cap and repudiation: revenue collapse above the cap writes the excess off, conservation holds with the write-off term", () => {
  const { sys, w, p } = mini(); p.balance[1] = -5e5; p.revEMA[1] = 6e5; p.spendEMA[1] = 1;   // debt inside the cap now
  const b0 = p.balance[1]!; months(sys, w, 24, () => w.econ.output.fill(0));
  const a = sys.audit, lhs = p.balance[1]! - b0, rhs = a.inflow[1]! - a.paid[1]! + a.writtenOff[1]!;
  assert.ok(a.writtenOff[1]! > 0, "cap shrank below the debt so part was repudiated"); assert.ok(Math.abs(lhs - rhs) <= 1e-6 * Math.max(1, Math.abs(b0))); assert.equal(polityStructureError(p, 5), "");
});
test("a state with no provinces is skipped (no NaN, no processing) until collapse exists in M3.4; ownership change recomputes distances", () => {
  const { sys, w, p } = mini(); w.provinceOwner.fill(1); months(sys, w, 3); assert.equal(polityStructureError(p, 5), ""); assert.equal(sys.distance(3), 2, "province 3 now owned by A: 1->2->3");
  const bal = p.balance[2]!; months(sys, w, 3); assert.equal(p.balance[2], bal);
});
test("builder rejects bad data: unknown kind, missing capital, bad capital province, duplicate tag, too many countries", () => {
  const ok = { provinceCount: 3, countries: [{ tag: "A", kind: "kingdom" }], capitals: [{ tag: "A", capital_province: 1, seat: "s", confidence: "sole_province", rationale: "reason here", basis: "b" }], neighbors: [], tradeLinks: [] as [number, number][] };
  assert.doesNotThrow(() => buildPolityData(ok));
  assert.throws(() => buildPolityData({ ...ok, countries: [{ tag: "A", kind: "republic" }] }), /unknown kind/); assert.throws(() => buildPolityData({ ...ok, capitals: [] }), /no capital for A/);
  assert.throws(() => buildPolityData({ ...ok, capitals: [{ ...ok.capitals[0]!, capital_province: 9 }] }), /not a province/); assert.throws(() => buildPolityData({ ...ok, countries: [{ tag: "A", kind: "kingdom" }, { tag: "A", kind: "kingdom" }] }), /duplicate country tag/);
  assert.throws(() => buildPolityData({ ...ok, capitals: [{ ...ok.capitals[0]!, tag: "Z" }] }), /unknown tag/); assert.throws(() => buildPolityData({ ...ok, countries: Array.from({ length: 50 }, (_, i) => ({ tag: "T" + i, kind: "kingdom" })) }), /static slots/);
  assert.throws(() => buildPolityData({ ...ok, capitals: [ok.capitals[0]!, ok.capitals[0]!] }), /duplicate capital/);
});
test("honesty: generated rulers and houses carry no names and are labelled model data in the schema (no name fields exist)", async () => {
  const g = new Game(await data()); const keys = Object.keys(g.world.polity); assert.ok(!keys.some((k) => /name|title/i.test(k)), keys.join(","));
  assert.ok(deserialize(serialize(g.world)).polity.ready === 1);
});

// independent re-statement of design §5.3 for the controlled world, used to pin each term of the collection and spending model
function expected(p: any, s: number, out: number[], dist: number[], stab: number[], adminEff: number) {
  let gross = 0, spend = 0, base = 0;
  for (let i = 0; i < out.length; i++) {
    const fund = 0.5 + 0.5 * p.phi[s], c = Math.min(1, Math.max(0, (adminEff / 100) * fund * (1 - 0.5 * dist[i]! / 8) * (1 - 0.5 * p.corruption[s]) * Math.sqrt(stab[i]! / 100)));
    gross += out[i]! * c; spend += 0.04 * out[i]! * (1 + 0.15 * dist[i]!); base += out[i]!;
  }
  spend += 0.015 * base + 4000 * out.length; return { revenue: p.taxRate[s] * gross, spend };
}
test("collection and spending follow the design formula term by term (fund effectiveness, corruption, distance, stability, fixed cost)", () => {
  const { sys, w, p } = mini({ out: [1e6, 2e6, 3e6, 4e6, 5e6], stab: 64 });
  w.polity.rulerAdmin[1] = 7; w.polity.regency[1] = 0; w.polity.crisis[1] = 1;   // adminEff = 70 + 4.5 - 6*log2(4) + 0.1*meanDev(0) - 10 = 52.5 with 4 provinces (1,2,4,5)
  const adm = Math.min(100, 70 + 3 * (7 - 5.5) - 6 * Math.log2(4) + 0 - 0 - 10);
  const mine = [0, 1, 3, 4], out = mine.map((i) => [1e6, 2e6, 3e6, 4e6, 5e6][i]!), dist = mine.map((i) => sys.distance(i + 1)), stab = mine.map(() => 64);
  for (const [phi, corr] of [[1, 0], [1, 0.4], [0.3, 0], [0.3, 0.4]] as const) {
    p.phi[1] = phi; p.corruption[1] = corr; p.taxRate[1] = 0.12;
    const f = sys.finance(w, 1)!, e = expected(p, 1, out, dist, stab, adm);
    assert.ok(Math.abs(f.revenue - e.revenue) <= 1e-6 * e.revenue, `phi ${phi} corr ${corr}: revenue ${f.revenue} vs ${e.revenue}`); assert.ok(Math.abs(f.spendDemand - e.spend) <= 1e-6 * e.spend, `spend ${f.spendDemand} vs ${e.spend}`);
    assert.ok(Math.abs(f.adminEff - adm) < 1e-9);
  }
});
test("corruption drifts up for an illegitimate, ineffective state and down for a legitimate, effective one, slowly", () => {
  const a = mini(); a.p.legitimacy[1] = 30; a.p.rulerAdmin[1] = 1; a.p.crisis[1] = 1; a.p.corruption[1] = 0.2; months(a.sys, a.w, 12);
  const up = a.p.corruption[1]! - 0.2; assert.ok(up > 0.01 && up < 0.1, `up ${up}`);
  const b = mini(); b.p.legitimacy[1] = 90; b.p.rulerAdmin[1] = 10; b.p.corruption[1] = 0.2; months(b.sys, b.w, 12);
  const down = 0.2 - b.p.corruption[1]!; assert.ok(down > 0.005 && down < 0.1, `down ${down}`);
});
test("TRB commons never gets finance (3 years on the real map); a sourced capital lost to another state is replaced by the most populous owned province", async () => {
  const g = new Game(await data()); g.advance(3 * YEAR); const p = g.world.polity;
  for (const k of ["rulerAdmin", "legitimacy", "taxRate", "balance", "revEMA", "spendEMA", "phi", "arrears", "corruption", "writtenOff"] as const) assert.equal(p[k][POLITY.TRB_SLOT], 0, k);
  const m = createWorld(5, 5, [2, 1, 2, 1, 1]); m.econ.ready = 1; m.econ.output.fill(1e6); m.econ.pop[3] = 900; m.econ.pop[1] = 100; m.provinceStability.fill(70);
  const sys2 = mini().sys; sys2.init(m, false); assert.equal(m.polity.capital[1], 4, "A's capital 1 belongs to B; fall back to A's most populous province (4)");
});
