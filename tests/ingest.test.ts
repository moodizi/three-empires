import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("ingest clips to bbox, keeps holes, filters places, handles case-insensitive keys", () => {
  const out = mkdtempSync(join(tmpdir(), "te-"));
  execFileSync("python3", ["tools/ingest_natural_earth.py", "tests/fixtures", out], { stdio: "pipe" });
  const land = JSON.parse(readFileSync(join(out, "land.json"), "utf8"));
  const [lonMin, latMin, lonMax, latMax] = land.bounds;
  const rings = land.items[0].rings;
  assert.equal(rings.length, 2, "outer ring + hole preserved");
  for (const [x, y] of rings[0]) { assert.ok(x >= lonMin && x <= lonMax && y >= latMin && y <= latMax); }
  const places = JSON.parse(readFileSync(join(out, "places.json"), "utf8")).items;
  assert.deepEqual(places.map((p: any) => p.name), ["TestInside"]);
  assert.equal(places[0].ref_only, true);
  const rivers = JSON.parse(readFileSync(join(out, "rivers.json"), "utf8")).items;
  const xs = rivers.flatMap((r: any) => r.pts.map((p: number[]) => p[0]));
  assert.ok(Math.max(...xs) <= lonMax && Math.min(...xs) >= lonMin);
});

test("Europe supplements: duplicates of global lakes/rivers are dropped, distinct ones kept", () => {
  const out = mkdtempSync(join(tmpdir(), "te-"));
  execFileSync("python3", ["tools/ingest_natural_earth.py", "tests/fixtures", out], { stdio: "pipe" });
  const names = (f: string) => JSON.parse(readFileSync(join(out, f), "utf8")).items.map((i: any) => i.name).sort();
  assert.deepEqual(names("lakes.json"), ["Alpha", "Beta"]);       // Alpha(sup) dropped by name, Gamma by containment
  assert.deepEqual(names("rivers.json"), ["TestRiver", "TestRiverNew"]);
  const rep = JSON.parse(readFileSync(join(out, "ingest_report.json"), "utf8"));
  assert.equal(rep.dedupe.lakes_europe_dropped, 2);
  assert.equal(rep.dedupe.rivers_europe_dropped, 1);
  assert.deepEqual(rep.bounds, [-12, 5, 135, 60]);
});
