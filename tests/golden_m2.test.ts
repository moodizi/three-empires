// M3 gate: M2 behaviour is pinned. These digests were computed on the merged M2 code (docs/evidence/m2_golden_baseline.txt, reproduced twice)
// over the fields that exist in schema v3. Any M3 change that alters M2 results (including through the polity coupling at zero) fails here.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadMapData } from "../src/mapdata/types";
import { Game } from "../src/app/game";
import { hashState } from "../src/core/hash";
import { COUPLING_OFF } from "../src/sim/polity_sim";

const loader = { loadJSON: async (p: string) => JSON.parse(readFileSync("web/" + p, "utf8")), loadBinary: async (p: string) => { const b = readFileSync("web/" + p); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; } };
const GOLDEN: [number, string][] = [[0, "b460d4c0"], [1, "990993be"], [10, "2ded93e0"], [100, "70be375b"], [300, "e925e24e"], [900, "b2a994af"]];
test("M2 golden digests (real map, seed 610) at 0, 1, 10, 100, 300 and 900 years", async () => {
  const g = new Game(await loadMapData(loader, "data/"), 610, { coupling: COUPLING_OFF }); let t = 0;   // M3.2: with every coupling constant at 0 the polity system is provably silent toward M2
  for (const [y, h] of GOLDEN) {
    g.advance(y * 365 - t); t = y * 365; const w = g.world;
    assert.equal(hashState({ seed: w.seed, rngState: w.rngState, tick: w.tick, provinceOwner: w.provinceOwner, provinceStability: w.provinceStability, econ: w.econ, trade: w.trade }), h, `year ${y}`);
  }
});
