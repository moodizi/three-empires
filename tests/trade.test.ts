import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createWorld, step, run, emptyTrade, buildTradeGraph, createTradeSystem, findRoute, TRADE_INTERVAL, type TradeDemand, type WorldState } from "../src/sim";
import { hashState } from "../src/core/hash";
import { serialize, deserialize } from "../src/persist/save";

// ---- SYNTHETIC toy network (not historical): node0 -> node5 by a north route (cheaper) or a south route ----
const toyEdges = [
  [0, 1, 100], [1, 2, 100], [2, 5, 100],   // north: edges 0,1,2
  [3, 0, 110], [3, 4, 110], [4, 5, 110],   // south via node3: edges 3,4,5 (3 connects 0)
] as const;
function toy() {
  const g = buildTradeGraph({
    nodeProvince: [1, 2, 3, 4, 5, 6],
    edges: [[0, 1, 100], [1, 2, 100], [2, 5, 100], [0, 3, 110], [3, 4, 110], [4, 5, 110]].map(([a, b, cost]) => ({ a: a!, b: b!, cost: cost!, capacity: 10 })),
  });
  const w = createWorld(1, 6, undefined, g.edgeCount);
  return { g, w };
}
const north = [0, 1, 2], south = [3, 4, 5];
const sum = (w: WorldState, ids: number[]) => ids.reduce((s, e) => s + w.trade.flow[e]!, 0);
void toyEdges;

test("baseline: light flow takes the cheaper route only (heavier flow congests it, see below)", () => {
  const { g, w } = toy(); const sys = [createTradeSystem(g, [{ from: 0, to: 5, volume: 1 }])];
  step(w, [], sys);
  assert.ok(sum(w, north) > 0); assert.equal(sum(w, south), 0);
});

test("instability on the main route moves trade to the alternative, and a route-shift event is emitted", () => {
  const { g, w } = toy(); const sys = [createTradeSystem(g, [{ from: 0, to: 5, volume: 5 }])];
  step(w, [], sys);                                   // tick 0: north
  w.provinceStability[1] = 5;                         // node1's province collapses into disorder
  w.tick = TRADE_INTERVAL;
  const ev = step(w, [], sys);
  assert.equal(sum(w, north), 0); assert.ok(sum(w, south) > 0);
  assert.ok(ev.some((e) => e.type === "TRADE_ROUTE_SHIFT"));
});

test("war closure via command reroutes; infrastructure builds up on the route actually used", () => {
  const { g, w } = toy(); const sys = [createTradeSystem(g, [{ from: 0, to: 5, volume: 9 }])];
  step(w, [{ type: "SET_EDGE_CLOSED", edge: 1, closed: true }], sys);
  assert.equal(sum(w, north), 0); assert.ok(sum(w, south) > 0);
  const infra0 = w.trade.infra[3]!;
  for (let i = 0; i < 40 * TRADE_INTERVAL; i++) step(w, [], sys);
  assert.ok(w.trade.infra[3]! > infra0, "busy alternative gains infrastructure");
  assert.ok(w.trade.infra[1]! < 40, "idle closed route decays");
  assert.equal(step(w, [{ type: "SET_EDGE_CLOSED", edge: 99, closed: true }], sys).length, 0);
});

test("congestion: a large volume splits across both routes", () => {
  const { g, w } = toy(); const sys = [createTradeSystem(g, [{ from: 0, to: 5, volume: 80 }])];
  step(w, [], sys);
  assert.ok(sum(w, north) > 0 && sum(w, south) > 0);
});

test("maritime seasons: a monsoon-window sea route is used in season and avoided out of season", () => {
  const g = buildTradeGraph({ nodeProvince: [1, 2, 3], edges: [
    { a: 0, b: 1, cost: 100, capacity: 10, season_ab: 0b000111100000 },   // direct sea lane, open June-September in direction a->b
    { a: 0, b: 2, cost: 150, capacity: 10 }, { a: 2, b: 1, cost: 150, capacity: 10 },   // slower overland alternative
  ] });
  const w = createWorld(1, 3, undefined, g.edgeCount); const sys = [createTradeSystem(g, [{ from: 0, to: 1, volume: 3 }])];
  w.tick = 0; step(w, [], sys);              // January
  assert.equal(w.trade.flow[0], 0, "direct lane avoided in January");
  w.tick = 189; step(w, [], sys);            // 9 July
  assert.ok(w.trade.flow[0]! > 0, "direct lane used in season");
});

test("trade state is deterministic and survives save/load", () => {
  const mk = () => { const { g, w } = toy(); w.provinceStability.fill(60); return { g, w, sys: [createTradeSystem(g, [{ from: 0, to: 5, volume: 20 }])] }; };
  const a = mk(), b = mk();
  run(a.w, 100, a.sys); run(b.w, 100, b.sys);
  assert.equal(hashState(a.w), hashState(b.w));
  const c = deserialize(serialize(a.w));
  assert.equal(hashState(c), hashState(a.w));
  run(a.w, 150, a.sys); run(c, 150, a.sys);
  assert.equal(hashState(a.w), hashState(c));
});

test("old v1 saves load (trade state added by migration)", () => {
  const w = createWorld(3, 10); const obj = JSON.parse(serialize(w));
  obj.schemaVersion = 1; delete obj.state.trade; delete obj.state.econ; delete obj.state.polity; obj.state.schemaVersion = 1;
  const r = deserialize(JSON.stringify(obj));
  assert.equal(r.trade.edgeCount, 0); assert.equal(r.schemaVersion, 4); assert.equal(r.econ.ready, 0);
});

// ---- REAL candidate network (data/trade/graph.json) ----
const gj = JSON.parse(readFileSync("data/trade/graph.json", "utf8"));
const real = () => {
  const g = buildTradeGraph({ nodeProvince: gj.nodes.map((n: any) => n.province), edges: gj.edges });
  const w = createWorld(1, 150, undefined, g.edgeCount);
  w.provinceStability.fill(80);
  return { g, w };
};
const node = (id: string) => gj.nodes.findIndex((n: any) => n.id === id) as number;
const edgesOf = (family: string) => gj.edges.map((e: any, i: number) => (e.family === family ? i : -1)).filter((i: number) => i >= 0) as number[];
const cost = (g: ReturnType<typeof real>["g"], w: WorldState, p: number[]) => p.reduce((s, e) => s + g.baseCost[e]!, 0);

test("real network: China to Constantinople has a route, and closing the Hexi corridor forces a different, non-Hexi route", () => {
  const { g, w } = real();
  const load = new Float32Array(g.edgeCount);
  const base = findRoute(g, w, node("cn_changan"), node("byz_constantinople"), 3, load)!;
  assert.ok(base && base.length > 3);
  const hexi = new Set(edgesOf("silk_hexi"));
  assert.ok(base.some((e) => hexi.has(e)), "baseline uses the Hexi corridor");
  for (const e of hexi) w.trade.closed[e] = 1;
  const alt = findRoute(g, w, node("cn_changan"), node("byz_constantinople"), 3, load);
  assert.ok(alt, "still reachable (maritime or southern routes)");
  assert.ok(!alt!.some((e) => hexi.has(e)));
  assert.ok(cost(g, w, alt!) > cost(g, w, base), "the detour is longer");
});

test("real network: instability in the oasis states shifts the Tarim crossing between northern and southern branches", () => {
  const { g, w } = real();
  const load = new Float32Array(g.edgeCount);
  const from = node("cn_dunhuang"), to = node("cas_kashgar");
  const north = new Set(edgesOf("silk_north")), south = new Set(edgesOf("silk_south"));
  const p1 = findRoute(g, w, from, to, 6, load)!;
  assert.ok(p1.some((e) => north.has(e)), "northern branch preferred when secure");
  for (const e of north) w.trade.closed[e] = 1;
  const p2 = findRoute(g, w, from, to, 6, load)!;
  assert.ok(p2.some((e) => south.has(e)) && !p2.some((e) => north.has(e)), "southern branch used when the northern is closed");
});

test("real network: Indian Ocean crossing prefers the coastal route out of the monsoon window", () => {
  const { g, w } = real();
  const load = new Float32Array(g.edgeCount);
  const mons = new Set(edgesOf("monsoon"));
  const jul = findRoute(g, w, node("arb_aden"), node("ind_muziris"), 7, load)!;   // eastbound in season
  const jan = findRoute(g, w, node("arb_aden"), node("ind_muziris"), 1, load)!;   // eastbound out of season
  assert.ok(jul.some((e) => mons.has(e)), "open-sea crossing used in season");
  assert.ok(!jan.some((e) => mons.has(e)), "coastal hopping used out of season");
});

test("real network simulation runs a year with several flows and records route shifts when a war closes a route", () => {
  const { g, w } = real();
  const demands: TradeDemand[] = [
    { from: node("cn_changan"), to: node("byz_constantinople"), volume: 12 },
    { from: node("cn_guangzhou"), to: node("lev_alexandria"), volume: 8 },
    { from: node("ind_muziris"), to: node("mes_ctesiphon"), volume: 6 },
  ];
  const sys = [createTradeSystem(g, demands)];
  run(w, 200, sys);
  const before = Array.from(w.trade.routeSig);
  for (const e of edgesOf("silk_hexi")) w.trade.closed[e] = 1;
  const ev = run(w, 60, sys);
  assert.ok(ev.some((e) => e.type === "TRADE_ROUTE_SHIFT"), "closing the corridor changes at least one route");
  assert.notDeepEqual(Array.from(w.trade.routeSig), before);
  void emptyTrade;
});
