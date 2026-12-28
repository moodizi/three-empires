import { STATE_SCHEMA_VERSION, type WorldState } from "../sim/types";
import { econInvariantError } from "../sim/economy";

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

const MAX_DEMANDS = 65535;
const corrupt = (msg: string): never => { throw new Error(`Save is corrupt: ${msg}`); };
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
function intIn(o: Record<string, unknown>, k: string, lo: number, hi: number, where: string): number {
  const v = o[k]; if (typeof v !== "number" || !Number.isInteger(v) || v < lo || v > hi) corrupt(`${where}${k} must be an integer ${lo}..${hi}, got ${JSON.stringify(v)}`); return v as number;
}
/** A list of exactly `len` finite numbers (checked BEFORE typed-array conversion, which would silently turn null/strings into 0/NaN). */
function numList(o: Record<string, unknown>, k: string, len: number, where: string, lo = -Infinity, hi = Infinity, int = false): void {
  const v = o[k]; if (!Array.isArray(v)) corrupt(`${where}${k} is missing or not a list`);
  const a = v as unknown[]; if (a.length !== len) corrupt(`${where}${k} has ${a.length} entries, expected ${len}`);
  for (let i = 0; i < a.length; i++) { const x = a[i]; if (typeof x !== "number" || !Number.isFinite(x) || x < lo || x > hi || (int && !Number.isInteger(x))) corrupt(`${where}${k}[${i}] is ${JSON.stringify(x)}, expected ${int ? "an integer" : "a finite number"} in ${lo}..${hi}`); }
}
/** Structural validation of a (migrated) save before it is converted to typed arrays. */
function validateRaw(s: Record<string, unknown>): void {
  intIn(s, "schemaVersion", STATE_SCHEMA_VERSION, STATE_SCHEMA_VERSION, ""); intIn(s, "seed", 0, 0xffffffff, ""); intIn(s, "rngState", 0, 0xffffffff, ""); intIn(s, "tick", 0, Number.MAX_SAFE_INTEGER, "");
  const n = intIn(s, "provinceCount", 1, 65535, "");
  numList(s, "provinceOwner", n, "", 0, 65535, true); numList(s, "provinceStability", n, "", 0, 100);
  if (!isObj(s.trade)) corrupt("trade block is missing");
  const t = s.trade as Record<string, unknown>, m = intIn(t, "edgeCount", 0, 1_000_000, "trade.");
  numList(t, "security", m, "trade.", 0, 100); numList(t, "infra", m, "trade.", 0, 100); numList(t, "closed", m, "trade.", 0, 1, true); numList(t, "flow", m, "trade.", 0, Infinity);
  // routeSig holds one signature per trade DEMAND (not per edge): its length depends on map data, so the exact length is checked in Game.load
  // (0 is legitimate for a world whose trade system has not run yet, e.g. a migrated v1 save). Here: a list of unsigned 32-bit integers of sane size.
  if (!Array.isArray(t.routeSig)) corrupt("trade.routeSig is missing or not a list");
  if ((t.routeSig as unknown[]).length > MAX_DEMANDS) corrupt(`trade.routeSig has ${(t.routeSig as unknown[]).length} entries (more than ${MAX_DEMANDS})`);
  numList(t, "routeSig", (t.routeSig as unknown[]).length, "trade.", 0, 0xffffffff, true);
  if (!isObj(s.econ)) corrupt("econ block is missing");
  const e = s.econ as Record<string, unknown>;
  intIn(e, "ready", 0, 1, "econ."); intIn(e, "projected", 0, 1, "econ.");
  for (const k of Object.keys(ECON_TYPED)) numList(e, k, n, "econ.");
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
  if (!isObj(s)) corrupt("state is missing");
  validateRaw(s);
  for (const [k, Ctor] of Object.entries(TYPED)) s[k] = Ctor.from(s[k] as number[]);
  const t = s.trade as Record<string, unknown>;
  for (const [k, Ctor] of Object.entries(TRADE_TYPED)) t[k] = Ctor.from(t[k] as number[]);
  const ec = s.econ as Record<string, unknown>;
  for (const [k, Ctor] of Object.entries(ECON_TYPED)) ec[k] = Ctor.from(ec[k] as number[]);
  const bad = econInvariantError(s as unknown as WorldState); if (bad) corrupt(bad);
  return s as unknown as WorldState;
}
