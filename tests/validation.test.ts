// Parts 2 and 3: save validation (model invariants) and economic input validation. Every case is built from a real valid save/dataset and then damaged in one way.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { buildEconData, ECON, ECON_LIMITS, econInvariantError } from "../src/sim";
import { deserialize } from "../src/persist/save";
import { loadMapData } from "../src/mapdata/types";
import { Game } from "../src/app/game";
import { hashState } from "../src/core/hash";

const loader = { loadJSON: async (p: string) => JSON.parse(readFileSync("web/" + p, "utf8")), loadBinary: async (p: string) => { const b = readFileSync("web/" + p); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; } };
const DATA = loadMapData(loader, "data/");

// ============================ Part 2: saves ============================
async function baseSave(): Promise<{ g: Game; json: string }> { const g = new Game(await DATA); g.advance(400); return { g, json: g.save() }; }
/** Damage a valid save through a callback on the parsed object; `raw` post-processes the JSON text (for values JSON.stringify cannot write). */
const damage = (json: string, f: (o: any) => void, raw?: (t: string) => string) => { const o = JSON.parse(json); f(o); const t = JSON.stringify(o); return raw ? raw(t) : t; };
const rejects = (json: string, re: RegExp, msg: string) => assert.throws(() => deserialize(json), re, msg);

test("valid saves still load: a fresh v3 save, and every genuine v2 fixture", async () => {
  const { json } = await baseSave(); const w = deserialize(json); assert.equal(w.schemaVersion, 4); assert.equal(econInvariantError(w), null);
  for (const f of readdirSync("tests/fixtures/saves").filter((x) => x.startsWith("v2_"))) assert.doesNotThrow(() => deserialize(readFileSync("tests/fixtures/saves/" + f, "utf8")), f);
});
test("the model's own limits hold for every state a simulation reaches (no false rejection of legitimate saves)", async () => {
  const g = new Game(await DATA);
  for (let y = 0; y < 900; y++) { g.advance(365); if (y % 3 === 0) assert.equal(econInvariantError(g.world), null, `year ${610 + y}`); }
  assert.equal(ECON_LIMITS.RATIO_MAX, ECON.HARVEST_MAX / ECON.LABOUR_SHARE);
});
test("harvest outside the model's 0.4..1.35 range is rejected", async () => {
  const { json } = await baseSave();
  rejects(damage(json, (o) => (o.state.econ.harvest[3] = -0.2)), /harvest/, "negative"); rejects(damage(json, (o) => (o.state.econ.harvest[3] = 1.36)), /harvest/, "above 1.35");
  rejects(damage(json, (o) => (o.state.econ.harvest[3] = 0.39)), /harvest/, "below 0.4"); rejects(damage(json, (o) => (o.state.econ.harvest[3] = 0)), /harvest/, "zero");
  assert.doesNotThrow(() => deserialize(damage(json, (o) => { o.state.econ.harvest[3] = 1.35; o.state.econ.harvest[4] = 0.4; })), "the exact limits are valid");
});
test("food ratio: negative and implausibly large values are rejected (max is HARVEST_MAX / LABOUR_SHARE = 2.25)", async () => {
  const { json } = await baseSave();
  rejects(damage(json, (o) => (o.state.econ.foodRatio[0] = -0.01)), /foodRatio/, "negative"); rejects(damage(json, (o) => (o.state.econ.foodRatio[0] = 2.3)), /foodRatio/, "just above the model maximum");
  rejects(damage(json, (o) => (o.state.econ.foodRatio[0] = 1e6)), /foodRatio/, "huge"); assert.doesNotThrow(() => deserialize(damage(json, (o) => (o.state.econ.foodRatio[0] = 2.25))));
});
test("ready and projected flags must be exactly 0 or 1, and projected requires an initialised economy", async () => {
  const { json } = await baseSave();
  for (const bad of [2, -1, 0.5, true, "1", null]) { rejects(damage(json, (o) => (o.state.econ.ready = bad)), /ready/, `ready=${bad}`); rejects(damage(json, (o) => (o.state.econ.projected = bad)), /projected/, `projected=${bad}`); }
  rejects(damage(json, (o) => { o.state.econ.ready = 0; o.state.econ.projected = 1; for (const k of ["pop", "stock"]) o.state.econ[k].fill(0); }), /projected is set/, "projected without ready");
  rejects(damage(json, (o) => (o.state.econ.ready = 0)), /uninitialised economy/, "population present although ready=0");
});
test("population: negative, below the floor, and impossible sizes are rejected", async () => {
  const { json, g } = await baseSave(); const ed = (g as any).econSys.data, i = 20;
  rejects(damage(json, (o) => (o.state.econ.pop[i] = -1)), /negative population/, "negative"); rejects(damage(json, (o) => (o.state.econ.pop[i] = 50)), /below the floor/, "below POP_FLOOR");
  const k0max = (ed.capFarm[i] + ed.capPastoral[i] + ed.capMarine[i]) * 1.25, huge = ECON_LIMITS.POP_CEIL_FACTOR * ECON.HARVEST_MAX * k0max * 1.01;
  assert.throws(() => new Game(ed && (g as any).data).load(damage(json, (o) => (o.state.econ.pop[i] = huge))), /exceeds what its land can feed/, "more people than the land can feed");
});
test("food stock: negative, non-numeric and beyond-granary values are rejected", async () => {
  const { json } = await baseSave();
  rejects(damage(json, (o) => (o.state.econ.stock[2] = -5)), /negative food stock/, "negative"); rejects(damage(json, (o) => (o.state.econ.stock[2] = 1e12)), /granary cap/, "over the granary cap");
  rejects(damage(json, (o) => (o.state.econ.stock[2] = "lots")), /stock\[2\]/, "string");
});
test("NaN, Infinity, null and strings are rejected in every economic array", async () => {
  const { json } = await baseSave();
  for (const k of ["pop", "dev", "stock", "harvest", "foodRatio", "output", "surplus", "stabTarget"]) {
    rejects(damage(json, (o) => (o.state.econ[k][1] = "__INF__"), (t) => t.replace('"__INF__"', "1e999")), new RegExp(k), `${k}=Infinity`);
    rejects(damage(json, (o) => (o.state.econ[k][1] = "__INF__"), (t) => t.replace('"__INF__"', "-1e999")), new RegExp(k), `${k}=-Infinity`);
    rejects(damage(json, (o) => (o.state.econ[k][1] = null)), new RegExp(k), `${k}=null`); rejects(damage(json, (o) => (o.state.econ[k][1] = "NaN")), new RegExp(k), `${k}="NaN"`);
  }
  rejects(damage(json, (o) => (o.state.provinceStability[0] = null)), /provinceStability/, "stability null");
});
test("development and stability ranges", async () => {
  const { json } = await baseSave();
  rejects(damage(json, (o) => (o.state.econ.dev[0] = 100.5)), /dev|development/, "dev>100"); rejects(damage(json, (o) => (o.state.econ.dev[0] = -1)), /dev|development/, "dev<0");
  rejects(damage(json, (o) => (o.state.provinceStability[0] = 101)), /provinceStability/, "stability>100"); rejects(damage(json, (o) => (o.state.econ.output[0] = -3)), /output/, "negative output");
  rejects(damage(json, (o) => (o.state.econ.stabTarget[0] = 200)), /stabTarget/, "stabTarget>100");
});
test("missing fields: econ block, flags, arrays, provinceCount, trade block", async () => {
  const { json } = await baseSave();
  rejects(damage(json, (o) => delete o.state.econ), /econ block is missing/, "no econ"); rejects(damage(json, (o) => delete o.state.econ.ready), /ready/, "no ready"); rejects(damage(json, (o) => delete o.state.econ.projected), /projected/, "no projected");
  for (const k of ["pop", "dev", "stock", "harvest", "foodRatio", "output", "surplus", "stabTarget"]) rejects(damage(json, (o) => delete o.state.econ[k]), new RegExp(`econ\\.${k} is missing`), `no ${k}`);
  rejects(damage(json, (o) => delete o.state.provinceCount), /provinceCount/, "no provinceCount"); rejects(damage(json, (o) => delete o.state.trade), /trade block/, "no trade"); rejects(damage(json, (o) => delete o.state.provinceStability), /provinceStability/, "no stability");
  rejects(damage(json, (o) => delete o.state.rngState), /rngState/, "no rngState"); rejects(damage(json, (o) => delete o.state.tick), /tick/, "no tick");
});
test("incorrect array lengths are rejected (economy, stability, owners, trade)", async () => {
  const { json } = await baseSave();
  for (const k of ["pop", "dev", "stock", "harvest", "foodRatio", "output", "surplus", "stabTarget"]) { rejects(damage(json, (o) => o.state.econ[k].pop()), /entries, expected/, `${k} short`); rejects(damage(json, (o) => o.state.econ[k].push(1)), /entries, expected/, `${k} long`); }
  rejects(damage(json, (o) => o.state.provinceStability.pop()), /provinceStability/, "stability short"); rejects(damage(json, (o) => o.state.provinceOwner.push(0)), /provinceOwner/, "owners long");
  rejects(damage(json, (o) => o.state.trade.flow.pop()), /trade\.flow/, "trade flow short"); rejects(damage(json, (o) => (o.state.provinceCount = 151)), /entries, expected/, "provinceCount disagrees with arrays");
});
test("inconsistent province / economic records are rejected when loaded against the map", async () => {
  const { json, g } = await baseSave(); const d = (g as any).data;
  assert.throws(() => new Game(d).load(damage(json, (o) => (o.state.provinceOwner[5] = 500))), /owned by polity 500/, "owner is not a polity");
  assert.throws(() => new Game(d).load(damage(json, (o) => { o.state.provinceCount = 151; for (const k of ["provinceOwner", "provinceStability"]) o.state[k].push(0); for (const k of ["pop", "dev", "stock", "foodRatio", "output", "surplus", "stabTarget"]) o.state.econ[k].push(0); o.state.econ.harvest.push(1); for (const k of ["stabMod", "unrest", "formMonths"]) o.state.polity[k].push(0); })), /more provinces than the loaded map/);
  const e = new Game(d); const ed = (e as any).econSys.data; ed.capFarm[7] = ed.capPastoral[7] = ed.capMarine[7] = 0;   // a map whose data gives province 8 no land
  assert.throws(() => e.load(json), /no food capacity in the economic data/, "population in a province without capacity");
  const before = new Game(d); const tick = before.world.tick; assert.throws(() => before.load(damage(json, (o) => (o.state.econ.pop[0] = -1)))); assert.equal(before.world.tick, tick, "a rejected save leaves the running game untouched");
});
test("structural damage: wrong format, newer schema, rngState/tick/seed out of range", async () => {
  const { json } = await baseSave();
  assert.throws(() => deserialize(JSON.stringify({ format: "nope" })), /Not a Three Empires save/); assert.throws(() => deserialize(damage(json, (o) => (o.schemaVersion = 99))), /newer version/);
  rejects(damage(json, (o) => (o.state.rngState = -1)), /rngState/, "rng<0"); rejects(damage(json, (o) => (o.state.rngState = 2 ** 32)), /rngState/, "rng too big"); rejects(damage(json, (o) => (o.state.tick = 1.5)), /tick/, "fractional tick");
  rejects(damage(json, (o) => (o.state.provinceOwner[0] = 1.5)), /provinceOwner/, "fractional owner"); rejects(damage(json, (o) => (o.state.trade.closed[0] = 2)), /trade\.closed/, "closed flag 2");
});

// ============================ Part 3: economic input ============================
const prov = (id: number, extra: object = {}) => ({ id, pop0: 1000, dev0: 40, capFarm: 5000, capPastoral: 0, capMarine: 0, capMaterials: 10, cluster: 0, ...extra });
const ok3 = () => ({ provinceCount: 3, provinces: [prov(1), prov(2), prov(3)], neighbors: [{ id: 1, neighbors: [2] }, { id: 2, neighbors: [1, 3] }, { id: 3, neighbors: [2] }] });
const bad = (mut: (i: any) => void, re: RegExp, msg: string) => { const i = ok3(); mut(i); assert.throws(() => buildEconData(i as any), re, msg); };

test("buildEconData: a valid dataset builds, with symmetric CSR adjacency", () => {
  const d = buildEconData(ok3()); assert.equal(d.provinceCount, 3); assert.deepEqual(Array.from(d.adjOffset), [0, 1, 3, 4]); assert.deepEqual(Array.from(d.adj), [1, 0, 2, 1]);
});
test("buildEconData: province ids must be valid integers in range", () => {
  for (const id of [0, -1, 4, 1.5, NaN, Infinity]) bad((i) => (i.provinces[2] = prov(id)), /invalid province id/, `id ${id}`);
});
test("buildEconData: duplicate province ids are rejected, and the message names the id", () => { bad((i) => (i.provinces[2] = prov(2)), /duplicate economic record for province 2/, "duplicate"); });
test("buildEconData: missing / incomplete datasets are rejected, naming the missing provinces", () => {
  bad((i) => i.provinces.pop(), /1 province\(s\) have no economic record: 3/, "3 missing"); bad((i) => (i.provinces = []), /3 province\(s\) have no economic record: 1, 2, 3/, "all missing");
  bad((i) => (i.provinceCount = 4), /no economic record: 4/, "provinceCount larger than the data"); bad((i) => (i.provinceCount = 0), /provinceCount/, "zero provinces"); bad((i) => (i.provinceCount = 70000), /provinceCount/, "over Uint16");
});
test("buildEconData: cluster ids must be integers that fit Int16 (never silently wrapped)", () => {
  for (const c of [-1, 1.5, NaN, 32768, 40000, 65536, 70000]) bad((i) => (i.provinces[0] = prov(1, { cluster: c })), /cluster .* must be an integer 0\.\.32767/, `cluster ${c}`);
  const d = buildEconData((() => { const i = ok3(); i.provinces[0] = prov(1, { cluster: 32767 }); return i; })()); assert.equal(d.cluster[0], 32767); assert.equal(d.clusterCount, 32768);
  assert.equal(buildEconData(ok3()).clusterCount, 1);
});
test("buildEconData: neighbour references must be valid, unique, non-self and symmetric", () => {
  for (const nb of [0, 4, 99, -2, 1.5, NaN]) bad((i) => i.neighbors[1].neighbors.push(nb), /which is not a province/, `neighbour ${nb}`);
  bad((i) => i.neighbors[0].neighbors.push(1), /lists itself/, "self"); bad((i) => i.neighbors[1].neighbors.push(1), /lists neighbour 1 twice/, "duplicate in list");
  bad((i) => i.neighbors.push({ id: 9, neighbors: [] }), /unknown province 9/, "record for unknown province"); bad((i) => i.neighbors.push({ id: 2, neighbors: [] }), /duplicate neighbour record for province 2/, "duplicate record");
  bad((i) => (i.neighbors[2].neighbors = []), /province 2 lists 3 as a neighbour but 3 does not list 2/, "asymmetric (dropped relationship)");
  assert.doesNotThrow(() => buildEconData({ ...ok3(), neighbors: [] }), "provinces with no neighbours (islands) are legitimate");
});
test("buildEconData: value errors name the province and field", () => {
  bad((i) => (i.provinces[1] = prov(2, { capFarm: -1 })), /province 2: capFarm must be a finite number >= 0/, "negative cap"); bad((i) => (i.provinces[1] = prov(2, { pop0: NaN })), /province 2: pop0/, "NaN pop");
  bad((i) => (i.provinces[1] = prov(2, { dev0: 101 })), /province 2: dev0 101 is above 100/, "dev0"); bad((i) => (i.provinces[1] = prov(2, { capFarm: 0 })), /population 1000 without any food capacity/, "pop without land");
});
test("real dataset: builds, and every province gets exactly the record for its id (independent of row order), with the map's adjacency", async () => {
  const d = await DATA, econ = JSON.parse(readFileSync("web/data/econ.json", "utf8")), f = econ.fields as string[], col = (n: string) => f.indexOf(n);
  assert.equal(econ.provinces.length, 150); const g = new Game(d), ed = (g as any).econSys.data;
  assert.equal(ed.provinceCount, 150);
  for (const row of econ.provinces as number[][]) {
    const i = row[col("id")]! - 1;
    assert.deepEqual([ed.pop0[i], ed.dev0[i], ed.capFarm[i], ed.capPastoral[i], ed.capMarine[i], ed.capMaterials[i], ed.cluster[i]].map((x) => +x), [row[col("pop0")], row[col("dev0")], row[col("capFarm")], row[col("capPastoral")], row[col("capMarine")], row[col("capMaterials")], row[col("cluster")]], `province ${i + 1}`);
  }
  const rows = (econ.provinces as number[][]).map((r) => ({ id: r[col("id")]!, pop0: r[col("pop0")]!, dev0: r[col("dev0")]!, capFarm: r[col("capFarm")]!, capPastoral: r[col("capPastoral")]!, capMarine: r[col("capMarine")]!, capMaterials: r[col("capMaterials")]!, cluster: r[col("cluster")]! }));
  const nbs = d.provinces.map((p) => ({ id: p.id, neighbors: Object.keys(p.neighbors).map(Number) }));
  const shuffled = buildEconData({ provinceCount: 150, provinces: [...rows].reverse(), neighbors: [...nbs].reverse() });
  assert.deepEqual(Array.from(shuffled.pop0), Array.from(ed.pop0)); assert.deepEqual(Array.from(shuffled.adj), Array.from(ed.adj)); assert.deepEqual(Array.from(shuffled.adjOffset), Array.from(ed.adjOffset)); assert.deepEqual(Array.from(shuffled.cluster), Array.from(ed.cluster));
  for (const p of d.provinces) { const i = p.id - 1, got = Array.from(ed.adj.slice(ed.adjOffset[i], ed.adjOffset[i + 1])).map((x: number) => x + 1).sort((a: number, b: number) => a - b); assert.deepEqual(got, Object.keys(p.neighbors).map(Number).sort((a, b) => a - b), `adjacency of ${p.id}`); }
  for (let i = 0; i < 150; i++) assert.ok(ed.pop0[i] > 0 && ed.capFarm[i] + ed.capPastoral[i] + ed.capMarine[i] > 0, `province ${i + 1} has data`);
  assert.throws(() => buildEconData({ provinceCount: 150, provinces: rows.slice(0, 149), neighbors: nbs }), /no economic record: 150/, "incomplete real dataset");
  assert.throws(() => buildEconData({ provinceCount: 150, provinces: [...rows.slice(0, 149), { ...rows[0]! }], neighbors: nbs }), /duplicate economic record for province 1/, "duplicate in real dataset");
  assert.equal(ed.clusterCount, 16);
});

// ============================ trade.routeSig (final review correction) ============================
// routeSig is one signature PER TRADE DEMAND (5 in the real data; 138 edges), so its length is checked against the demand count in Game.load,
// and deserialize checks type/range. 0 entries is legitimate (trade system not yet run, e.g. a migrated v1 save).
test("routeSig: real saves carry one signature per demand (not per edge)", async () => {
  const { g, json } = await baseSave(); const o = JSON.parse(json);
  assert.equal(o.state.trade.routeSig.length, g.demands.length); assert.notEqual(g.demands.length, g.graph.edgeCount, "demand count and edge count differ, so the check must use demands");
});
test("routeSig: shorter and longer arrays are rejected by Game.load", async () => {
  const { json } = await baseSave(), d = await DATA, n = JSON.parse(json).state.trade.routeSig.length;
  for (const [label, f] of [["one short", (o: any) => o.state.trade.routeSig.pop()], ["one long", (o: any) => o.state.trade.routeSig.push(1)], ["edgeCount long", (o: any) => (o.state.trade.routeSig = new Array(o.state.trade.edgeCount).fill(1))], ["much longer", (o: any) => (o.state.trade.routeSig = new Array(n + 100).fill(7))]] as const) {
    const g = new Game(d); assert.throws(() => g.load(damage(json, f)), /different trade network|route signatures/, label);
  }
});
test("routeSig: empty is accepted (migrated v1 / trade not yet run) and the world then settles to the right length", async () => {
  const { json } = await baseSave(), d = await DATA, g = new Game(d);
  g.load(damage(json, (o) => (o.state.trade.routeSig = []))); assert.equal(g.world.trade.routeSig.length, g.demands.length);
});
test("routeSig: invalid values, missing or wrong type are rejected by deserialize", async () => {
  const { json } = await baseSave();
  for (const bad of [-1, 1.5, 4294967296, 2 ** 53, null, "7", true, {}, [1]]) rejects(damage(json, (o) => (o.state.trade.routeSig[1] = bad)), /routeSig/, `routeSig[1]=${JSON.stringify(bad)}`);
  rejects(damage(json, (o) => (o.state.trade.routeSig[0] = "NaN")), /routeSig/, "string NaN"); rejects(damage(json, (o) => delete o.state.trade.routeSig), /routeSig/, "missing");
  for (const bad of [null, "abc", 5, { length: 5 }]) rejects(damage(json, (o) => (o.state.trade.routeSig = bad)), /routeSig/, `routeSig=${JSON.stringify(bad)}`);
  rejects(damage(json, (o) => (o.state.trade.routeSig = new Array(70000).fill(1))), /routeSig/, "absurd length");
  const ok = deserialize(damage(json, (o) => { o.state.trade.routeSig[0] = 0; o.state.trade.routeSig[1] = 4294967295; })); assert.equal(ok.trade.routeSig[1], 4294967295, "uint32 maximum is valid");
});
test("routeSig: a rejected save leaves the running game untouched, including its future (hash and 2 further years)", async () => {
  const { json } = await baseSave(), d = await DATA;
  const run = new Game(d), control = new Game(d); run.load(json); control.load(json); run.advance(200); control.advance(200);
  const h = hashState(run.world), world = run.world;
  for (const f of [(o: any) => o.state.trade.routeSig.pop(), (o: any) => o.state.trade.routeSig.push(1), (o: any) => (o.state.trade.routeSig[0] = -3), (o: any) => (o.state.trade.routeSig = "x")])
    assert.throws(() => run.load(damage(json, f)));
  assert.equal(run.world, world, "same world object"); assert.equal(hashState(run.world), h, "state hash unchanged");
  run.advance(2 * 365); control.advance(2 * 365); assert.equal(hashState(run.world), hashState(control.world), "continues exactly like a game that never saw the bad saves");
});
