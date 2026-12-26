import { STATE_SCHEMA_VERSION, type WorldState } from "../sim/types";

export interface SaveFile { format: "three-empires-save"; schemaVersion: number; savedAtTick: number; state: Record<string, unknown> }

const TYPED = { provinceOwner: Uint16Array, provinceStability: Uint8Array } as const;
const TRADE_TYPED = { security: Uint8Array, infra: Uint8Array, closed: Uint8Array, flow: Float32Array, routeSig: Uint32Array } as const;

export function serialize(state: WorldState): string {
  const plain: Record<string, unknown> = { ...state };
  for (const k of Object.keys(TYPED)) plain[k] = Array.from((state as any)[k]);
  const t: Record<string, unknown> = { ...state.trade };
  for (const k of Object.keys(TRADE_TYPED)) t[k] = Array.from((state.trade as any)[k]);
  plain.trade = t;
  const file: SaveFile = { format: "three-empires-save", schemaVersion: state.schemaVersion, savedAtTick: state.tick, state: plain };
  return JSON.stringify(file);
}

/** Migrations upgrade old saves one version at a time. Add an entry whenever STATE_SCHEMA_VERSION is bumped. */
const MIGRATIONS: Record<number, (s: Record<string, unknown>) => Record<string, unknown>> = {
  // v1 -> v2: trade network state added (empty until a trade graph is attached)
  1: (s) => ({ ...s, trade: { edgeCount: 0, security: [], infra: [], closed: [], flow: [], routeSig: [] } }),
};

export function deserialize(json: string): WorldState {
  const file = JSON.parse(json) as SaveFile;
  if (file.format !== "three-empires-save") throw new Error("Not a Three Empires save file");
  if (file.schemaVersion > STATE_SCHEMA_VERSION) throw new Error(`Save is from a newer version (${file.schemaVersion})`);
  let s = file.state;
  for (let v = file.schemaVersion; v < STATE_SCHEMA_VERSION; v++) {
    const m = MIGRATIONS[v];
    if (!m) throw new Error(`No migration from schema ${v}`);
    s = m(s); s.schemaVersion = v + 1;
  }
  for (const [k, Ctor] of Object.entries(TYPED)) s[k] = Ctor.from(s[k] as number[]);
  const t = s.trade as Record<string, unknown>;
  for (const [k, Ctor] of Object.entries(TRADE_TYPED)) t[k] = Ctor.from(t[k] as number[]);
  return s as unknown as WorldState;
}
