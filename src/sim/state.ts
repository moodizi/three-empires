import { STATE_SCHEMA_VERSION, type TradeState, type WorldState } from "./types";

export function emptyTrade(edgeCount: number): TradeState {
  return { edgeCount, security: new Uint8Array(edgeCount).fill(100), infra: new Uint8Array(edgeCount).fill(40),
    closed: new Uint8Array(edgeCount), flow: new Float32Array(edgeCount), routeSig: new Uint32Array(0) };
}

export function createWorld(seed: number, provinceCount: number, initialOwner?: ArrayLike<number>, edgeCount = 0): WorldState {
  const owner = new Uint16Array(provinceCount);
  if (initialOwner) for (let i = 0; i < provinceCount; i++) owner[i] = initialOwner[i] ?? 0;
  return {
    schemaVersion: STATE_SCHEMA_VERSION,
    seed: seed >>> 0,
    rngState: seed >>> 0,
    tick: 0,
    provinceCount,
    provinceOwner: owner,
    provinceStability: new Uint8Array(provinceCount).fill(50),
    trade: emptyTrade(edgeCount),
  };
}

/** Append provinces (ids oldCount..newCount-1). Existing ids and their data are untouched, so the map can grow
 *  beyond 150 without any change to systems or saves. New provinces start unowned with default stability. */
export function growWorld(state: WorldState, newCount: number): void {
  if (newCount < state.provinceCount) throw new Error("provinces cannot be removed; retire ids in data instead");
  const old = state.provinceCount;
  const owner = new Uint16Array(newCount); owner.set(state.provinceOwner);
  const stab = new Uint8Array(newCount).fill(50); stab.set(state.provinceStability);
  state.provinceOwner = owner; state.provinceStability = stab; state.provinceCount = newCount;
  void old;
}
