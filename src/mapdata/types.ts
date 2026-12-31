/** Map data model. Pure data + a loader that reads through an AssetLoader, so any front-end (browser, Godot bridge, tests) can use it.
 *  Nothing here knows how many provinces exist: every array is sized from the loaded data. */
import type { AssetLoader } from "../platform/interfaces";

export const OUTLAND = 0x8000;        // raster value for land outside the current playable scope
export type Confidence = "consensus" | "approximate" | "disputed" | "conjectural" | "documented";

export interface Province {
  id: number; key: string; name: string; region: string; terrain: string; seat: string; basis: string;
  confidence: Confidence; note: string; area_km2: number; coastal: boolean;
  centroid: [number, number]; label: [number, number]; inradius: number;
  bbox: [number, number, number, number];
  neighbors: Record<string, number>;
}
export interface Country { tag: string; name: string; kind: string; color: string; confidence: Confidence; note: string }
export interface OwnershipRecord { key: string; owner: string; confidence: Confidence; note: string }
export interface MapMeta {
  projection: { bounds: [number, number, number, number]; ppd: number; kx: number; width: number; height: number };
  raster: { file: string; width: number; height: number; scale: number };
  regions: Record<string, string>;
  basis_legend: Record<string, string>;
}
export interface BorderLine { a: number; b: number; pts: number[] }   // b>0 neighbour province, 0 = out-of-scope frontier, -1 = coast
export interface Basemap {
  land: number[][][]; lakes: { rings: number[][]; name: string }[];
  rivers: { pts: number[]; rank: number; name: string }[];
  relief: { desert: number[][][]; mountain: number[][][]; plateau: number[][][] };
}
export interface TradeNode { id: string; name: string; province: number; kind: string; lon: number; lat: number; confidence: Confidence; note: string }
export interface TradeEdge { a: number; b: number; kind: string; family: string; distance_km: number; cost: number; capacity: number; season_ab: number; season_ba: number; confidence: Confidence; note: string }
export interface TradeData {
  graph: { nodes: TradeNode[]; edges: TradeEdge[] };
  demands: { _note: string; demands: { from: string; to: string; volume: number }[] };
}
export interface EconFile { version: number; basis: string; note: string; fields: string[]; provinces: number[][] }
export interface CapitalsFile { scenario: number; status: string; capitals: { tag: string; capital_province: number; seat: string; confidence: string; rationale: string; basis: string; alternative_province?: number }[] }
export interface MapData {
  meta: MapMeta;
  provinces: Province[];                 // index = position; ids are explicit and need not be contiguous
  provinceById: Map<number, Province>;
  maxId: number;
  countries: Country[];
  ownership: Record<string, OwnershipRecord>;
  raster: { width: number; height: number; scale: number; ids: Uint16Array };
  borders: BorderLine[];
  basemap: Basemap;
  trade: TradeData;
  capitals: CapitalsFile;                // M3 capitals at the scenario start (proposed/approved list with confidence labels; see data/polity)
  econ: EconFile;                        // M2 provincial economy inputs: modelling assumptions, not sourced estimates
}

/** Decode run-length data: u16le pairs (value, run). */
export function decodeRle(buf: ArrayBuffer, total: number): Uint16Array {
  const dv = new DataView(buf), out = new Uint16Array(total);
  let pos = 0;
  for (let i = 0; i + 3 < dv.byteLength; i += 4) {
    const v = dv.getUint16(i, true), n = dv.getUint16(i + 2, true);
    if (pos + n > total) throw new Error("raster data longer than declared size");
    if (v) out.fill(v, pos, pos + n);
    pos += n;
  }
  if (pos !== total) throw new Error(`raster data length ${pos} != ${total}`);
  return out;
}

export async function loadMapData(loader: AssetLoader, base = "data/"): Promise<MapData> {
  const [map, borders, basemap, trade, econ, capitals] = await Promise.all([
    loader.loadJSON<any>(base + "map.json"), loader.loadJSON<any>(base + "borders.json"),
    loader.loadJSON<Basemap>(base + "basemap.json"), loader.loadJSON<TradeData>(base + "trade.json"), loader.loadJSON<EconFile>(base + "econ.json"), loader.loadJSON<CapitalsFile>(base + "capitals.json"),
  ]);
  const r = map.raster as MapMeta["raster"];
  const bin = await loader.loadBinary(base + r.file);
  const provinces: Province[] = map.provinces;
  const provinceById = new Map<number, Province>(); let maxId = 0;
  for (const p of provinces) { provinceById.set(p.id, p); if (p.id > maxId) maxId = p.id; }
  if (maxId >= OUTLAND) throw new Error("province ids must be below 32768");
  return {
    meta: { projection: map.projection, raster: r, regions: map.regions, basis_legend: map.basis_legend },
    provinces, provinceById, maxId, countries: map.countries, ownership: map.ownership.records,
    raster: { width: r.width, height: r.height, scale: r.scale, ids: decodeRle(bin, r.width * r.height) },
    borders: borders.borders, basemap, trade, econ, capitals,
  };
}

/** Lon/lat <-> map units, from the projection stored in the data (never hard-coded). */
export function makeProjection(p: MapMeta["projection"]) {
  const [lonMin, , , latMax] = p.bounds;
  return {
    toUnits(lon: number, lat: number): [number, number] { return [(lon - lonMin) * p.ppd * p.kx, (latMax - lat) * p.ppd]; },
    toLonLat(x: number, y: number): [number, number] { return [x / (p.ppd * p.kx) + lonMin, latMax - y / p.ppd]; },
  };
}
