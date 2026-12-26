import test from "node:test";
import assert from "node:assert/strict";
import { createWorld, run, step } from "../src/sim";
import { hashState } from "../src/core/hash";
import { serialize, deserialize } from "../src/persist/save";
import { dateFromTick, tickFromYear } from "../src/core/calendar";

const N = 150;
const mk = (seed: number) => createWorld(seed, N, Array.from({ length: N }, (_, i) => (i % 7) + 1));

test("same seed => identical state hash after 2000 ticks", () => {
  const a = mk(42), b = mk(42);
  run(a, 2000); run(b, 2000);
  assert.equal(hashState(a), hashState(b));
});
test("different seed => different state", () => {
  const a = mk(1), b = mk(2);
  run(a, 500); run(b, 500);
  assert.notEqual(hashState(a), hashState(b));
});
test("save mid-run, load, continue => identical to uninterrupted run", () => {
  const a = mk(7); run(a, 700);
  const b = deserialize(serialize(a));
  assert.equal(hashState(a), hashState(b));
  run(a, 700); run(b, 700);
  assert.equal(hashState(a), hashState(b));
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
test("stability stays within bounds", () => {
  const w = mk(5); run(w, 3000);
  for (const v of w.provinceStability) assert.ok(v >= 0 && v <= 100);
});
test("scales: 5000 provinces x 365 ticks runs (no hard limit)", () => {
  const w = createWorld(1, 5000); const t = process.hrtime.bigint();
  run(w, 365);
  const ms = Number(process.hrtime.bigint() - t) / 1e6;
  console.log(`  5000 provinces x 365 ticks: ${ms.toFixed(0)} ms`);
  assert.ok(ms < 5000);
});

import { growWorld } from "../src/sim";
test("map can grow past 150 provinces: old ids untouched, new ids default, sim and saves keep working", () => {
  const w = mk(11); run(w, 100);
  const ownerBefore = Array.from(w.provinceOwner), stabBefore = Array.from(w.provinceStability);
  growWorld(w, 400);
  assert.equal(w.provinceCount, 400);
  assert.deepEqual(Array.from(w.provinceOwner.slice(0, N)), ownerBefore);
  assert.deepEqual(Array.from(w.provinceStability.slice(0, N)), stabBefore);
  assert.equal(w.provinceOwner[399], 0);
  run(w, 100);
  const r = deserialize(serialize(w));
  assert.equal(hashState(r), hashState(w));
  assert.throws(() => growWorld(w, 10));
});
