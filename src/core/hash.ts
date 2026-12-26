/** Deterministic state hash (FNV-1a over canonical JSON). Used by determinism and save/load tests. */
export function hashState(state: unknown): string {
  const json = JSON.stringify(state, (_k, v) =>
    ArrayBuffer.isView(v) ? { __ta: Array.from(v as unknown as ArrayLike<number>) } : v);
  let h = 0x811c9dc5;
  for (let i = 0; i < json.length; i++) {
    h ^= json.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}
