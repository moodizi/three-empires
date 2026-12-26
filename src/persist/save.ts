import { STATE_SCHEMA_VERSION, type WorldState } from "../sim/types";

export interface SaveFile { format: "three-empires-save"; schemaVersion: number; savedAtTick: number; state: Record<string, unknown> }

const TYPED = { provinceOwner: Uint16Array, provinceStability: Float32Array } as const;
const ECON_TYPED = { pop: Float64Array, dev: Float32Array, stock: Float32Array, harvest: Float32Array, foodRatio: Float32Array, output: Float32Array, surplus: Float32Array, stabTarget: Float32Array } as const;
const TRADE_TYPED = { security: Uint8Array, infra: Uint8Array, closed: Uint8Array, flow: Float32Array, routeSig: Uint32Array } as const;

export function serialize(state: WorldState): string {
  const plain: Record<string, unknown> = { ...state };
  for (const k of Object.keys(TYPED)) plain[k] = Array.from((state as any)[k]);
  const t: Record<string, unknown> = { ...state.trade };
  for (const k of Object.keys(TRADE_TYPED)) t[k] = Array.from((state.trade as any)[k]);
  plain.trade = t;
  const ec: Record<string, unknown> = { ...state.econ };
  for (const k of Object.keys(ECON_TYPED)) ec[k] = Array.from((state.econ as any)[k]);
  plain.econ = ec;
  const file: SaveFile = { format: "three-empires-save", schemaVersion: state.schemaVersion, savedAtTick: state.tick, state: plain };
  return JSON.stringify(file);
}

/** Migrations upgrade old saves one version at a time. Add an entry whenever STATE_SCHEMA_VERSION is bumped. */
const MIGRATIONS: Record<number, (s: Record<string, unknown>) => Record<string, unknown>> = {
  // v1 -> v2: trade network state added (empty until a trade graph is attached)
  1: (s) => ({ ...s, trade: { edgeCount: 0, security: [], infra: [], closed: [], flow: [], routeSig: [] } }),
  // v2 -> v3: provincial population/economy; stability becomes Float32 (values carried over)
  2: (s) => ({ ...s, econ: econV3(Number(s.provinceCount)) }),
};

/** v2 -> v3: provincial economy added. The new arrays are placeholders with ready=0; the host fills them from map data (initEconomy),
 *  which also replaces v2 stability (a random walk with no meaning) by the causal model's balance point. */
function econV3(n: number): Record<string, unknown> {
  const z = () => new Array(n).fill(0), one = () => new Array(n).fill(1);
  return { ready: 0, projected: 0, pop: z(), dev: z(), stock: z(), harvest: one(), foodRatio: one(), output: z(), surplus: z(), stabTarget: new Array(n).fill(50) };
}

/** Reject saves whose economy or stability contain NaN/Infinity or out-of-range values (hand-edited or damaged files). */
function validateEcon(w: WorldState): void {
  const e = w.econ, bad = (what: string): never => { throw new Error(`Save is corrupt: ${what}`); };
  for (let i = 0; i < w.provinceCount; i++) {
    const st = w.provinceStability[i]!; if (!Number.isFinite(st) || st < 0 || st > 100) bad("stability out of range");
    for (const k of ["pop", "stock", "output", "foodRatio", "harvest"] as const) { const v = e[k][i]!; if (!Number.isFinite(v) || v < 0) bad(`${k} invalid`); }
    for (const k of ["dev", "stabTarget"] as const) { const v = e[k][i]!; if (!Number.isFinite(v) || v < 0 || v > 100) bad(`${k} out of range`); }
    if (!Number.isFinite(e.surplus[i]!)) bad("surplus invalid");
  }
}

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
  const ec = s.econ as Record<string, unknown>;
  for (const [k, Ctor] of Object.entries(ECON_TYPED)) ec[k] = Ctor.from(ec[k] as number[]);
  const n = Number(s.provinceCount);
  for (const k of Object.keys(ECON_TYPED)) if ((ec[k] as ArrayLike<number>).length !== n) throw new Error("Save is corrupt: economy size mismatch");
  validateEcon(s as unknown as WorldState);
  return s as unknown as WorldState;
}
