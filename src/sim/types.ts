/** WorldState: the single source of truth. Plain data only (numbers, strings, typed arrays) so it is portable to any engine. */
import type { PolityState } from "./polity";
export const STATE_SCHEMA_VERSION = 4;

export interface WorldState {
  schemaVersion: number;
  seed: number;
  rngState: number;
  tick: number;
  provinceCount: number;
  /** Per-province, indexed by province id. Sized from data, never a hard-coded limit. */
  provinceOwner: Uint16Array;      // country id; 0 = unowned
  provinceStability: Float32Array; // 0..100, causal model since M2 (see economy.ts); read by the trade system as route security
  /** Provincial population, food and economy (M2). */
  econ: EconState;
  /** Dynamic trade-network state. Topology (nodes/edges) is static data; only per-edge conditions live here. */
  trade: TradeState;
  /** Political structures (M3.0c, schema v4): slots, rulers, houses, claims. Structure only until M3.1; see polity.ts. */
  polity: PolityState;
}

/** Provincial economy state (schema v3). All per-province arrays are indexed by province id - 1 and have fixed size: no growth over time.
 *  Static inputs (capacities, starting values) are DATA (EconData in economy.ts), not state. */
export interface EconState {
  ready: number;           // 1 once initEconomy() has run for this world (a migrated v2 save starts at 0)
  projected: number;       // 1 if this world's economy was PROJECTED from the 610 model when a pre-M2 (schema v2) save was upgraded; 0 if it was simulated natively
  pop: Float64Array;       // people
  dev: Float32Array;       // development index 0..100 (land improvement, irrigation, storage, tools): scales production
  stock: Float32Array;     // food granary, in rations (1 ration = one person's food for one year)
  harvest: Float32Array;   // this year's harvest multiplier (seeded RNG, drawn each 1 January)
  foodRatio: Float32Array; // food available / food needed in the last month (1 = exactly fed)
  output: Float32Array;    // economic output index, value units per year (food + materials + transit commerce)
  surplus: Float32Array;   // annual food production minus population need: >0 exportable, <0 import need (the trade hook)
  stabTarget: Float32Array;// stability the causes currently pull toward (for display and tests)
}

export interface TradeState {
  edgeCount: number;
  security: Uint8Array;   // 0..100, derived from province stability each trade tick
  infra: Uint8Array;      // 0..100, grows on busy routes, decays on idle ones (roads, caravanserais, harbours)
  closed: Uint8Array;     // 1 = closed by war, embargo or blockade (set via commands)
  flow: Float32Array;     // last computed flow per edge
  routeSig: Uint32Array;  // per demand: signature of the currently preferred route (detects route shifts)
}

export type Command =
  | { type: "SET_OWNER"; province: number; owner: number }
  | { type: "SET_EDGE_CLOSED"; edge: number; closed: boolean };

export type SimEvent =
  | { type: "OWNER_CHANGED"; tick: number; province: number; from: number; to: number }
  | { type: "FAMINE"; tick: number; province: number; ratio: number }
  | { type: "SUCCESSION"; tick: number; polity: number; cause: number; contested: boolean; newHouse: boolean }
  | { type: "TRADE_ROUTE_SHIFT"; tick: number; demand: number; from: number; to: number; oldSig: number; newSig: number };

export interface System {
  name: string;
  run(state: WorldState, events: SimEvent[]): void;
}
