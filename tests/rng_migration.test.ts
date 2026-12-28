// Part 1 regression: upgrading a legacy (schema v2) save must not change the campaign's random sequence.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { ECON } from "../src/sim";
import { nextRandom } from "../src/core/rng";
import { hashState } from "../src/core/hash";
import { loadMapData } from "../src/mapdata/types";
import { Game } from "../src/app/game";

const loader = { loadJSON: async (p: string) => JSON.parse(readFileSync("web/" + p, "utf8")), loadBinary: async (p: string) => { const b = readFileSync("web/" + p); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; } };
const FIX = readdirSync("tests/fixtures/saves").filter((f) => f.startsWith("v2_"));
const draws = (state: number, n: number) => { const s = { rngState: state }; return Array.from({ length: n }, () => nextRandom(s)); };
const clamp = (x: number, lo: number, hi: number) => (x < lo ? lo : x > hi ? hi : x);

for (const f of FIX) {
  test(`legacy ${f}: campaign RNG state and next outcomes are untouched by the upgrade`, async () => {
    const d = await loadMapData(loader, "data/"), raw = readFileSync("tests/fixtures/saves/" + f, "utf8"), saved = JSON.parse(raw).state;
    const g = new Game(d); g.load(raw);
    assert.equal(g.world.rngState, saved.rngState, "rngState field unchanged");
    assert.deepEqual(draws(g.world.rngState, 20), draws(saved.rngState, 20), "next 20 random numbers identical to the original campaign's");
    assert.equal(g.world.seed, saved.seed);
  });
  test(`legacy ${f}: the first consumer of campaign randomness (next 1 January harvest) reads exactly the saved stream`, async () => {
    const d = await loadMapData(loader, "data/"), raw = readFileSync("tests/fixtures/saves/" + f, "utf8"), saved = JSON.parse(raw).state;
    const g = new Game(d); g.load(raw); const sys = (g as any).econSys, ed = sys.data;
    const next = (Math.floor(saved.tick / 365) + 1) * 365;   // next tick with tick % 365 === 0 (the system acts at the start of that tick)
    g.advance(next - saved.tick);                              // runs ticks saved.tick .. next-1: no annual draw yet
    assert.equal(g.world.rngState, saved.rngState, "nothing consumed the stream before the first harvest draw");
    g.advance(1);                                              // runs tick `next`: the annual draw
    const n = ed.provinceCount, k = ed.clusterCount, total = 3 * (k + n);
    assert.deepEqual(g.world.rngState, (() => { const s = { rngState: saved.rngState }; for (let i = 0; i < total; i++) nextRandom(s); return s.rngState; })(), "exactly 3*(clusters+provinces) draws were consumed, from the saved state");
    const u = draws(saved.rngState, total); let p = 0; const normal = () => (u[p++]! + u[p++]! + u[p++]! - 1.5) / 0.5;
    const regional = Array.from({ length: k }, normal);
    for (let i = 0; i < n; i++) {
      const expect = clamp(1 + ECON.HARVEST_SD_REGION * regional[ed.cluster[i]]! + ECON.HARVEST_SD_LOCAL * normal(), ECON.HARVEST_MIN, ECON.HARVEST_MAX);
      assert.ok(Math.abs(g.world.econ.harvest[i]! - expect) < 1e-6, `province ${i + 1}: harvest ${g.world.econ.harvest[i]} vs expected ${expect}`);
    }
  });
}
test("projection consumes no randomness at all, and is deterministic", async () => {
  const d = await loadMapData(loader, "data/"), g = new Game(d), sys = (g as any).econSys;
  const mk = () => { const w = (g as any).newWorld(610); g.world = w; (g as any).settleNew(); return w; };
  const a = mk(), r0 = a.rngState; sys.project(a, 365 * 300); assert.equal(a.rngState, r0, "projection left the RNG state alone"); assert.equal(a.tick, 365 * 300);
  const b = mk(); sys.project(b, 365 * 300); assert.equal(hashState(a), hashState(b));
  assert.ok(a.econ.harvest.every((h: number) => h === 1), "projection uses mean harvest, not invented random harvests");
});
test("two upgrades of the same legacy save are byte-identical; upgrading is repeatable across Game instances", async () => {
  const d = await loadMapData(loader, "data/");
  for (const f of FIX) { const raw = readFileSync("tests/fixtures/saves/" + f, "utf8"); const a = new Game(d), b = new Game(d); a.load(raw); b.load(raw); a.advance(400); b.advance(400); assert.equal(a.save(), b.save(), f); }
});

// Final review item C: an upgraded legacy campaign must save/load and continue identically to never having saved.
for (const f of FIX) {
  test(`legacy ${f}: after upgrade, save -> load -> continue equals continuing without saving (state hash, 3 years)`, async () => {
    const d = await loadMapData(loader, "data/"), raw = readFileSync("tests/fixtures/saves/" + f, "utf8");
    const a = new Game(d); a.load(raw);
    const b = new Game(d); b.load(a.save());
    assert.equal(hashState(b.world), hashState(a.world), "identical immediately after reload");
    assert.equal(b.world.econ.projected, 1, "projected flag survives save/load");
    a.advance(3 * 365); b.advance(3 * 365);
    assert.equal(hashState(b.world), hashState(a.world), "identical after continuing");
    assert.equal(b.world.rngState, a.world.rngState);
  });
}
