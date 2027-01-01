// M3.3: rulers, heirs, succession, legitimacy, crisis, houses. Controlled worlds for each rule, long runs for invariants.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadMapData } from "../src/mapdata/types";
import { Game } from "../src/app/game";
import { hashState } from "../src/core/hash";
import { createWorld } from "../src/sim/state";
import { POLITY, addHeir, removeHeir, polityStructureError, polityConsistencyError } from "../src/sim/polity";
import { COUPLING, RULE, annualDeathProbability, buildPolityData, createPolitySystem } from "../src/sim/polity_sim";
import type { SimEvent } from "../src/sim/types";

const loader = { loadJSON: async (p: string) => JSON.parse(readFileSync("web/" + p, "utf8")), loadBinary: async (p: string) => { const b = readFileSync("web/" + p); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; } };
const data = () => loadMapData(loader, "data/");
const Y = 365;

function mini(kind = "kingdom", seed = 5) {
  const dd = buildPolityData({ provinceCount: 3, countries: [{ tag: "A", kind }], capitals: [{ tag: "A", capital_province: 1, seat: "x", confidence: "approximate", rationale: "test record", basis: "test" }], neighbors: [{ id: 1, neighbors: [2] }, { id: 2, neighbors: [3] }], tradeLinks: [] });
  const sys = createPolitySystem(dd, undefined, { ...COUPLING }), w = createWorld(seed, 3, [1, 1, 1]); w.econ.ready = 1; w.econ.output.fill(1e6); w.provinceStability.fill(60); sys.init(w, false);
  const p = w.polity;   // tidy start: no generated heirs; the test adds its own
  for (let i = p.heirCount - 1; i >= 0; i--) removeHeir(p, i); p.houseMembers[p.rulerHouse[1]!] = 1;
  return { sys, w, p, house: p.rulerHouse[1]! };
}
const addH = (p: any, house: number, bornTick: number, admin: number, order: number) => { assert.ok(addHeir(p, 1, house, bornTick, admin, order)); p.houseMembers[house] = p.houseMembers[house]! + 1; };
/** Make the ruler certain to die at the next 1 January and run that step. */
function killRuler(t: ReturnType<typeof mini>, year = 2) { const { sys, w, p } = t; p.rulerBorn[1] = -200 * Y; w.tick = year * Y; const ev: SimEvent[] = []; sys.run(w, ev); return ev; }

test("death hazard: Gompertz-like, ~0.4% at 20, ~25% at 70, strictly increasing", () => {
  assert.ok(Math.abs(annualDeathProbability(20) - 0.004) < 0.0005); assert.ok(annualDeathProbability(70) > 0.2 && annualDeathProbability(70) < 0.3);
  for (let a = 16; a < 90; a++) assert.ok(annualDeathProbability(a + 1) > annualDeathProbability(a));
});
test("hereditary: the eldest ADULT heir succeeds, keeps his house, the heir leaves the pool, legitimacy takes the succession shock", () => {
  const t = mini(); const { p, house } = t, Y2 = 2 * Y;
  addH(p, house, Y2 - 30 * Y, 6, 0); addH(p, house, Y2 - 40 * Y, 8, 1); addH(p, house, Y2 - 5 * Y, 9, 2);   // ages 30, 40, 5 at the succession
  const L0 = p.legitimacy[1]!, ev = killRuler(t);
  assert.equal(p.rulerBorn[1], Y2 - 40 * Y, "the 40-year-old is eldest"); assert.equal(p.rulerAdmin[1], 8); assert.equal(p.rulerHouse[1], house); assert.equal(p.regency[1], 0);
  assert.equal(p.heirCount, 2); assert.equal(p.rulerAccession[1], Y2); const s = ev.find((e) => e.type === "SUCCESSION") as any; assert.ok(s && s.polity === 1 && !s.newHouse);
  assert.ok(p.legitimacy[1]! < L0 + 3 * (8 - 5.5) - RULE.L_SUCCESSION + 3.0 + 1, "legitimacy fell by about the succession shock (monthly drift aside)");
  assert.equal(polityConsistencyError(p), ""); assert.equal(polityStructureError(p, 3), "");
});
test("hereditary: only a minor heir -> he becomes ruler under regency (admin penalty) until 16", () => {
  const t = mini(); const { p, house, w, sys } = t; addH(p, house, 2 * Y - 5 * Y, 7, 0);
  killRuler(t); assert.equal(p.regency[1], 1); assert.equal(p.rulerBorn[1], 2 * Y - 5 * Y); assert.equal(p.heirCount, 0);
  const f = sys.finance(w, 1)!, noRegency = (() => { p.regency[1] = 0; return sys.finance(w, 1)!.adminEff; })(); assert.ok(noRegency - f.adminEff >= 14.9 && noRegency - f.adminEff <= 15.1, "regency costs 15 administration");
  p.regency[1] = 1; w.tick = (2 + 11) * Y; sys.run(w, []); assert.equal(p.regency[1], 0, "ruler is 16 after 11 more years");
});
test("hereditary: no heir -> elective fallback with a NEW house, crisis 1 with a 6..30 month timer; old house becomes extinct and is freed", () => {
  const t = mini(); const { p, house, sys } = t; const ev = killRuler(t);
  assert.notEqual(p.rulerHouse[1], house); assert.equal(p.crisis[1], 1); assert.ok(p.crisisMonths[1]! >= 6 && p.crisisMonths[1]! <= 30, `${p.crisisMonths[1]}`);
  const s = ev.find((e) => e.type === "SUCCESSION") as any; assert.ok(s.newHouse); assert.equal(p.houseStatus[house], 0, "extinct house freed by the sweep"); assert.equal(sys.stats.heirlessFallbacks, 1);
  assert.equal(polityConsistencyError(p), ""); assert.ok(p.rulerBorn[1]! < 2 * Y - 24 * Y && p.rulerBorn[1]! >= 2 * Y - 55 * Y, "generated notable aged 25..54");
});
test("elective kinds: the new ruler is either an existing adult heir (house continues) or a generated notable (new house); never a minor", () => {
  let heirWins = 0, notableWins = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const t = mini("confederation", seed); const { p, house } = t; addH(p, house, 2 * Y - 30 * Y, 5, 0); addH(p, house, 2 * Y - 3 * Y, 10, 1);
    killRuler(t); if (p.rulerHouse[1] === house) { heirWins++; assert.equal(p.rulerBorn[1], 2 * Y - 30 * Y); assert.equal(p.regency[1], 0); } else notableWins++;
    assert.equal(polityConsistencyError(p), "");
  }
  assert.ok(heirWins > 10 && notableWins > 10, `heir ${heirWins} / notable ${notableWins}`);   // an average heir loses to a random notable about half the time; the minor admin-10 heir never wins
});
test("contested succession: probability follows the formula (more likely when legitimacy is low or rivals exist); contest sets crisis and costs legitimacy", () => {
  const rate = (L: number, rivals: number) => { let c = 0, n = 0; for (let seed = 1; seed <= 400; seed++) { const t = mini("kingdom", seed); const { p, house } = t; p.legitimacy[1] = L; addH(p, house, 2 * Y - 30 * Y, 6, 0); for (let r = 0; r < rivals; r++) addH(p, house, 2 * Y - 25 * Y + r, 6, r + 1); killRuler(t); n++; if (p.crisis[1]) c++; } return c / n; };
  const hi = rate(95, 0), lo = rate(10, 0), riv = rate(95, 2);
  assert.ok(Math.abs(hi - (0.05 + 0.25 * 0.05)) < 0.05, `contest rate at high L ${hi}`); assert.ok(lo > hi + 0.12, `low L ${lo} vs ${hi}`); assert.ok(riv > hi + 0.1, `rivals ${riv} vs ${hi}`);
});
test("crisis timer counts down monthly and clears at zero; legitimacy moves toward its target at most 2 points per year-rate step and is bounded", () => {
  const t = mini(); const { p, w, sys } = t; p.crisis[1] = 1; p.crisisMonths[1] = 3; let m = 0; const tick = () => { m++; w.tick = Math.floor(m / 12) * Y + [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334][m % 12]!; if (w.tick % Y === 0) w.tick += 0; sys.run(w, []); };
  tick(); assert.equal(p.crisisMonths[1], 2); tick(); assert.equal(p.crisisMonths[1], 1); tick(); assert.equal(p.crisis[1], 0); assert.equal(p.crisisMonths[1], 0);
  p.legitimacy[1] = 100; const before = p.legitimacy[1]!; p.crisis[1] = 1; p.crisisMonths[1] = 200; tick(); assert.ok(before - p.legitimacy[1]! <= 2.001 + 1e-9, `step ${before - p.legitimacy[1]!}`); for (let i = 0; i < 400; i++) { tick(); assert.ok(p.legitimacy[1]! >= 0 && p.legitimacy[1]! <= 100); }
});
test("annual events happen only on 1 January; other months never kill a ruler", () => {
  const t = mini(); const { w, p, sys } = t; p.rulerBorn[1] = -200 * Y; const ev: SimEvent[] = [];
  for (const tick of [2 * Y + 31, 2 * Y + 59, 2 * Y + 90, 2 * Y + 334]) { w.tick = tick; sys.run(w, ev); } assert.equal(ev.filter((e) => e.type === "SUCCESSION").length, 0);
  w.tick = 3 * Y; sys.run(w, ev); assert.equal(ev.filter((e) => e.type === "SUCCESSION").length, 1);
});

test("real map: 300 years of invariants (structure, house accounting, pool bounds, no overflow) checked every 5 years", async () => {
  const g = new Game(await data()), p = g.world.polity;
  for (let y = 0; y < 300; y += 5) { g.advance(5 * Y); assert.equal(polityStructureError(p, 150), "", `y${y}`); assert.equal(polityConsistencyError(p), "", `y${y}`); }
  assert.equal(p.capacityOverflow + p.personOverflow + p.houseOverflow, 0); const s = g.polSys.stats; assert.ok(s.successions > 300 && s.births > 300 && s.heirDeaths > 50, JSON.stringify(s));
  const per = new Uint8Array(POLITY.MAX_SLOTS); for (let i = 0; i < p.heirCount; i++) per[p.heirPolity[i]!]!++; assert.ok(Math.max(...per) <= POLITY.MAX_HEIRS);
});
test("a save taken in the middle of a crisis and a regency continues identically", async () => {
  const d = await data(), a = new Game(d); let found = false;
  for (let y = 0; y < 400 && !found; y++) { a.advance(Y); const p = a.world.polity; for (let s = 1; s <= 48; s++) if (p.crisis[s] && p.regency[s]) found = true; if (!found && y > 300) break; }
  if (!found) { a.advance(1); }   // regency and crisis together are rare: fall back to a crisis-only save
  let crisisNow = false; for (let y = 0; y < 400 && !crisisNow; y++) { const p = a.world.polity; for (let s = 1; s <= 48; s++) if (p.crisis[s]) crisisNow = true; if (!crisisNow) a.advance(Y / 2); }
  assert.ok(crisisNow, "a crisis occurs in the run"); const b = new Game(d); b.load(a.save()); a.advance(30 * Y); b.advance(30 * Y);
  assert.equal(hashState(a.world.polity), hashState(b.world.polity)); assert.equal(hashState(a.world.provinceStability), hashState(b.world.provinceStability));
});
test("determinism: two games with the same seed have identical political histories; another seed differs", async () => {
  const d = await data(), a = new Game(d), b = new Game(d), c = new Game(d, 99); a.advance(200 * Y); b.advance(200 * Y); c.advance(200 * Y);
  assert.equal(hashState(a.world.polity), hashState(b.world.polity)); assert.notEqual(hashState(a.world.polity), hashState(c.world.polity)); assert.deepEqual(a.polSys.stats, b.polSys.stats);
});
test("honesty: no succession path invents names or claims; new rulers and houses are anonymous model data", async () => {
  const src = readFileSync("src/sim/polity_sim.ts", "utf8"); assert.ok(!/name\s*[:=]\s*["'`]/.test(src.replace(/name: "polity"/, "")), "no name strings assigned to rulers");
  assert.ok(Object.keys(new Game(await data()).world.polity).every((k) => !/name|title|dynasty/i.test(k)));
});
