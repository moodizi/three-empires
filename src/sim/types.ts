/** WorldState: the single source of truth. Plain data only (numbers, strings, typed arrays) so it is portable to any engine. */
export const STATE_SCHEMA_VERSION = 2;

export interface WorldState {
  schemaVersion: number;
  seed: number;
  rngState: number;
  tick: number;
  provinceCount: number;
  /** Per-province, indexed by province id. Sized from data, never a hard-coded limit. */
  provinceOwner: Uint16Array;      // country id; 0 = unowned
  provinceStability: Uint8Array;   // 0..100 (M0 placeholder system; real model arrives in M2)
  /** Dynamic trade-network state. Topology (nodes/edges) is static data; only per-edge conditions live here. */
  trade: TradeState;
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
  | { type: "TRADE_ROUTE_SHIFT"; tick: number; demand: number; from: number; to: number; oldSig: number; newSig: number };

export interface System {
  name: string;
  run(state: WorldState, events: SimEvent[]): void;
}
