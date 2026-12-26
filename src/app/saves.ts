import type { SaveStore } from "../platform/interfaces";
export interface SlotMeta { slot: string; savedAt: number; tick: number; dateText: string }
interface Row extends SlotMeta { data: string }

/** IndexedDB save store (browser adapter for the portable SaveStore interface). */
export class IdbSaveStore implements SaveStore {
  private db: Promise<IDBDatabase> | null = null;
  available = true;
  private open(): Promise<IDBDatabase> {
    if (!this.db) this.db = new Promise<IDBDatabase>((res, rej) => {
      try {
        const rq = indexedDB.open("three-empires", 1);
        rq.onupgradeneeded = () => { rq.result.createObjectStore("saves", { keyPath: "slot" }); };
        rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error ?? new Error("IndexedDB error")); rq.onblocked = () => rej(new Error("IndexedDB blocked"));
      } catch (e) { rej(e); }
    }).catch((e) => { this.available = false; this.db = null; throw e; });
    return this.db!;
  }
  private tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    return this.open().then((db) => new Promise<T>((res, rej) => { const rq = fn(db.transaction("saves", mode).objectStore("saves")); rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error); }));
  }
  async list(): Promise<string[]> { return (await this.tx("readonly", (s) => s.getAllKeys())).map(String); }
  async listMeta(): Promise<SlotMeta[]> { const rows = await this.tx<Row[]>("readonly", (s) => s.getAll()); return rows.map(({ slot, savedAt, tick, dateText }) => ({ slot, savedAt, tick, dateText })); }
  async read(slot: string): Promise<string | null> { const r = await this.tx<Row | undefined>("readonly", (s) => s.get(slot)); return r ? r.data : null; }
  async write(slot: string, data: string, meta?: { tick: number; dateText: string }): Promise<void> { await this.tx("readwrite", (s) => s.put({ slot, savedAt: Date.now(), tick: meta?.tick ?? 0, dateText: meta?.dateText ?? "", data } satisfies Row)); }
  async remove(slot: string): Promise<void> { await this.tx("readwrite", (s) => s.delete(slot)); }
}
