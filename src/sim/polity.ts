/** M3.0c: polity state structures, capacity management and structural validation. NO behaviour: nothing here is registered as a system,
 *  nothing reads or writes provinceOwner/stability/econ. See docs/M3_DESIGN.md §3, §11. Pure TS (boundary linter applies). */

export const POLITY = {
  MAX_SLOTS: 256, STATIC_SLOTS: 49, TRB_SLOT: 49,        // slot 0 = unowned; 1..49 static (49 = TRB commons); 50..255 dynamic
  MAX_PERSONS: 1024, MAX_HEIRS: 3, MAX_HOUSES: 512, MAX_CLAIMS: 1024, MAX_CLAIMS_PER_HOLDER: 8,
  TOMB_MIN_YEARS: 30, REIGN_RING: 4,
} as const;
/** Finance constants shared by validation and the finance system (MODEL assumptions, see docs/M3_DESIGN.md §5). */
export const FIN = { DEBT_YEARS: 1.0, TAX_MIN: 0.03, TAX_MAX: 0.30, TAX_STEP: 0.05 } as const;
export const SLOT_FREE = 0, SLOT_ALIVE = 1, SLOT_TOMB = 2;

/** Slot-indexed arrays (length MAX_SLOTS), pools stored as dense columns with a count (order-preserving removal keeps iteration deterministic). */
export interface PolityState {
  ready: number;            // 1 once the starting political world has been initialised (M3.1); 0 for a migrated save until the host initialises it
  projected: number;        // 1 if the political state was GENERATED at a later tick when a pre-M3 save was upgraded (not simulated history)
  hwm: number;              // highest slot ever issued (0 = none); arrays are serialised only up to it
  status: Uint8Array; gen: Uint8Array; collapsedTick: Int32Array;
  capital: Uint16Array;     // province id, 0 = none
  rulerBorn: Int32Array; rulerAccession: Int32Array; rulerAdmin: Uint8Array; rulerHouse: Uint16Array; regency: Uint8Array; crisis: Uint8Array; crisisMonths: Uint8Array;   // crisisMonths: months left in the current crisis (crisis === 1 iff > 0)
  legitimacy: Float32Array; corruption: Float32Array; taxRate: Float32Array;
  balance: Float64Array; revEMA: Float64Array; spendEMA: Float64Array; writtenOff: Float64Array;   // writtenOff: cumulative debt above the cap that was repudiated (conservation term)
  phi: Float32Array; arrears: Float32Array;   // share of last month's spending demand that was funded; EMA of the unfunded share
  // heirs (dense columns, first heirCount valid)
  heirCount: number; heirPolity: Uint16Array; heirGen: Uint8Array; heirHouse: Uint16Array; heirBorn: Int32Array; heirAdmin: Uint8Array; heirOrder: Uint8Array;
  // houses (indexed id, 0 unused)
  houseStatus: Uint8Array; houseGen: Uint8Array; houseFounded: Int32Array; houseOrigin: Uint16Array; houseMembers: Uint16Array; houseRuling: Uint16Array; houseHwm: number;
  // claims (dense columns, first claimCount valid)
  claimCount: number; claimHolder: Uint16Array; claimHolderGen: Uint8Array; claimProvince: Uint16Array; claimStrength: Float32Array; claimTick: Int32Array;
  // per province (length provinceCount)
  stabMod: Float32Array; unrest: Uint16Array; formMonths: Uint8Array;
  // counters (all asserted 0 in baseline runs except claimEvictions, which is informational)
  capacityOverflow: number; personOverflow: number; houseOverflow: number; claimEvictions: number;
}

export function emptyPolity(provinceCount: number): PolityState {
  const S = POLITY.MAX_SLOTS, P = POLITY.MAX_PERSONS, H = POLITY.MAX_HOUSES, C = POLITY.MAX_CLAIMS;
  return {
    ready: 0, projected: 0, hwm: 0, status: new Uint8Array(S), gen: new Uint8Array(S), collapsedTick: new Int32Array(S),
    capital: new Uint16Array(S), rulerBorn: new Int32Array(S), rulerAccession: new Int32Array(S), rulerAdmin: new Uint8Array(S), rulerHouse: new Uint16Array(S),
    regency: new Uint8Array(S), crisis: new Uint8Array(S), crisisMonths: new Uint8Array(S), legitimacy: new Float32Array(S), corruption: new Float32Array(S), taxRate: new Float32Array(S),
    balance: new Float64Array(S), revEMA: new Float64Array(S), spendEMA: new Float64Array(S), writtenOff: new Float64Array(S), phi: new Float32Array(S), arrears: new Float32Array(S),
    heirCount: 0, heirPolity: new Uint16Array(P), heirGen: new Uint8Array(P), heirHouse: new Uint16Array(P), heirBorn: new Int32Array(P), heirAdmin: new Uint8Array(P), heirOrder: new Uint8Array(P),
    houseStatus: new Uint8Array(H), houseGen: new Uint8Array(H), houseFounded: new Int32Array(H), houseOrigin: new Uint16Array(H), houseMembers: new Uint16Array(H), houseRuling: new Uint16Array(H), houseHwm: 0,
    claimCount: 0, claimHolder: new Uint16Array(C), claimHolderGen: new Uint8Array(C), claimProvince: new Uint16Array(C), claimStrength: new Float32Array(C), claimTick: new Int32Array(C),
    stabMod: new Float32Array(provinceCount), unrest: new Uint16Array(provinceCount), formMonths: new Uint8Array(provinceCount),
    capacityOverflow: 0, personOverflow: 0, houseOverflow: 0, claimEvictions: 0,
  };
}

/** Resize the per-province arrays when the map grows (existing ids untouched). */
export function growPolity(p: PolityState, newCount: number): void {
  const g = <T extends Float32Array | Uint16Array | Uint8Array>(a: T): T => { const n = new (a.constructor as any)(newCount) as T; (n as any).set(a); return n; };
  p.stabMod = g(p.stabMod); p.unrest = g(p.unrest); p.formMonths = g(p.formMonths);
}

/** Issue a slot per §3.1: (1) lowest never-used dynamic slot; (2) oldest tombstone aged ≥ TOMB_MIN_YEARS (ties lowest slot); (3) overflow -> 0 and the counter increments.
 *  `tick` is the current tick; a year is 365 ticks in this calendar's day-resolution (see calendar.ts); the caller passes the age threshold in ticks. */
export function issueSlot(p: PolityState, tick: number, tombMinTicks: number): number {
  const first = POLITY.STATIC_SLOTS + 1;
  for (let s = first; s < POLITY.MAX_SLOTS; s++) if (p.status[s] === SLOT_FREE) return take(p, s);
  let best = 0;
  for (let s = first; s < POLITY.MAX_SLOTS; s++)
    if (p.status[s] === SLOT_TOMB && tick - p.collapsedTick[s]! >= tombMinTicks && (best === 0 || p.collapsedTick[s]! < p.collapsedTick[best]!)) best = s;
  if (best) return take(p, best);
  p.capacityOverflow++; return 0;
}
function take(p: PolityState, s: number): number {
  p.gen[s] = (p.gen[s]! + 1) & 255; p.status[s] = SLOT_ALIVE; p.collapsedTick[s] = 0;
  for (const k of ["capital", "rulerHouse"] as const) p[k][s] = 0;
  for (const k of ["rulerBorn", "rulerAccession"] as const) p[k][s] = 0;
  for (const k of ["rulerAdmin", "regency", "crisis", "crisisMonths"] as const) p[k][s] = 0;
  for (const k of ["legitimacy", "corruption", "taxRate", "phi", "arrears"] as const) p[k][s] = 0;
  for (const k of ["balance", "revEMA", "spendEMA", "writtenOff"] as const) p[k][s] = 0;
  if (s > p.hwm) p.hwm = s; return s;
}
/** Make a static slot (1..49) alive. Static slots are never reissued: once tombstoned they stay so. */
export function activateStatic(p: PolityState, slot: number): void {
  if (slot < 1 || slot > POLITY.STATIC_SLOTS) throw new Error(`not a static slot: ${slot}`);
  if (p.status[slot] !== SLOT_FREE) throw new Error(`static slot ${slot} already used`);
  take(p, slot);
}
export function tombstone(p: PolityState, slot: number, tick: number): void {
  if (slot === POLITY.TRB_SLOT) throw new Error("the TRB commons never collapses");
  if (p.status[slot] !== SLOT_ALIVE) throw new Error(`slot ${slot} is not alive`);
  p.status[slot] = SLOT_TOMB; p.collapsedTick[slot] = tick;
}
/** A reference (slot, gen) is current iff the slot is alive and the generation matches. */
export const isCurrent = (p: PolityState, slot: number, gen: number): boolean => slot > 0 && slot < POLITY.MAX_SLOTS && p.status[slot] === SLOT_ALIVE && p.gen[slot] === gen;

/** Pool append helpers: no allocation; on exhaustion the counter increments and the append is refused (returns false). */
export function addHeir(p: PolityState, polity: number, house: number, born: number, admin: number, order: number): boolean {
  if (p.heirCount >= POLITY.MAX_PERSONS) { p.personOverflow++; return false; }
  const i = p.heirCount++; p.heirPolity[i] = polity; p.heirGen[i] = p.gen[polity]!; p.heirHouse[i] = house; p.heirBorn[i] = born; p.heirAdmin[i] = admin; p.heirOrder[i] = order; return true;
}
/** Allocate the lowest unused house id (1-based); bumps the generation. Returns 0 on overflow. */
export function addHouse(p: PolityState, tick: number, origin: number): number {
  for (let h = 1; h < POLITY.MAX_HOUSES; h++) if (p.houseStatus[h] === 0) {
    p.houseStatus[h] = 1; p.houseGen[h] = (p.houseGen[h]! + 1) & 255; p.houseFounded[h] = tick; p.houseOrigin[h] = origin; p.houseMembers[h] = 0; p.houseRuling[h] = 0;
    if (h > p.houseHwm) p.houseHwm = h; return h;
  }
  p.houseOverflow++; return 0;
}
/** Add a claim; when full (total or per holder) the weakest is evicted by (strength asc, tick asc, holder asc, province asc). */
export function addClaim(p: PolityState, holder: number, province: number, strength: number, tick: number): void {
  const weaker = (a: number, b: number) => p.claimStrength[a]! !== p.claimStrength[b]! ? p.claimStrength[a]! < p.claimStrength[b]! : p.claimTick[a]! !== p.claimTick[b]! ? p.claimTick[a]! < p.claimTick[b]! : p.claimHolder[a]! !== p.claimHolder[b]! ? p.claimHolder[a]! < p.claimHolder[b]! : p.claimProvince[a]! < p.claimProvince[b]!;
  let held = 0, weakHeld = -1;
  for (let i = 0; i < p.claimCount; i++) if (p.claimHolder[i] === holder) { held++; if (weakHeld < 0 || weaker(i, weakHeld)) weakHeld = i; }
  if (held >= POLITY.MAX_CLAIMS_PER_HOLDER) { removeClaim(p, weakHeld); p.claimEvictions++; }
  if (p.claimCount >= POLITY.MAX_CLAIMS) { let w = 0; for (let i = 1; i < p.claimCount; i++) if (weaker(i, w)) w = i; removeClaim(p, w); p.claimEvictions++; }
  const i = p.claimCount++; p.claimHolder[i] = holder; p.claimHolderGen[i] = p.gen[holder]!; p.claimProvince[i] = province; p.claimStrength[i] = strength; p.claimTick[i] = tick;
}
/** Order-preserving removal of heir `idx` from the pool. */
export function removeHeir(p: PolityState, idx: number): void {
  const n = p.heirCount;
  for (const k of ["heirPolity", "heirGen", "heirHouse", "heirBorn", "heirAdmin", "heirOrder"] as const) { (p[k] as any).copyWithin(idx, idx + 1, n); (p[k] as any)[n - 1] = 0; }   // the vacated tail is zeroed so the state is canonical (saves and hashes compare equal)
  p.heirCount = n - 1;
}
/** Order-preserving removal (so iteration order stays a pure function of history). */
export function removeClaim(p: PolityState, idx: number): void {
  const n = p.claimCount;
  for (const k of ["claimHolder", "claimHolderGen", "claimProvince", "claimStrength", "claimTick"] as const) { (p[k] as any).copyWithin(idx, idx + 1, n); (p[k] as any)[n - 1] = 0; }
  p.claimCount = n - 1;
}

/** Structural invariants (everything checkable without ownership data). Returns a message or "" . `provinceCount` bounds province references. */
export function polityStructureError(p: PolityState, provinceCount: number): string {
  const S = POLITY.MAX_SLOTS;
  if (p.hwm < 0 || p.hwm >= S) return `hwm ${p.hwm} out of range`;
  if (p.ready !== 0 && p.ready !== 1) return "ready flag invalid";
  if (p.projected !== 0 && p.projected !== 1) return "projected flag invalid";
  for (let s = 0; s < S; s++) {
    const st = p.status[s]!;
    if (st > SLOT_TOMB) return `slot ${s}: bad status ${st}`;
    if (s === 0 && st !== SLOT_FREE) return "slot 0 must stay unused";
    if (st !== SLOT_FREE && s > p.hwm) return `slot ${s} used above hwm ${p.hwm}`;
    if (st === SLOT_TOMB && s === POLITY.TRB_SLOT) return "TRB commons cannot be a tombstone";
    if (st === SLOT_ALIVE) {
      if (p.capital[s]! > provinceCount) return `slot ${s}: capital ${p.capital[s]} beyond map`;
      for (const k of ["legitimacy", "corruption", "taxRate", "balance", "revEMA", "spendEMA", "writtenOff", "phi", "arrears"] as const) if (!Number.isFinite(p[k][s]!)) return `slot ${s}: ${k} not finite`;
      if (p.phi[s]! < 0 || p.phi[s]! > 1 || p.arrears[s]! < 0 || p.arrears[s]! > 1) return `slot ${s}: phi/arrears out of 0..1`;
      if (p.revEMA[s]! < 0 || p.spendEMA[s]! < 0 || p.writtenOff[s]! < 0) return `slot ${s}: revEMA/spendEMA/writtenOff negative`;
      if (p.ready && s !== POLITY.TRB_SLOT) {   // finance invariants (M3.1): hard debt cap and tax-rate band
        if (p.balance[s]! < -FIN.DEBT_YEARS * p.revEMA[s]! - 1e-6 * (1 + p.revEMA[s]!)) return `slot ${s}: debt exceeds the cap`;
        if (p.taxRate[s]! < FIN.TAX_MIN - 1e-6 || p.taxRate[s]! > FIN.TAX_MAX + 1e-6) return `slot ${s}: taxRate outside its band`;
      }
      if (p.legitimacy[s]! < 0 || p.legitimacy[s]! > 100) return `slot ${s}: legitimacy out of range`;
      if (p.corruption[s]! < 0 || p.corruption[s]! > 1) return `slot ${s}: corruption out of range`;
      if (p.rulerAdmin[s]! > 10) return `slot ${s}: ruler admin > 10`;
      if (p.regency[s]! > 1 || p.crisis[s]! > 1) return `slot ${s}: flag not 0/1`;
      if ((p.crisis[s]! === 1) !== (p.crisisMonths[s]! > 0)) return `slot ${s}: crisis flag and crisisMonths disagree`;
      if (p.rulerHouse[s]! >= POLITY.MAX_HOUSES || (p.rulerHouse[s]! && !p.houseStatus[p.rulerHouse[s]!])) return `slot ${s}: ruler house ${p.rulerHouse[s]} is not an issued house`;
    }
  }
  if (p.heirCount < 0 || p.heirCount > POLITY.MAX_PERSONS) return "heirCount out of range";
  const perPolity = new Uint8Array(S);
  for (let i = 0; i < p.heirCount; i++) {
    const s = p.heirPolity[i]!;
    if (!isCurrent(p, s, p.heirGen[i]!)) return `heir ${i}: stale or invalid polity reference`;
    if (++perPolity[s]! > POLITY.MAX_HEIRS) return `polity ${s} has more than ${POLITY.MAX_HEIRS} heirs`;
    if (p.heirAdmin[i]! > 10) return `heir ${i}: admin > 10`;
    if (!p.houseStatus[p.heirHouse[i]!]) return `heir ${i}: house ${p.heirHouse[i]} is not an issued house`;
  }
  if (p.houseHwm < 0 || p.houseHwm >= POLITY.MAX_HOUSES) return "houseHwm out of range";
  for (let h = 0; h < POLITY.MAX_HOUSES; h++) { if (p.houseStatus[h]! > 1) return `house ${h}: bad status`; if (p.houseStatus[h] && h > p.houseHwm) return `house ${h} above houseHwm`; if (h === 0 && p.houseStatus[0]) return "house 0 must stay unused"; }
  if (p.claimCount < 0 || p.claimCount > POLITY.MAX_CLAIMS) return "claimCount out of range";
  const perHolder = new Uint8Array(S);
  for (let i = 0; i < p.claimCount; i++) {
    const h = p.claimHolder[i]!;
    if (!isCurrent(p, h, p.claimHolderGen[i]!)) return `claim ${i}: stale or invalid holder`;
    if (++perHolder[h]! > POLITY.MAX_CLAIMS_PER_HOLDER) return `holder ${h} has more than ${POLITY.MAX_CLAIMS_PER_HOLDER} claims`;
    if (p.claimProvince[i]! < 1 || p.claimProvince[i]! > provinceCount) return `claim ${i}: province ${p.claimProvince[i]} not on the map`;
    const st = p.claimStrength[i]!; if (!Number.isFinite(st) || st < 0 || st > 100) return `claim ${i}: strength out of range`;
  }
  for (let i = 0; i < p.stabMod.length; i++) {
    if (!Number.isFinite(p.stabMod[i]!) || p.stabMod[i]! < -25 || p.stabMod[i]! > 10) return `province ${i + 1}: stabMod out of bounds`;
  }
  for (const k of ["capacityOverflow", "personOverflow", "houseOverflow", "claimEvictions"] as const) if (!Number.isInteger(p[k]) || p[k] < 0) return `${k} invalid`;
  return "";
}

/** Cross-table consistency (ready worlds): house counters equal the real members (ruler + living heirs) and rulers; every alive non-TRB state has a ruler house. "" if consistent. */
export function polityConsistencyError(p: PolityState): string {
  const members = new Uint32Array(POLITY.MAX_HOUSES), ruling = new Uint32Array(POLITY.MAX_HOUSES);
  for (let s = 1; s < POLITY.MAX_SLOTS; s++) if (p.status[s] === SLOT_ALIVE && s !== POLITY.TRB_SLOT) { const h = p.rulerHouse[s]!; if (!h) return `slot ${s}: alive state without a ruler house`; members[h] = members[h]! + 1; ruling[h] = ruling[h]! + 1; }
  for (let i = 0; i < p.heirCount; i++) members[p.heirHouse[i]!] = members[p.heirHouse[i]!]! + 1;
  for (let h = 1; h < POLITY.MAX_HOUSES; h++) {
    if (!p.houseStatus[h]) { if (members[h]) return `house ${h}: members but not issued`; continue; }
    if (p.houseMembers[h] !== members[h]) return `house ${h}: houseMembers ${p.houseMembers[h]} but ${members[h]} real members`;
    if (p.houseRuling[h] !== ruling[h]) return `house ${h}: houseRuling ${p.houseRuling[h]} but ${ruling[h]} rulers`;
  }
  return "";
}
