// M3.0c: polity structures, capacity management, schema v4 migration/validation. No behaviour: M2 results must be untouched (see golden_m2.test.ts).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadMapData } from "../src/mapdata/types";
import { Game } from "../src/app/game";
import { COUPLING_OFF } from "../src/sim/polity_sim";
import { hashState } from "../src/core/hash";
import { serialize, deserialize } from "../src/persist/save";
import { POLITY, SLOT_ALIVE, SLOT_TOMB, emptyPolity, issueSlot, activateStatic, tombstone, isCurrent, addHeir, addHouse, addClaim, removeClaim, polityStructureError } from "../src/sim/polity";

const loader = { loadJSON: async (p: string) => JSON.parse(readFileSync("web/" + p, "utf8")), loadBinary: async (p: string) => { const b = readFileSync("web/" + p); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; } };
const data = () => loadMapData(loader, "data/");
const FIX = ["v3_tick0.json", "v3_year730.json", "v3_year810_closed_edge.json"];
const fx = (f: string) => readFileSync("tests/fixtures/saves/" + f, "utf8");
const M2 = (w: any) => hashState({ seed: w.seed, rngState: w.rngState, tick: w.tick, provinceOwner: w.provinceOwner, provinceStability: w.provinceStability, econ: w.econ, trade: w.trade });
const YEAR = 365;
const blank = async () => { const d = await data(), g = new Game(d); g.world.polity = emptyPolity(g.world.provinceCount); return { d, g, p: g.world.polity }; };

test("v3 fixtures are genuine schema-3 files (no polity block)", () => { for (const f of FIX) { const o = JSON.parse(fx(f)); assert.equal(o.schemaVersion, 3); assert.equal(o.state.polity, undefined); } });

test("v3 -> v4 migration: M2 data, tick and campaign rngState untouched; empty valid polity block", async () => {
  const d = await data();
  for (const f of FIX) {
    const old = JSON.parse(fx(f)).state, g = new Game(d); g.load(fx(f)); const w = g.world;
    const raw = deserialize(fx(f));   // the migration alone yields an empty, valid block
    assert.equal(raw.polity.ready, 0); assert.equal(raw.polity.hwm, 0); assert.equal(polityStructureError(raw.polity, raw.provinceCount), "");
    assert.equal(w.schemaVersion, 4); assert.equal(w.tick, old.tick); assert.equal(w.rngState, old.rngState); assert.deepEqual(Array.from(w.provinceOwner), old.provinceOwner);
    assert.deepEqual(Array.from(w.econ.pop), old.econ.pop); assert.equal(w.polity.ready, 1); assert.equal(w.polity.projected, old.tick > 0 ? 1 : 0);   // the host then generates the political world from the save's own economy
    assert.equal(polityStructureError(w.polity, w.provinceCount), ""); assert.equal(w.polity.stabMod.length, w.provinceCount);
    const again = deserialize(serialize(w)); assert.equal(M2(again), M2(w)); assert.equal(hashState(again.polity), hashState(w.polity));
  }
});

test("migrated v3 tick-0 save continues exactly like a fresh game (M2 digest at 100 years is the golden value)", async () => {
  const d = await data(), g = new Game(d, 610, { coupling: COUPLING_OFF }); g.load(fx("v3_tick0.json")); g.advance(100 * YEAR);
  assert.equal(M2(g.world), "70be375b");
});

test("migrated mid-campaign save: random stream continues identically from the saved rngState", async () => {
  const d = await data(), a = new Game(d), b = new Game(d); a.load(fx("v3_year810_closed_edge.json")); b.load(a.save());
  a.advance(20 * YEAR); b.advance(20 * YEAR); assert.equal(M2(a.world), M2(b.world)); assert.notEqual(a.world.rngState, JSON.parse(fx("v3_year810_closed_edge.json")).state.rngState);
});

test("polity block does not exist in the hash-pinned M2 fields: a populated polity block changes none of them", async () => {
  const d = await data(), a = new Game(d, 610, { coupling: COUPLING_OFF }), b = new Game(d, 610, { coupling: COUPLING_OFF });
  addHouse(b.world.polity, 0, 1); b.world.polity.legitimacy[1] = 60; b.world.polity.corruption[2] = 0.9;
  a.advance(50 * YEAR); b.advance(50 * YEAR); assert.equal(M2(a.world), M2(b.world));
});

test("slots: static activate once, never reused; TRB never tombstones; dynamic issue order and generation", () => {
  const p = emptyPolity(10);
  activateStatic(p, 1); assert.throws(() => activateStatic(p, 1), /already used/); assert.throws(() => activateStatic(p, 50), /not a static/);
  activateStatic(p, POLITY.TRB_SLOT); assert.throws(() => tombstone(p, POLITY.TRB_SLOT, 5), /never collapses/);
  tombstone(p, 1, 100); assert.equal(p.status[1], SLOT_TOMB); assert.throws(() => activateStatic(p, 1), /already used/);
  const a = issueSlot(p, 0, 30 * YEAR), b = issueSlot(p, 0, 30 * YEAR); assert.equal(a, 50); assert.equal(b, 51); assert.equal(p.gen[50], 1);
  assert.ok(isCurrent(p, 50, 1)); tombstone(p, 50, 1000); assert.equal(isCurrent(p, 50, 1), false);
  assert.equal(polityStructureError(p, 10), "");
});

test("slot reuse: only tombstones aged >= 30 years, oldest first (ties lowest slot), bumping gen; overflow degrades without throwing", () => {
  const p = emptyPolity(10), tmin = 30 * YEAR;
  for (let s = POLITY.STATIC_SLOTS + 1; s < POLITY.MAX_SLOTS; s++) assert.equal(issueSlot(p, 0, tmin), s);
  assert.equal(p.hwm, POLITY.MAX_SLOTS - 1);
  assert.equal(issueSlot(p, 5, tmin), 0); assert.equal(p.capacityOverflow, 1);          // all alive: overflow
  tombstone(p, 60, 1000); tombstone(p, 70, 500); tombstone(p, 55, 500);
  assert.equal(issueSlot(p, 500 + tmin - 1, tmin), 0); assert.equal(p.capacityOverflow, 2);   // 1 tick short of the minimum age
  const t = 500 + tmin; assert.equal(issueSlot(p, t, tmin), 55); const g = p.gen[55]; assert.equal(g, 2); assert.equal(issueSlot(p, t, tmin), 70);
  assert.equal(issueSlot(p, t, tmin), 0); assert.equal(p.capacityOverflow, 3);
  assert.equal(polityStructureError(p, 10), "");
});

test("generation wraps at 256 reissues without confusing a stale reference", () => {
  const p = emptyPolity(10); const s = issueSlot(p, 0, 1); let g = p.gen[s]!; while (issueSlot(p, 0, 1)) { /* fill every other dynamic slot so only s can be reissued */ }
  for (let i = 0; i < 300; i++) { tombstone(p, s, i); const n = issueSlot(p, i + 1000, 1); assert.equal(n, s); assert.equal(p.gen[s], (g + 1) & 255); g = p.gen[s]!; }
  assert.equal(isCurrent(p, s, (g + 1) & 255), false);
});

test("heirs: bounded pool, overflow counted not thrown; houses: lowest free id, overflow counted", () => {
  const p = emptyPolity(10); const s = issueSlot(p, 0, 1), h = addHouse(p, 0, s); assert.equal(h, 1);
  for (let i = 0; i < POLITY.MAX_PERSONS; i++) assert.ok(addHeir(p, s, h, 0, 5, i & 255));
  assert.equal(addHeir(p, s, h, 0, 5, 0), false); assert.equal(p.personOverflow, 1);
  assert.match(polityStructureError(p, 10), /more than 3 heirs/);   // the per-polity bound is a checked invariant, the pool bound alone is not enough
  const q = emptyPolity(10); let last = 0; for (let i = 1; i < POLITY.MAX_HOUSES; i++) last = addHouse(q, 0, 0); assert.equal(last, POLITY.MAX_HOUSES - 1); assert.equal(addHouse(q, 0, 0), 0); assert.equal(q.houseOverflow, 1);
});

test("claims: per-holder cap 8 and global cap 1024 evict the weakest by the stated total order; removal preserves order", () => {
  const p = emptyPolity(150); const a = issueSlot(p, 0, 1), b = issueSlot(p, 0, 1);
  for (let i = 0; i < 8; i++) addClaim(p, a, i + 1, 50 + i, i); assert.equal(p.claimCount, 8);
  addClaim(p, a, 20, 99, 9); assert.equal(p.claimCount, 8); assert.equal(p.claimEvictions, 1);
  const prov = Array.from(p.claimProvince.subarray(0, 8)); assert.ok(!prov.includes(1)); assert.ok(prov.includes(20));     // weakest (province 1, strength 50) evicted
  addClaim(p, b, 5, 10, 3); removeClaim(p, 0); assert.equal(p.claimCount, 8); assert.equal(p.claimProvince[0], 3);        // order kept after removing index 0
  assert.equal(polityStructureError(p, 150), "");
  const q = emptyPolity(150); const slots: number[] = []; for (let i = 0; i < 130; i++) slots.push(issueSlot(q, 0, 1));
  for (let i = 0; i < POLITY.MAX_CLAIMS; i++) addClaim(q, slots[i % 130]!, 1 + (i % 150), 30 + (i % 50), i);
  assert.ok(q.claimCount <= POLITY.MAX_CLAIMS); const before = q.claimEvictions; addClaim(q, slots[0]!, 150, 100, 5000); assert.ok(q.claimEvictions >= before); assert.equal(q.claimCount <= POLITY.MAX_CLAIMS, true);
  assert.equal(polityStructureError(q, 150), "");
});

test("populated structures round-trip through save/load exactly (sparse serialisation) and the size stays inside the budget", async () => {
  const { d, g, p } = await blank();
  for (let s = 1; s <= 48; s++) activateStatic(p, s); activateStatic(p, POLITY.TRB_SLOT);
  for (let s = 1; s <= 48; s++) { const h = addHouse(p, 0, s); p.rulerHouse[s] = h; p.rulerAdmin[s] = 1 + (s % 10); p.legitimacy[s] = 40 + s; p.corruption[s] = 0.2; p.taxRate[s] = 0.1; p.balance[s] = -s * 0.5; p.revEMA[s] = s; p.spendEMA[s] = 2 * s; p.capital[s] = s; p.rulerBorn[s] = -9000 - s; p.houseMembers[h] = 1; p.houseRuling[h] = 1; }
  for (let i = 0; i < 40; i++) { addHeir(p, 1 + (i % 48), p.rulerHouse[1 + (i % 48)]!, i, 4, i & 3); }
  for (let i = 0; i < 100; i++) addClaim(p, 1 + (i % 48), 1 + (i * 7) % 150, 55, i);
  p.stabMod[3] = -4.5; p.unrest[3] = 7; p.formMonths[5] = 9; p.ready = 1;
  assert.equal(polityStructureError(p, 150), "");
  const json = serialize(g.world), back = deserialize(json);
  assert.equal(hashState(back.polity), hashState(p)); assert.equal(back.polity.hwm, 49);
  const kb = json.length / 1024; assert.ok(kb <= 60, `typical populated save is ${kb.toFixed(1)} KB (budget 60 KB)`);
  console.log(`# populated typical save: ${kb.toFixed(1)} KB; empty: ${(serialize((await blank()).g.world).length / 1024).toFixed(1)} KB`);
});

test("worst case: every capacity full still serialises under the 250 KB budget and round-trips", async () => {
  const { d, g, p } = await blank();
  for (let s = 1; s <= 49; s++) activateStatic(p, s); for (let s = 50; s < POLITY.MAX_SLOTS; s++) issueSlot(p, 0, 1);
  for (let h = 1; h < POLITY.MAX_HOUSES; h++) addHouse(p, 7, 1);
  for (let s = 1; s < POLITY.MAX_SLOTS; s++) { p.rulerHouse[s] = 1 + (s % 100); p.legitimacy[s] = 12.345678; p.balance[s] = -123456.789; p.revEMA[s] = 99999.5; p.spendEMA[s] = 88888.25; p.rulerBorn[s] = -123456; p.rulerAccession[s] = -100000; }
  for (let s = 1; s < POLITY.MAX_SLOTS && p.heirCount < POLITY.MAX_PERSONS; s++) for (let k = 0; k < POLITY.MAX_HEIRS && p.heirCount < POLITY.MAX_PERSONS; k++) addHeir(p, s, 1, -9999 + k, 9, k);
  for (let i = 0; i < POLITY.MAX_CLAIMS; i++) addClaim(p, 1 + (i % 128), 1 + (i % 150), 33.333, 100000 + i);
  p.stabMod.fill(-7.123456); p.unrest.fill(65535); p.formMonths.fill(255);
  assert.equal(polityStructureError(p, 150), "");
  const json = serialize(g.world), kb = json.length / 1024; assert.ok(kb <= 250, `worst case ${kb.toFixed(1)} KB`);
  assert.equal(hashState(deserialize(json).polity), hashState(p)); console.log(`# worst-case save: ${kb.toFixed(1)} KB`);
});

// ---- validation: each rule has a rejection test (and a mutation check, see docs/evidence/m3_0c_mutation_testing.txt) ----
const base = async () => { const { d, g, p } = await blank(); activateStatic(p, 1); activateStatic(p, 2); const h = addHouse(p, 0, 1); p.rulerHouse[1] = h; addHeir(p, 1, h, 5, 4, 0); addClaim(p, 2, 10, 50, 1); p.legitimacy[1] = 50; return { d, json: serialize(g.world) }; };
const damage = (json: string, f: (p: any, o: any) => void) => { const o = JSON.parse(json); f(o.state.polity, o); return JSON.stringify(o); };
const rejects = async (json: string, f: (p: any, o: any) => void, re: RegExp, why: string) => { assert.throws(() => deserialize(damage(json, f)), re, why); };
test("validation: structural and range rules each reject a damaged polity block", async () => {
  const { d, json } = await base(); assert.doesNotThrow(() => deserialize(json));
  await rejects(json, (_p, o) => delete o.state.polity, /polity block is missing/, "missing block");
  await rejects(json, (p) => (p.hwm = 300), /hwm/, "hwm too big"); await rejects(json, (p) => (p.hwm = 0), /status has 1 entries|status has/, "hwm too small for arrays");
  await rejects(json, (p) => p.status.pop(), /polity\.status has/, "slot array short"); await rejects(json, (p) => (p.status[0] = 1), /slot 0 must stay unused/, "slot 0 used");
  await rejects(json, (p) => (p.status[1] = 5), /status\[1\]/, "bad status"); await rejects(json, (p) => (p.gen[1] = 256), /gen\[1\]/, "gen out of Uint8 (would wrap silently)");
  await rejects(json, (p) => (p.legitimacy[1] = 101), /legitimacy/, "legitimacy>100"); await rejects(json, (p) => (p.legitimacy[1] = null), /legitimacy\[1\]/, "null becomes 0 if converted blindly");
  await rejects(json, (p) => (p.rulerAdmin[1] = 11), /rulerAdmin/, "admin>10"); await rejects(json, (p) => (p.corruption[1] = 1.5), /corruption/, "corruption>1");
  await rejects(json, (p) => (p.capital[1] = 151), /capital 151 beyond map/, "capital off the map"); await rejects(json, (p) => (p.rulerHouse[1] = 9), /not an issued house/, "ruler house not issued");
  await rejects(json, (p) => (p.balance[1] = "x"), /balance\[1\]/, "string balance"); await rejects(json, (p) => (p.heirCount = 2), /heirPolity has 1 entries/, "heirCount disagrees with lists");
  await rejects(json, (p) => (p.heirGen[0] = 9), /stale or invalid polity reference/, "stale heir"); await rejects(json, (p) => (p.heirPolity[0] = 3), /stale or invalid/, "heir of unused slot");
  await rejects(json, (p) => (p.heirHouse[0] = 9), /not an issued house/, "heir house not issued"); await rejects(json, (p) => (p.heirAdmin[0] = 11), /heirAdmin/, "heir admin>10");
  await rejects(json, (p) => (p.claimHolderGen[0] = 7), /stale or invalid holder/, "stale claim holder"); await rejects(json, (p) => (p.claimProvince[0] = 151), /province 151 not on the map/, "claim province off map");
  await rejects(json, (p) => (p.claimStrength[0] = 101), /claimStrength/, "claim strength>100"); await rejects(json, (p) => (p.claimCount = 1025), /claimCount/, "claimCount > capacity");
  await rejects(json, (p) => (p.houseHwm = 600), /houseHwm/, "houseHwm too big"); await rejects(json, (p) => (p.houseStatus[0] = 1), /house 0 must stay unused/, "house 0 used");
  await rejects(json, (p) => p.stabMod.pop(), /stabMod has 149/, "province array short"); await rejects(json, (p) => (p.stabMod[0] = -26), /stabMod\[0\]/, "stabMod below bound");
  await rejects(json, (p) => (p.unrest[0] = 70000), /unrest/, "unrest over Uint16"); await rejects(json, (p) => (p.formMonths[0] = 256), /formMonths/, "formMonths over Uint8");
  await rejects(json, (p) => (p.capacityOverflow = -1), /capacityOverflow/, "negative counter"); await rejects(json, (p) => (p.personOverflow = 1.5), /personOverflow/, "fractional counter");
  await rejects(json, (p) => (p.ready = 2), /ready/, "ready flag");
  // too many heirs for one polity (pool bound alone would allow it)
  await rejects(json, (p) => { p.heirCount = 4; for (const k of ["heirPolity", "heirGen", "heirHouse", "heirBorn", "heirAdmin", "heirOrder"]) for (let i = 0; i < 3; i++) p[k].push(p[k][0]); }, /more than 3 heirs/, "4 heirs");
  // TRB tombstone
  await rejects(json, (p) => { p.hwm = 49; for (const k of ["status", "gen", "collapsedTick", "capital", "rulerBorn", "rulerAccession", "rulerAdmin", "rulerHouse", "regency", "crisis", "crisisMonths", "legitimacy", "corruption", "taxRate", "balance", "revEMA", "spendEMA", "writtenOff", "phi", "arrears"]) while (p[k].length < 50) p[k].push(0); p.status[49] = 2; }, /TRB commons cannot be a tombstone/, "TRB tombstone");
  // map consistency (Game.load): a static slot beyond the map's polity count
  const slotCount = d.countries.length - 1;   // a map with one polity fewer than the save's slots allow
  const small = new Game(d); small.data.countries.pop();
  assert.throws(() => small.load(damage(json, (p) => { p.hwm = slotCount + 1; for (const k of ["status", "gen", "collapsedTick", "capital", "rulerBorn", "rulerAccession", "rulerAdmin", "rulerHouse", "regency", "crisis", "crisisMonths", "legitimacy", "corruption", "taxRate", "balance", "revEMA", "spendEMA", "writtenOff", "phi", "arrears"]) while (p[k].length < slotCount + 2) p[k].push(0); p.status[slotCount + 1] = 1; p.gen[slotCount + 1] = 1; })), /static polity slot/);
});

test("a rejected polity block leaves the running game untouched", async () => {
  const { d, json } = await base(); const g = new Game(d); g.advance(400); const before = M2(g.world), tick = g.world.tick;
  assert.throws(() => g.load(damage(json, (p) => (p.legitimacy[1] = 500)))); assert.equal(g.world.tick, tick); assert.equal(M2(g.world), before);
});

test("alive slots in a valid state are marked SLOT_ALIVE; constant sanity", () => { const p = emptyPolity(1); activateStatic(p, 3); assert.equal(p.status[3], SLOT_ALIVE); assert.equal(POLITY.STATIC_SLOTS + 1 + 206, POLITY.MAX_SLOTS); assert.ok(150 * POLITY.MAX_HEIRS < POLITY.MAX_PERSONS); });
