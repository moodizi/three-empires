import test from "node:test";
import assert from "node:assert/strict";
import { createWorld, run, step } from "../src/sim";
import { synthWorld } from "./helpers";
import { hashState } from "../src/core/hash";
import { serialize, deserialize } from "../src/persist/save";
import { dateFromTick, tickFromYear } from "../src/core/calendar";

const N = 150;
const mk = (seed: number) => createWorld(seed, N, Array.from({ length: N }, (_, i) => (i % 7) + 1));
const mkE = (seed: number) => synthWorld(N, seed);

test("same seed => identical state hash after 2000 ticks", () => {
  const a = mkE(42), b = mkE(42);
  run(a.w, 2000, [a.sys]); run(b.w, 2000, [b.sys]);
  assert.equal(hashState(a.w), hashState(b.w));
});
test("different seed => different state", () => {
  const a = mkE(1), b = mkE(2);
  run(a.w, 800, [a.sys]); run(b.w, 800, [b.sys]);
  assert.notEqual(hashState(a.w), hashState(b.w));
});
test("save mid-run, load, continue => identical to uninterrupted run", () => {
  const a = mkE(7); run(a.w, 700, [a.sys]);
  const b = deserialize(serialize(a.w));
  assert.equal(hashState(a.w), hashState(b));
  run(a.w, 700, [a.sys]); run(b, 700, [a.sys]);
  assert.equal(hashState(a.w), hashState(b));
});
test("commands change ownership and emit events", () => {
  const w = mk(3);
  const ev = step(w, [{ type: "SET_OWNER", province: 10, owner: 99 }]);
  assert.equal(w.provinceOwner[10], 99);
  assert.equal(ev.length, 1);
  assert.equal(step(w, [{ type: "SET_OWNER", province: 10, owner: 99 }]).length, 0);
  assert.equal(step(w, [{ type: "SET_OWNER", province: 9999, owner: 1 }]).length, 0);
});
test("calendar: tick 0 is 1 Jan 610; year boundaries", () => {
  assert.deepEqual(dateFromTick(0), { year: 610, month: 1, day: 1 });
  assert.deepEqual(dateFromTick(364), { year: 610, month: 12, day: 31 });
  assert.deepEqual(dateFromTick(365), { year: 611, month: 1, day: 1 });
  assert.equal(dateFromTick(tickFromYear(1500)).year, 1500);
});
test("scales: 5000 provinces x 365 ticks runs (no hard limit)", () => {
  const { w, sys } = synthWorld(5000, 1); const t = process.hrtime.bigint();
  run(w, 365, [sys]);
  const ms = Number(process.hrtime.bigint() - t) / 1e6;
  console.log(`  5000 provinces (economy) x 365 ticks: ${ms.toFixed(0)} ms`);
  assert.ok(ms < 5000);
});

import { growWorld } from "../src/sim";
test("map can grow past 150 provinces: old ids untouched, new ids default, sim and saves keep working", () => {
  const { w, sys } = mkE(11); run(w, 100, [sys]);
  const ownerBefore = Array.from(w.provinceOwner), stabBefore = Array.from(w.provinceStability);
  growWorld(w, 400);
  assert.equal(w.provinceCount, 400);
  assert.deepEqual(Array.from(w.provinceOwner.slice(0, N)), ownerBefore);
  assert.deepEqual(Array.from(w.provinceStability.slice(0, N)), stabBefore);
  assert.equal(w.provinceOwner[399], 0);
  assert.equal(w.econ.pop.length, 400); assert.equal(w.econ.pop[399], 0);
  const r = deserialize(serialize(w));
  assert.equal(hashState(r), hashState(w));
  assert.throws(() => growWorld(w, 10));
});
