/** Thin wrapper that wires the portable simulation to loaded map data. No rendering or DOM here. */
import { dateFromTick } from "../core/calendar";
import { applyCommand, buildEconData, buildTradeGraph, econDataError, createEconomySystem, createTradeSystem, createPolitySystem, buildPolityData, COUPLING, type Coupling, type PolitySystem, createWorld, growWorld, POLITY, run, step, type Command, type SimEvent, type System, type TradeGraph, type TradeDemand, type TradeSystem, type EconomySystem, type WorldState } from "../sim";
import { SYSTEMS } from "../sim/systems";
import { deserialize, serialize } from "../persist/save";
import type { MapData } from "../mapdata/types";

export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const SPEEDS = [0, 3, 10, 30];   // game days per real second (index 0 = paused)

export class Game {
  world: WorldState; graph: TradeGraph; systems: System[]; demands: TradeDemand[]; private tradeSys: TradeSystem; private econSys: EconomySystem; polSys: PolitySystem;
  speed = 0; private acc = 0; shifts: { tick: number; text: string }[] = [];
  readonly provinceCount: number;
  constructor(readonly data: MapData, seed = 610, opts: { coupling?: Coupling } = {}) {
    this.provinceCount = data.maxId;
    const g = data.trade.graph;
    this.graph = buildTradeGraph({ nodeProvince: g.nodes.map((n) => n.province), edges: g.edges });
    const idx = new Map(g.nodes.map((n, i) => [n.id, i] as const));
    this.demands = data.trade.demands.demands.map((d) => { const f = idx.get(d.from), t = idx.get(d.to); if (f === undefined || t === undefined) throw new Error(`demand references unknown node: ${d.from} -> ${d.to}`); return { from: f, to: t, volume: d.volume }; });
    const f = data.econ.fields, col = (n: string) => f.indexOf(n);
    const econ = buildEconData({ provinceCount: this.provinceCount,
      provinces: data.econ.provinces.map((r) => ({ id: r[col("id")]!, pop0: r[col("pop0")]!, dev0: r[col("dev0")]!, capFarm: r[col("capFarm")]!, capPastoral: r[col("capPastoral")]!, capMarine: r[col("capMarine")]!, capMaterials: r[col("capMaterials")]!, cluster: r[col("cluster")] })),
      neighbors: data.provinces.map((p) => ({ id: p.id, neighbors: Object.keys(p.neighbors).map(Number) })) });
    this.econSys = createEconomySystem(econ, this.graph);
    this.tradeSys = createTradeSystem(this.graph, this.demands);
    const nodeProv = this.graph.nodeProvince;
    this.polSys = createPolitySystem(buildPolityData({ provinceCount: this.provinceCount, countries: data.countries, capitals: data.capitals.capitals,
      neighbors: data.provinces.map((p) => ({ id: p.id, neighbors: Object.keys(p.neighbors).map(Number) })),
      tradeLinks: Array.from({ length: this.graph.edgeCount }, (_, e) => [nodeProv[this.graph.edgeA[e]!]!, nodeProv[this.graph.edgeB[e]!]!] as [number, number]).filter(([a, b]) => a > 0 && b > 0) }), this.graph, opts.coupling ?? { ...COUPLING });
    this.systems = [...SYSTEMS, this.econSys, this.polSys, this.tradeSys];   // fixed order: economy (stability, food), polity (finance; reads output), trade (reads stability)
    this.world = this.newWorld(seed); this.settleNew();
  }
  private tagIndex() { return new Map(this.data.countries.map((c, i) => [c.tag, i + 1] as const)); }
  newWorld(seed: number): WorldState {
    const tags = this.tagIndex(); const owner = new Uint16Array(this.provinceCount);
    for (const [id, rec] of Object.entries(this.data.ownership)) { const t = tags.get(rec.owner); if (t === undefined) throw new Error(`unknown polity ${rec.owner}`); owner[Number(id) - 1] = t; }
    return createWorld(seed, this.provinceCount, owner, this.graph.edgeCount);
  }
  reset(seed = 610) { this.world = this.newWorld(seed); this.shifts = []; this.acc = 0; this.settleNew(); }
  /** Initialise a new (or migrated) world: economy from data, then trade, then economy again with trade transit, then trade with final stability. No time passes. */
  private settleNew() { this.econSys.settle(this.world); this.settleTrade(); this.econSys.settle(this.world); this.settleTrade(); this.polSys.init(this.world, false); }
  /** Compute current security and flows so overlays are meaningful before time advances. */
  settleTrade() { const ev: SimEvent[] = []; this.tradeSys.update(this.world, ev, false); }
  date() { const d = dateFromTick(this.world.tick); return { ...d, text: `${d.day} ${MONTHS[d.month - 1]} ${d.year} AD` }; }
  /** Apply an order now (no day passes). Orders that change the trade network recompute routes immediately. */
  command(c: Command): SimEvent[] {
    const ev: SimEvent[] = []; applyCommand(this.world, c, ev);
    if (c.type === "SET_EDGE_CLOSED") this.tradeSys.update(this.world, ev, false);
    this.note(ev); return ev;
  }
  /** Advance by whole ticks; returns the events produced. */
  advance(ticks: number): SimEvent[] {
    const all: SimEvent[] = [];
    for (let i = 0; i < ticks; i++) all.push(...step(this.world, [], this.systems));
    this.note(all); return all;
  }
  /** Real-time driver: dtMs of wall time -> ticks according to speed. */
  frame(dtMs: number): { ticks: number; events: SimEvent[] } {
    if (!this.speed) return { ticks: 0, events: [] };
    this.acc += Math.min(dtMs, 250) * SPEEDS[this.speed]! / 1000; const n = Math.min(60, Math.floor(this.acc)); this.acc -= n;
    return { ticks: n, events: n ? this.advance(n) : [] };
  }
  private note(events: SimEvent[]) {
    const nodes = this.data.trade.graph.nodes;
    for (const e of events) if (e.type === "TRADE_ROUTE_SHIFT") {
      const d = this.demands[e.demand]!; const a = nodes[d.from]!.name.replace(/\s*\(.*\)/, ""), b = nodes[d.to]!.name.replace(/\s*\(.*\)/, "");
      this.shifts.unshift({ tick: e.tick, text: `${a} \u2192 ${b}: route changed` }); if (this.shifts.length > 8) this.shifts.pop();
    }
  }
  save(): string { return serialize(this.world); }
  /** Replace the world from a save. Throws with a readable message if the save cannot be used with the loaded map. */
  load(json: string) {
    const w = deserialize(json), prev = this.world;
    if (w.provinceCount > this.provinceCount) throw new Error("This save has more provinces than the loaded map.");
    if (w.trade.edgeCount !== this.graph.edgeCount) throw new Error("This save was made with a different trade network.");
    const sigs = w.trade.routeSig.length;   // one per trade demand; 0 = trade system has not run in that save (e.g. migrated v1)
    if (sigs !== 0 && sigs !== this.demands.length) throw new Error(`This save was made with a different trade network (${sigs} route signatures, expected ${this.demands.length}).`);
    const polities = this.data.countries.length;
    for (let sl = polities + 1; sl <= POLITY.STATIC_SLOTS; sl++) if (w.polity.status[sl] !== 0) throw new Error(`Save is inconsistent with the map: static polity slot ${sl} is in use but the map has ${polities} polities.`);
    for (let i = 0; i < w.provinceCount; i++) if (w.provinceOwner[i]! > polities) throw new Error(`Save is inconsistent with the map: province ${i + 1} is owned by polity ${w.provinceOwner[i]} but there are ${polities}.`);
    if (w.provinceCount < this.provinceCount) growWorld(w, this.provinceCount);
    if (w.econ.ready) { const bad = econDataError(w, this.econSys.data); if (bad) throw new Error(`Save is inconsistent with the map's economic data: ${bad}`); }
    try { this.world = w; if (!w.econ.ready) this.projectLegacy(); else this.settleTrade(); if (!w.polity.ready) this.initPoliticalWorld(); }
    catch (err) { this.world = prev; throw err; }   // a failed upgrade must not leave a half-built world behind
  }
  /** A migrated pre-M3 save has no political state. It is GENERATED from the save's own economy at its tick (keyed randomness only; campaign rngState untouched) and flagged projected. */
  private initPoliticalWorld() {
    const w = this.world, rng = w.rngState; this.polSys.init(w, w.tick > 0);
    if (w.rngState !== rng) throw new Error("political initialisation altered the campaign RNG state");
    if (w.tick > 0 && !this.notice) this.notice = `Save upgraded: rulers, houses and treasuries as of ${this.date().year} AD are generated by the model, not simulated history.`;
  }
  /** Set when load() upgraded a pre-M2 save; read once by the UI via takeNotice(). */
  private notice = "";
  takeNotice(): string { const n = this.notice; this.notice = ""; return n; }
  /**
   * A schema-v2 save has no population or economy. Seeding it with the 610 values would show 610 numbers under a later date, so the economy is
   * PROJECTED: a scratch world from the same seed is advanced economy-only from 1 Jan 610 to the save's tick with MEAN harvests (EconomySystem.project:
   * no random numbers are drawn, trade flows are frozen at their initial values). Only the economy and stability arrays are taken from the scratch world.
   * The campaign's own state is never replaced: date, seed, **rngState** (so every future random outcome is exactly what the old campaign would have
   * produced from that point), ownership, trade closures/infrastructure. The result is a model projection flagged econ.projected = 1, not a record.
   */
  private projectLegacy() {
    const w = this.world, tick = w.tick, rng = w.rngState;
    const fresh = this.newWorld(w.seed); this.world = fresh; this.settleNew();
    this.econSys.project(fresh, tick);
    w.econ = fresh.econ; w.econ.projected = 1; w.provinceStability = fresh.provinceStability;
    this.world = w; if (w.rngState !== rng) throw new Error("legacy upgrade altered the campaign RNG state");
    this.settleTrade();
    this.notice = tick > 0 ? `Save upgraded: population and economy for ${this.date().year} AD are a model projection from 610 (older saves had none).` : "";
  }
}
