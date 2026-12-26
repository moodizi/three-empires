/** Hosts implement these. The simulation never imports a concrete implementation. */
export interface SaveStore {
  list(): Promise<string[]>;
  read(slot: string): Promise<string | null>;
  write(slot: string, data: string): Promise<void>;
  remove(slot: string): Promise<void>;
}
export interface AssetLoader {
  loadJSON<T>(path: string): Promise<T>;
  loadBinary(path: string): Promise<ArrayBuffer>;
}
