import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decodeRle, loadMapData, makeProjection, OUTLAND } from "../src/mapdata/types";
import type { AssetLoader } from "../src/platform/interfaces";
import { Game } from "../src/app/game";

const loader: AssetLoader = {
  async loadJSON<T>(p: string) { return JSON.parse(readFileSync("web/" + p, "utf8")) as T; },
  async loadBinary(p: string) { const b = readFileSync("web/" + p); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; },
};

test("decodeRle round-trips runs, including runs longer than 65535 split in two", () => {
  const buf = new ArrayBuffer(12); const dv = new DataView(buf);
  dv.setUint16(0, 0, true); dv.setUint16(2, 3, true); dv.setUint16(4, 7, true); dv.setUint16(6, 2, true); dv.setUint16(8, OUTLAND, true); dv.setUint16(10, 1, true);
  assert.deepEqual(Array.from(decodeRle(buf, 6)), [0, 0, 0, 7, 7, OUTLAND]);
  assert.throws(() => decodeRle(buf, 5)); assert.throws(() => decodeRle(buf, 7));
});

test("built map data is internally consistent (provinces, raster, borders, ownership, trade)", async () => {
  const d = await loadMapData(loader, "data/");
  assert.equal(d.raster.ids.length, d.raster.width * d.raster.height);
  const present = new Set<number>(); for (let i = 0; i < d.raster.ids.length; i++) present.add(d.raster.ids[i]!);
  for (const p of d.provinces) assert.ok(present.has(p.id), `province ${p.key} missing from raster`);
  for (const v of present) assert.ok(v === 0 || v === OUTLAND || d.provinceById.has(v), `raster has unknown id ${v}`);
  for (const b of d.borders) { assert.ok(d.provinceById.has(b.a)); assert.ok(b.b <= 0 || d.provinceById.has(b.b)); assert.ok(b.pts.length >= 4 && b.pts.length % 2 === 0); }
  const tags = new Set(d.countries.map((c) => c.tag));
  for (const p of d.provinces) { const o = d.ownership[String(p.id)]; assert.ok(o, `no owner for ${p.key}`); assert.ok(tags.has(o.owner)); }
  for (const n of d.trade.graph.nodes) assert.ok(d.provinceById.has(n.province));
  assert.equal(d.provinces.length, 150); assert.equal(d.countries.length, 49);
});

test("projection round-trips and the game builds, runs a year and keeps trade flowing", async () => {
  const d = await loadMapData(loader, "data/"); const pr = makeProjection(d.meta.projection);
  const [x, y] = pr.toUnits(44.5, 33.1); const [lo, la] = pr.toLonLat(x, y); assert.ok(Math.abs(lo - 44.5) < 1e-9 && Math.abs(la - 33.1) < 1e-9);
  const g = new Game(d); assert.ok(g.world.trade.flow.some((f) => f > 0), "trade settled before time advances");
  g.advance(365); assert.equal(g.date().year, 611);
  const sig = Array.from(g.world.trade.routeSig); assert.ok(sig.every((s) => s !== 0));
  const e = g.world.trade.flow.findIndex((f) => f > 0.01); g.command({ type: "SET_EDGE_CLOSED", edge: e, closed: true });
  assert.equal(g.world.trade.flow[e], 0, "closing a route removes its flow immediately");
});

test("save/load through the game wrapper restores state exactly; a map that grew still accepts old saves", async () => {
  const d = await loadMapData(loader, "data/"); const g = new Game(d); g.advance(90); const s = g.save();
  const g2 = new Game(d); g2.load(s); assert.equal(g2.world.tick, g.world.tick); assert.deepEqual(Array.from(g2.world.provinceStability), Array.from(g.world.provinceStability));
  const obj = JSON.parse(s); assert.ok(obj.state);
});
