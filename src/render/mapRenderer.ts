import { OUTLAND, makeProjection, type MapData } from "../mapdata/types";
import { Camera, ease } from "./camera";
import { TiledLines, type TileSet } from "./tiled";
import { activeWidth, capacityTiers, idleWidth, type Tier } from "./tradeStyle";
import { OUTLAND_COLOR, PARCHMENT, TERRAIN, css, hexToRgb, mix, pack, type RGB } from "./palette";
import { boxBlur, composeRelief, composeShelf, heightProxy, hillshade, type ReliefMasks } from "./relief";

export interface Overlays { political: boolean; terrain: boolean; trade: boolean }
/** What the trade overlay needs from the simulation, by reference (read-only). */
/** `volume` is what route width represents. Today the app passes nothing and the simulation's flow (from placeholder test demands) is used;
 *  a future economy supplies its realised trade volume here. */
export interface TradeView { flow: Float32Array; security: Uint8Array; closed: Uint8Array; volume?: Float32Array }

const SERIF = '"Palatino Linotype", Palatino, "Iowan Old Style", "Book Antiqua", Georgia, serif';
const SEA_A = "#1d3a4f", SEA_B = "#26506a";

interface PolityLabel { idx: number; name: string; x: number; y: number; area: number }

export class MapRenderer {
  readonly camera: Camera;
  private ctx: CanvasRenderingContext2D;
  private dpr = 1;
  private proj: ReturnType<typeof makeProjection>;
  private W: number; private H: number; private S: number;
  // fill layer (hi-res, land only)
  private fill: HTMLCanvasElement; private fillCtx: CanvasRenderingContext2D; private fillImg: ImageData; private fill32: Uint32Array;
  private fillDirty = true;
  private patterns: { mountain: CanvasPattern; desert: CanvasPattern; plateau: CanvasPattern } | null = null;
  private seaPattern: CanvasPattern | null = null;
  // relief + coastal shelf (built once, shortly after the first frame; see relief.ts for what they do and do not represent)
  private relief: CanvasImageSource | null = null; private shelf: CanvasImageSource | null = null; reliefBuildMs = 0; reliefSource: "none" | "baked" | "computed" = "none";
  // vector layers
  private coastLines = new TiledLines(); private coastTiles: TileSet = new Map();
  private borderLines = new TiledLines(); private tileProv: TileSet = new Map(); private tilePolity: TileSet = new Map(); private tileFront: TileSet = new Map();
  private lakesPath = new Path2D(); private riverPaths: { path: Path2D; rank: number }[] = [];
  private byProvince = new Map<number, number[]>();
  private reliefPaths: { mountain: Path2D; desert: Path2D; plateau: Path2D } = { mountain: new Path2D(), desert: new Path2D(), plateau: new Path2D() };
  // state
  private owner: ArrayLike<number> = [];
  private colors: RGB[] = [];
  overlays: Overlays = { political: true, terrain: false, trade: false };
  private selected = 0; private selOutline: Path2D | null = null; private selTint: { c: HTMLCanvasElement; x: number; y: number; w: number; h: number } | null = null;
  private focusPolity = 0;
  private trade: TradeView | null = null;
  private tradeNodes: { x: number; y: number; name: string; kind: string }[] = [];
  private tradeEdges: { a: number; b: number; kind: string; cx: number; cy: number; path: Path2D; tier: Tier }[] = [];
  private cityRank: number[] = []; private provOrder: number[] = []; private regionLabels: { name: string; x: number; y: number; area: number }[] = [];
  private movingUntil = 0; private wasLite = false; private dprCap = 2; private emaMs = 0; private liteFrames = 0;
  private counts = new Map<number, number>(); private polityLabels: PolityLabel[] = [];
  private textW = new Map<string, number>();
  // animation / scheduling
  private raf = 0; private needs = true; private anim: { t0: number; ms: number; from: [number, number, number]; to: [number, number, number] } | null = null;
  private vel: [number, number] = [0, 0]; private lastT = 0;
  onViewChange: (() => void) | null = null;
  lastDrawMs = 0;

  constructor(private canvas: HTMLCanvasElement, private data: MapData) {
    const p = data.meta.projection; this.W = p.width; this.H = p.height; this.S = data.raster.scale;
    this.proj = makeProjection(p);
    this.camera = new Camera(this.W, this.H);
    this.ctx = canvas.getContext("2d", { alpha: false })!;
    this.fill = document.createElement("canvas"); this.fill.width = data.raster.width; this.fill.height = data.raster.height;
    this.fillCtx = this.fill.getContext("2d")!;
    this.fillImg = this.fillCtx.createImageData(data.raster.width, data.raster.height); this.fill32 = new Uint32Array(this.fillImg.data.buffer);
    this.buildVectors(); this.buildPatterns(); const compute = () => { const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => void }).requestIdleCallback, f = () => { try { this.buildRelief(); this.reliefSource = "computed"; } catch { /* relief is cosmetic: never block the map */ } this.cacheDirty = true; this.needs = true; }; if (ric) ric(f, { timeout: 2500 }); else setTimeout(f, 1200); };
    if (/[?&]nobaked\b/.test(location.search)) compute(); else this.loadBaked().then((ok) => { if (!ok) compute(); })
    this.tradeNodes = data.trade.graph.nodes.map((n) => { const [x, y] = this.proj.toUnits(n.lon, n.lat); return { x, y, name: n.name, kind: n.kind }; });
    this.tradeEdges = data.trade.graph.edges.map((e, i) => {
      const A = this.tradeNodes[e.a]!, B = this.tradeNodes[e.b]!; const mx = (A.x + B.x) / 2, my = (A.y + B.y) / 2;
      const dx = B.x - A.x, dy = B.y - A.y; const k = e.kind === "sea" ? 0.14 * (i % 2 ? 1 : -1) : 0;
      const cx = mx - dy * k, cy = my + dx * k; const path = new Path2D(); path.moveTo(A.x, A.y); if (e.kind === "sea") path.quadraticCurveTo(cx, cy, B.x, B.y); else path.lineTo(B.x, B.y);
      return { a: e.a, b: e.b, kind: e.kind, cx, cy, path, tier: 1 as Tier };
    });
    const tiers = capacityTiers(data.trade.graph.edges.map((e) => e.capacity)); tiers.forEach((t, i) => { this.tradeEdges[i]!.tier = t; });
    // settlement importance = number of trade links (a property of the candidate network, not a population claim); ranks are quantiles of the data
    const deg = new Array<number>(this.tradeNodes.length).fill(0); for (const e of data.trade.graph.edges) { deg[e.a]!++; deg[e.b]!++; }
    const order = deg.map((d, i) => i).sort((a, b) => deg[b]! - deg[a]! || a - b); this.cityRank = new Array(deg.length).fill(3);
    order.forEach((n, pos) => { const q = pos / order.length; this.cityRank[n] = q < 0.2 ? 0 : q < 0.45 ? 1 : q < 0.75 ? 2 : 3; });
    this.provOrder = data.provinces.map((_, i) => i).sort((a, b) => data.provinces[b]!.inradius - data.provinces[a]!.inradius);
  }

  // ---------- setup ----------
  private buildVectors() {
    const d = this.data;
    for (const ring of d.basemap.land.flat()) this.coastLines.add(ring, 0, true);
    this.coastTiles = this.coastLines.build(() => true);
    d.borders.forEach((b, i) => {
      let arr = this.byProvince.get(b.a); if (!arr) { arr = []; this.byProvince.set(b.a, arr); } arr.push(i);
      if (b.b > 0) { let arr2 = this.byProvince.get(b.b); if (!arr2) { arr2 = []; this.byProvince.set(b.b, arr2); } arr2.push(i); }
      if (b.b >= 0) this.borderLines.add(b.pts, i);
    });
    for (const lk of d.basemap.lakes) { const r = lk.rings[0]!; this.lakesPath.moveTo(r[0]!, r[1]!); for (let i = 2; i < r.length; i += 2) this.lakesPath.lineTo(r[i]!, r[i + 1]!); this.lakesPath.closePath(); }
    for (const rank of [3, 5, 8]) this.riverPaths.push({ path: new Path2D(), rank });
    for (const rv of d.basemap.rivers) {
      const tgt = this.riverPaths.find((r) => rv.rank <= r.rank)!.path; tgt.moveTo(rv.pts[0]!, rv.pts[1]!);
      for (let i = 2; i < rv.pts.length; i += 2) tgt.lineTo(rv.pts[i]!, rv.pts[i + 1]!);
    }
    for (const k of ["mountain", "desert", "plateau"] as const) {
      for (const poly of d.basemap.relief[k]) for (const r of poly) { const P = this.reliefPaths[k]; P.moveTo(r[0]!, r[1]!); for (let i = 2; i < r.length; i += 2) P.lineTo(r[i]!, r[i + 1]!); P.closePath(); }
    }
  }
  /** Pre-baked relief/shelf images (tools/bake_relief.mjs), served from data/ and precached: decoding costs a few ms instead of the ~0.1-0.5 s computation. Resolves false if either is missing or fails. */
  private async loadBaked(): Promise<boolean> {
    const load = (u: string) => new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error(u)); i.src = u; });
    try {
      const t0 = performance.now(), [r, sh] = await Promise.all([load("data/relief.png"), load("data/shelf.png")]);
      if (r.width !== sh.width || r.height !== sh.height) return false;
      this.relief = r; this.shelf = sh; this.reliefSource = "baked"; this.reliefBuildMs = performance.now() - t0; this.cacheDirty = true; this.needs = true; return true;
    } catch { return false; }
  }
  /** For the bake tool only: force the computation and return both layers as PNG data URLs. */
  exportRelief(): { relief: string; shelf: string } { this.buildRelief(); return { relief: (this.relief as HTMLCanvasElement).toDataURL("image/png"), shelf: (this.shelf as HTMLCanvasElement).toDataURL("image/png") }; }
  /** Rasterise the real relief regions and the land mask at 1 pixel per map unit and derive the shaded relief layer and the coastal shelf (relief.ts). */
  private buildRelief() {
    const t0 = performance.now(), ppu = 0.5, w = Math.round(this.W * ppu), h = Math.round(this.H * ppu), R = this.data.raster, k = this.S / ppu;   // grid at 0.5 px per map unit: 4x cheaper, the layer is soft anyway
    const cv = document.createElement("canvas"); cv.width = w; cv.height = h; const c = cv.getContext("2d", { willReadFrequently: true })!;
    const maskOf = (path: Path2D): Uint8Array => { c.setTransform(ppu, 0, 0, ppu, 0, 0); c.clearRect(0, 0, this.W, this.H); c.fillStyle = "#000"; c.fill(path, "evenodd"); const d = c.getImageData(0, 0, w, h).data, m = new Uint8Array(w * h); for (let i = 0; i < m.length; i++) m[i] = d[i * 4 + 3]! > 127 ? 1 : 0; return m; };
    const land = new Uint8Array(w * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) land[y * w + x] = R.ids[Math.min(R.height - 1, Math.floor(y * k)) * R.width + Math.min(R.width - 1, Math.floor(x * k))] ? 1 : 0;
    const m: ReliefMasks = { mountain: maskOf(this.reliefPaths.mountain), plateau: maskOf(this.reliefPaths.plateau), desert: maskOf(this.reliefPaths.desert), land };
    const H = heightProxy(m, w, h, ppu), shade = hillshade(H, w, h), des = new Float32Array(w * h); for (let i = 0; i < des.length; i++) des[i] = m.desert[i]! ? 1 : 0; boxBlur(des, w, h, 2, 2);
    const toCanvas = (rgba: Uint8ClampedArray) => { const o = document.createElement("canvas"); o.width = w; o.height = h; o.getContext("2d")!.putImageData(new ImageData(rgba as unknown as Uint8ClampedArray<ArrayBuffer>, w, h), 0, 0); return o; };
    this.relief = toCanvas(composeRelief(m, H, shade, des, w, h)); this.shelf = toCanvas(composeShelf(land, w, h, 10 * ppu));
    this.reliefBuildMs = performance.now() - t0;
  }
  private tile(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void) { const c = document.createElement("canvas"); c.width = w; c.height = h; draw(c.getContext("2d")!); return c; }
  private buildPatterns() {
    const ctx = this.ctx;
    const mount = this.tile(16, 14, (c) => { c.strokeStyle = "rgba(70,50,30,.55)"; c.lineWidth = 1.2; c.beginPath(); c.moveTo(3, 11); c.lineTo(8, 4); c.lineTo(13, 11); c.stroke(); });
    const des = this.tile(10, 10, (c) => { c.fillStyle = "rgba(120,80,30,.5)"; c.fillRect(2, 2, 1.4, 1.4); c.fillRect(7, 6, 1.4, 1.4); });
    const plat = this.tile(14, 8, (c) => { c.strokeStyle = "rgba(90,70,40,.35)"; c.lineWidth = 1; c.beginPath(); c.moveTo(0, 4); c.lineTo(14, 4); c.stroke(); });
    this.patterns = { mountain: ctx.createPattern(mount, "repeat")!, desert: ctx.createPattern(des, "repeat")!, plateau: ctx.createPattern(plat, "repeat")! };
    const sea = this.tile(220, 220, (c) => {
      c.strokeStyle = "rgba(190,220,235,.07)"; c.lineWidth = 1.2;
      for (let y = 18; y < 220; y += 44) for (let x = -10; x < 230; x += 70) { c.beginPath(); c.moveTo(x, y); c.quadraticCurveTo(x + 17, y - 7, x + 35, y); c.quadraticCurveTo(x + 52, y + 7, x + 70, y); c.stroke(); }
    });
    this.seaPattern = ctx.createPattern(sea, "repeat");
  }
  /** Pixel counts per province -> area in map units^2, and polity label positions. */
  private buildPolityStats() {
    const ids = this.data.raster.ids; const cnt = new Uint32Array(OUTLAND + 1);
    for (let i = 0; i < ids.length; i++) cnt[ids[i]!]!++;
    for (const p of this.data.provinces) this.counts.set(p.id, cnt[p.id]! / (this.S * this.S));
    const acc = new Map<string, { a: number; sx: number; sy: number }>();
    for (const p of this.data.provinces) { const a = this.counts.get(p.id) ?? 0; const e = acc.get(p.region) ?? { a: 0, sx: 0, sy: 0 }; e.a += a; e.sx += p.label[0] * a; e.sy += p.label[1] * a; acc.set(p.region, e); }
    for (const [code, e] of acc) { const nm = (this.data.meta.regions[code] ?? code).split(",")[0]!; this.regionLabels.push({ name: nm, x: e.sx / e.a, y: e.sy / e.a, area: e.a }); }
    this.regionLabels.sort((a, b) => b.area - a.area);
  }
  private recomputePolityLabels() {
    const acc = new Map<number, { a: number; sx: number; sy: number; best: { id: number; a: number } }>();
    for (const p of this.data.provinces) {
      const o = this.owner[p.id - 1] ?? 0; if (!o) continue; const a = this.counts.get(p.id) ?? 0;
      let e = acc.get(o); if (!e) { e = { a: 0, sx: 0, sy: 0, best: { id: p.id, a: 0 } }; acc.set(o, e); }
      e.a += a; e.sx += p.label[0] * a; e.sy += p.label[1] * a; if (a > e.best.a) e.best = { id: p.id, a };
    }
    this.polityLabels = [];
    for (const [o, e] of acc) {
      let x = e.sx / e.a, y = e.sy / e.a;
      if (this.ownerAt(x, y) !== o) { const bp = this.data.provinceById.get(e.best.id)!; x = bp.label[0]; y = bp.label[1]; }
      this.polityLabels.push({ idx: o, name: (this.data.countries[o - 1]?.name ?? "").replace(/ \(.*\)/, ""), x, y, area: e.a });
    }
    this.polityLabels.sort((a, b) => b.area - a.area);
  }

  // ---------- state setters ----------
  setOwners(owner: ArrayLike<number>) { this.owner = owner; this.colors = this.data.countries.map((c) => hexToRgb(c.color)); this.rebuildBorderClasses(); this.recomputePolityLabels(); this.fillDirty = true; this.cacheDirty = true; this.requestRender(); }
  setOverlays(o: Overlays) {
    const old = this.overlays; this.overlays = { ...o };
    if (old.political !== o.political) this.rebuildBorderClasses();
    if (old.political !== o.political || old.terrain !== o.terrain) { this.fillDirty = true; this.cacheDirty = true; }
    this.requestRender();
  }
  setTrade(v: TradeView | null) { this.trade = v; if (this.overlays.trade) this.requestRender(); }
  setFocusPolity(idx: number) { this.focusPolity = idx; this.fillDirty = true; this.cacheDirty = true; this.requestRender(); }
  setSelected(id: number) {
    this.selected = id; this.selOutline = null; this.selTint = null;
    if (id) {
      const path = new Path2D();
      for (const i of this.byProvince.get(id) ?? []) { const pts = this.data.borders[i]!.pts; path.moveTo(pts[0]!, pts[1]!); for (let k = 2; k < pts.length; k += 2) path.lineTo(pts[k]!, pts[k + 1]!); }
      this.selOutline = path; this.selTint = this.makeTint(id);
    }
    this.requestRender();
  }
  private makeTint(id: number) {
    const p = this.data.provinceById.get(id); if (!p) return null; const S = this.S, R = this.data.raster, pad = 2;
    const x0 = Math.max(0, Math.floor(p.bbox[0] * S) - pad), y0 = Math.max(0, Math.floor(p.bbox[1] * S) - pad), x1 = Math.min(R.width, Math.ceil(p.bbox[2] * S) + pad), y1 = Math.min(R.height, Math.ceil(p.bbox[3] * S) + pad);
    const w = x1 - x0, h = y1 - y0; const c = document.createElement("canvas"); c.width = w; c.height = h; const cx = c.getContext("2d")!;
    const img = cx.createImageData(w, h); const px = new Uint32Array(img.data.buffer); const col = pack([255, 226, 140], 70);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (R.ids[(y0 + y) * R.width + x0 + x] === id) px[y * w + x] = col;
    cx.putImageData(img, 0, 0); return { c, x: x0 / S, y: y0 / S, w: w / S, h: h / S };
  }
  /** Province id under a screen point, 0 if sea or out-of-scope land. */
  hit(sx: number, sy: number): number {
    const [wx, wy] = this.camera.toWorld(sx, sy); const R = this.data.raster;
    const x = Math.floor(wx * this.S), y = Math.floor(wy * this.S); if (x < 0 || y < 0 || x >= R.width || y >= R.height) return 0;
    const v = R.ids[y * R.width + x]!; return v === OUTLAND ? 0 : v;
  }
  /** Tap target: the province under the finger, or the nearest one within a fingertip's radius (helps on coasts and thin provinces). */
  pick(sx: number, sy: number, tolerance = 14): number {
    const direct = this.hit(sx, sy); if (direct) return direct;
    for (const r of [tolerance * 0.45, tolerance]) {        // nearest ring first; within a ring the most common province wins
      const votes = new Map<number, number>(); let best = 0, bestN = 0;
      for (let k = 0; k < 16; k++) { const a = (k / 16) * Math.PI * 2; const id = this.hit(sx + Math.cos(a) * r, sy + Math.sin(a) * r); if (id) { const n = (votes.get(id) ?? 0) + 1; votes.set(id, n); if (n > bestN) { bestN = n; best = id; } } }
      if (best) return best;
    }
    return 0;
  }
  private ownerAt(wx: number, wy: number): number {
    const R = this.data.raster; const x = Math.floor(wx * this.S), y = Math.floor(wy * this.S); if (x < 0 || y < 0 || x >= R.width || y >= R.height) return 0;
    const v = R.ids[y * R.width + x]!; return v && v !== OUTLAND ? (this.owner[v - 1] ?? 0) : 0;
  }
  private rebuildBorderClasses() {
    const B = this.data.borders, pol = this.overlays.political, own = this.owner;
    this.tileFront = this.borderLines.build((p) => B[p.tag]!.b === 0);
    this.tilePolity = this.borderLines.build((p) => { const b = B[p.tag]!; return b.b > 0 && pol && (own[b.a - 1] ?? 0) !== (own[b.b - 1] ?? 0); });
    this.tileProv = this.borderLines.build((p) => { const b = B[p.tag]!; return b.b > 0 && !(pol && (own[b.a - 1] ?? 0) !== (own[b.b - 1] ?? 0)); });
  }

  // ---------- fill layer ----------
  private lut(): Uint32Array {
    const lut = new Uint32Array(OUTLAND + 1); const o = this.overlays, focus = this.focusPolity;
    for (const p of this.data.provinces) {
      const own = this.owner[p.id - 1] ?? 0; const terr = TERRAIN[p.terrain] ?? PARCHMENT;
      let c: RGB = PARCHMENT;
      if (o.political && own) { const pc = this.colors[own - 1] ?? PARCHMENT; c = o.terrain ? mix(pc, terr, 0.28) : pc; }
      else if (o.terrain) c = terr;
      if (focus && own !== focus) c = mix(c, [150, 142, 124], 0.62);
      lut[p.id] = pack(c);
    }
    lut[OUTLAND] = pack(OUTLAND_COLOR); return lut;
  }
  private rebuildFill() {
    const ids = this.data.raster.ids, px = this.fill32, lut = this.lut();
    for (let i = 0; i < ids.length; i++) px[i] = lut[ids[i]!]!;
    this.fillCtx.putImageData(this.fillImg, 0, 0);
    this.fillDirty = false;
  }

  // ---------- viewport / loop ----------
  resize() {
    const r = this.canvas.getBoundingClientRect(); this.dpr = Math.min(window.devicePixelRatio || 1, this.dprCap);
    const first = this.camera.vw <= 1;
    this.canvas.width = Math.round(r.width * this.dpr); this.canvas.height = Math.round(r.height * this.dpr);
    this.camera.setViewport(r.width, r.height); this.cacheDirty = true;
    if (first) this.resetView(false);
    this.requestRender();
  }
  /** Contain the whole map; on a portrait screen start closer so the map is usable. */
  resetView(animate = true) {
    const c = this.camera; const fit = c.fitScale(); const portrait = c.vw < c.vh;
    const s = portrait ? fit * 2.4 : fit; const cx = portrait ? this.W * 0.5 : this.W / 2, cy = this.H * 0.5;
    if (animate) this.flyTo(cx, cy, s, 600); else { c.scale = s; c.cx = cx; c.cy = cy; c.clamp(); }
    this.requestRender();
  }
  flyTo(cx: number, cy: number, scale: number, ms = 500) {
    const c = this.camera; this.vel = [0, 0];
    this.anim = { t0: performance.now(), ms, from: [c.cx, c.cy, c.scale], to: [cx, cy, scale] }; this.requestRender();
  }
  focusProvince(id: number, bottomInset = 0) {
    const p = this.data.provinceById.get(id); if (!p) return; const [x0, y0, x1, y1] = p.bbox; const f = this.camera.fitRect(x0, y0, x1, y1, 40, bottomInset);
    this.flyTo(f.cx, f.cy, Math.min(f.scale, 6), 650);
  }
  focusPolityView(idx: number, bottomInset = 0) {
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (const p of this.data.provinces) if ((this.owner[p.id - 1] ?? 0) === idx) { x0 = Math.min(x0, p.bbox[0]); y0 = Math.min(y0, p.bbox[1]); x1 = Math.max(x1, p.bbox[2]); y1 = Math.max(y1, p.bbox[3]); }
    if (x0 > x1) return; const f = this.camera.fitRect(x0, y0, x1, y1, 30, bottomInset); this.flyTo(f.cx, f.cy, f.scale, 700);
  }
  /** Make a world point visible above a bottom sheet if it is hidden behind it. */
  revealPoint(wx: number, wy: number, bottomInset: number, rightInset = 0) {
    const c = this.camera; const [sx, sy] = c.toScreen(wx, wy); const usableH = c.vh - bottomInset, usableW = c.vw - rightInset;
    if (sy > usableH - 30 || sy < 70 || sx < 20 || sx > usableW - 20) { const [tx, ty] = c.toWorld(usableW / 2, usableH / 2); this.flyTo(c.cx + (wx - tx), c.cy + (wy - ty), c.scale, 450); }
  }
  fling(vx: number, vy: number) { this.anim = null; this.vel = [vx, vy]; this.requestRender(); }
  cancelAnim() { this.anim = null; this.vel = [0, 0]; }
  requestRender() { this.needs = true; if (!this.raf) this.raf = requestAnimationFrame((t) => this.frame(t)); }
  private frame(t: number) {
    this.raf = 0; const dt = this.lastT ? Math.min(50, t - this.lastT) : 16; this.lastT = t; let moving = false;
    if (this.anim) {
      const a = this.anim, k = ease((t - a.t0) / a.ms), c = this.camera;
      // interpolate scale geometrically so zoom feels even
      const s = a.from[2] * Math.pow(a.to[2] / a.from[2], k); c.scale = s; c.cx = a.from[0] + (a.to[0] - a.from[0]) * k; c.cy = a.from[1] + (a.to[1] - a.from[1]) * k; c.clamp();
      if (t - a.t0 >= a.ms) this.anim = null; moving = true; this.onViewChange?.();
    } else if (Math.abs(this.vel[0]) > 0.02 || Math.abs(this.vel[1]) > 0.02) {
      this.camera.panBy(this.vel[0] * dt, this.vel[1] * dt); const d = Math.pow(0.94, dt / 16); this.vel = [this.vel[0] * d, this.vel[1] * d]; moving = true; this.onViewChange?.();
    }
    const now = performance.now(); if (now < this.movingUntil) moving = true;
    if (!moving && this.wasLite) this.needs = true;            // finish with one full-quality frame
    if (this.needs || moving) {
      this.needs = false; const t0 = performance.now(); this.draw(moving); const ms = performance.now() - t0; this.lastDrawMs = ms; this.wasLite = moving;
      if (moving) { this.emaMs = this.emaMs * 0.9 + ms * 0.1; if (++this.liteFrames > 25 && this.emaMs > 26 && this.dprCap > 1.01) { this.dprCap = Math.max(1, this.dprCap - 0.5); this.emaMs = 0; this.liteFrames = 0; this.resize(); } }
    }
    if (moving) this.raf = requestAnimationFrame((tt) => this.frame(tt)); else this.lastT = 0;
  }
  /** Called by input while a finger or wheel is moving the map: drawing drops decorative detail until the motion stops. */
  markMoving(ms = 140) { this.movingUntil = performance.now() + ms; this.requestRender(); }

  // ---------- drawing ----------
  /** Static world layers (sea, land fill, lakes, rivers, borders, coast) are painted into an off-screen cache that is larger than the screen.
   *  Panning only shifts the cache; it is repainted when the zoom settles, the view leaves it, or the data it shows changes. */
  private cache: { cv: HTMLCanvasElement; x0: number; y0: number; x1: number; y1: number; s: number; dpr: number } | null = null; private cacheDirty = true;
  private buildCache() {
    const cam = this.camera, dpr = this.dpr, s = cam.scale; let m = 0.35;
    while ((cam.vw * (1 + 2 * m)) * (cam.vh * (1 + 2 * m)) * dpr * dpr > 9e6 && m > 0.05) m -= 0.05;      // keep the cache well inside iOS canvas memory limits
    const cw = cam.vw * (1 + 2 * m), ch = cam.vh * (1 + 2 * m); const W = Math.ceil(cw * dpr), H = Math.ceil(ch * dpr);
    let cv = this.cache?.cv; if (!cv) cv = document.createElement("canvas"); if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const g = cv.getContext("2d", { alpha: false })!; this.paintStatic(g, dpr, W / dpr, H / dpr, cam.cx, cam.cy, s);
    this.cache = { cv, x0: cam.cx - W / dpr / 2 / s, x1: cam.cx + W / dpr / 2 / s, y0: cam.cy - H / dpr / 2 / s, y1: cam.cy + H / dpr / 2 / s, s, dpr }; this.cacheDirty = false;
  }
  private paintStatic(ctx: CanvasRenderingContext2D, dpr: number, vw: number, vh: number, cx: number, cy: number, s: number) {
    const px = 1 / s;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const g = ctx.createLinearGradient(0, 0, 0, vh); g.addColorStop(0, SEA_B); g.addColorStop(1, SEA_A); ctx.fillStyle = g; ctx.fillRect(0, 0, vw, vh);
    if (this.seaPattern) { ctx.save(); ctx.translate(((vw / 2 - cx * s) % 220) - 220, ((vh / 2 - cy * s) % 220) - 220); ctx.fillStyle = this.seaPattern; ctx.fillRect(0, 0, vw + 440, vh + 440); ctx.restore(); }
    ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * (vw / 2 - cx * s), dpr * (vh / 2 - cy * s));
    const vx0 = cx - vw / 2 / s, vy0 = cy - vh / 2 / s, vx1 = cx + vw / 2 / s, vy1 = cy + vh / 2 / s;
    ctx.lineJoin = "round"; ctx.lineCap = "round";
    if (this.shelf) { ctx.imageSmoothingEnabled = true; ctx.drawImage(this.shelf, 0, 0, this.W, this.H); }
    ctx.strokeStyle = "rgba(150,205,225,.16)"; ctx.lineWidth = 9 * px; this.coastLines.draw(this.coastTiles, ctx, vx0, vy0, vx1, vy1);
    ctx.strokeStyle = "rgba(170,220,235,.18)"; ctx.lineWidth = 4.5 * px; this.coastLines.draw(this.coastTiles, ctx, vx0, vy0, vx1, vy1);
    ctx.imageSmoothingEnabled = true; ctx.drawImage(this.fill, 0, 0, this.W, this.H);
    if (this.relief) { ctx.globalAlpha = this.overlays.terrain ? 1 : 0.55; ctx.drawImage(this.relief, 0, 0, this.W, this.H); ctx.globalAlpha = 1; }
    ctx.fillStyle = SEA_B; ctx.fill(this.lakesPath); ctx.strokeStyle = "rgba(40,30,20,.55)"; ctx.lineWidth = 0.8 * px; ctx.stroke(this.lakesPath);
    ctx.strokeStyle = "rgba(60,110,150,.85)";
    for (const r of this.riverPaths) { if (r.rank > 3 && s < 0.7) continue; if (r.rank > 5 && s < 1.3) continue; ctx.lineWidth = (r.rank <= 3 ? 1.5 : r.rank <= 5 ? 1.0 : 0.7) * px; ctx.stroke(r.path); }
    ctx.strokeStyle = "rgba(60,45,25,.38)"; ctx.lineWidth = 0.9 * px; this.borderLines.draw(this.tileProv, ctx, vx0, vy0, vx1, vy1);
    ctx.strokeStyle = "rgba(80,70,55,.35)"; ctx.lineWidth = 0.9 * px; this.borderLines.draw(this.tileFront, ctx, vx0, vy0, vx1, vy1);
    ctx.strokeStyle = "rgba(240,225,185,.35)"; ctx.lineWidth = 4.2 * px; this.borderLines.draw(this.tilePolity, ctx, vx0, vy0, vx1, vy1);
    ctx.strokeStyle = "rgba(30,18,8,.92)"; ctx.lineWidth = 1.9 * px; this.borderLines.draw(this.tilePolity, ctx, vx0, vy0, vx1, vy1);
    ctx.strokeStyle = "rgba(35,25,15,.85)"; ctx.lineWidth = 1.05 * px; this.coastLines.draw(this.coastTiles, ctx, vx0, vy0, vx1, vy1);
  }
  private draw(lite = false) {
    if (this.fillDirty) { this.rebuildFill(); this.cacheDirty = true; }
    const ctx = this.ctx, cam = this.camera, dpr = this.dpr, s = cam.scale, vw = cam.vw, vh = cam.vh, px = 1 / s;
    const hw = vw / 2 / s, hh = vh / 2 / s; let c = this.cache;
    const covered = !!c && cam.cx - hw >= c.x0 && cam.cx + hw <= c.x1 && cam.cy - hh >= c.y0 && cam.cy + hh <= c.y1;
    const ratio = c ? s / c.s : 1; const sameScale = !!c && Math.abs(ratio - 1) < 0.002;
    if (!c || this.cacheDirty || c.dpr !== dpr || !covered || (!sameScale && !(lite && ratio > 0.7 && ratio < 1.4))) { this.buildCache(); c = this.cache!; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    let bx = (c.x0 - cam.cx) * s + vw / 2, by = (c.y0 - cam.cy) * s + vh / 2; const bw = (c.x1 - c.x0) * s, bh = (c.y1 - c.y0) * s;
    if (!(Math.abs(ratio - 1) < 0.002)) { ctx.fillStyle = SEA_A; ctx.fillRect(0, 0, vw, vh); } else { bx = Math.round(bx * dpr) / dpr; by = Math.round(by * dpr) / dpr; }
    ctx.imageSmoothingEnabled = true; ctx.drawImage(c.cv, bx, by, bw, bh);
    // dynamic layers
    ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * (vw / 2 - cam.cx * s), dpr * (vh / 2 - cam.cy * s));
    const [vx0, vy0] = cam.toWorld(0, 0), [vx1, vy1] = cam.toWorld(vw, vh);
    ctx.lineJoin = "round"; ctx.lineCap = "round";
    if (this.selTint) ctx.drawImage(this.selTint.c, this.selTint.x, this.selTint.y, this.selTint.w, this.selTint.h);
    if (this.overlays.trade) this.drawTrade(ctx, px, vx0, vy0, vx1, vy1);
    if (this.selOutline) { ctx.strokeStyle = "rgba(255,214,120,.35)"; ctx.lineWidth = 7 * px; ctx.stroke(this.selOutline); ctx.strokeStyle = "#ffe08a"; ctx.lineWidth = 2.4 * px; ctx.stroke(this.selOutline); ctx.strokeStyle = "rgba(60,30,0,.7)"; ctx.lineWidth = 0.8 * px; ctx.stroke(this.selOutline); }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); this.drawLabels(ctx, s, vw, vh);
  }

  private drawTrade(ctx: CanvasRenderingContext2D, px: number, vx0: number, vy0: number, vx1: number, vy1: number) {
    const T = this.trade; const vol = T ? (T.volume ?? T.flow) : null; let maxV = 1e-6;
    if (vol) for (let i = 0; i < vol.length; i++) if (vol[i]! > maxV) maxV = vol[i]!;
    const inView = (e: (typeof this.tradeEdges)[number]) => { const A = this.tradeNodes[e.a]!, B = this.tradeNodes[e.b]!; return !(Math.max(A.x, B.x, e.cx) < vx0 || Math.min(A.x, B.x, e.cx) > vx1 || Math.max(A.y, B.y, e.cy) < vy0 || Math.min(A.y, B.y, e.cy) > vy1); };
    ctx.lineCap = "round";
    // pass 1: open-but-idle and closed routes. Major corridors read as solid lines, standard as dashes, minor as dots; sea lanes are pale and long-dashed.
    for (let i = 0; i < this.tradeEdges.length; i++) {
      const e = this.tradeEdges[i]!; const v = vol ? vol[i]! : 0; const closed = T ? T.closed[i] : 0; if (!inView(e) || (v > 0.01 && !closed)) continue;
      const w = idleWidth(e.tier) * px;
      if (closed) { ctx.setLineDash([6 * px, 4 * px]); ctx.strokeStyle = "rgba(255,90,80,.95)"; ctx.lineWidth = Math.max(2, idleWidth(e.tier)) * px; ctx.stroke(e.path); continue; }
      if (e.kind === "sea") { ctx.setLineDash([(e.tier === 2 ? 14 : 9) * px, 6 * px]); ctx.strokeStyle = "rgba(175,230,245,.7)"; }
      else if (e.kind === "river") { ctx.setLineDash([e.tier === 2 ? 0 : 3 * px, 3 * px].filter((d) => d > 0)); ctx.strokeStyle = "rgba(120,200,140,.8)"; }
      else { ctx.setLineDash(e.tier === 2 ? [] : e.tier === 1 ? [7 * px, 3.5 * px] : [1.5 * px, 4 * px]); ctx.strokeStyle = "rgba(255,238,200,.55)"; ctx.lineWidth = w + 1.8 * px; ctx.stroke(e.path); ctx.strokeStyle = "rgba(70,38,8,.85)"; }
      ctx.lineWidth = w; ctx.stroke(e.path);
    }
    // pass 2: routes carrying trade: dark casing, coloured core (reddens as security falls), pale centre line on major corridors
    if (T && vol) for (let i = 0; i < this.tradeEdges.length; i++) {
      const e = this.tradeEdges[i]!, v = vol[i]!; if (v <= 0.01 || T.closed[i] || !inView(e)) continue;
      const w = activeWidth(e.tier, v, maxV) * px; const risk = Math.pow(1 - T.security[i]! / 100, 1.1);
      const base: RGB = e.kind === "sea" ? [70, 205, 240] : e.kind === "river" ? [120, 210, 150] : [246, 190, 60]; const col = mix(base, [235, 85, 60], Math.min(1, risk));
      ctx.setLineDash(e.kind === "sea" ? [16 * px, 6 * px] : []);
      ctx.strokeStyle = "rgba(12,6,0,.72)"; ctx.lineWidth = w + 2.8 * px; ctx.stroke(e.path);
      ctx.strokeStyle = css(col, 0.97); ctx.lineWidth = w; ctx.stroke(e.path);
      if (e.tier === 2) { ctx.setLineDash(e.kind === "sea" ? [16 * px, 6 * px] : []); ctx.strokeStyle = "rgba(255,252,230,.6)"; ctx.lineWidth = Math.max(0.8 * px, w * 0.28); ctx.stroke(e.path); }
    }
    ctx.setLineDash([]);
    if (T) for (let i = 0; i < this.tradeEdges.length; i++) { if (!T.closed[i]) continue; const e = this.tradeEdges[i]!; if (!inView(e)) continue; const A = this.tradeNodes[e.a]!, B = this.tradeNodes[e.b]!; const x = (A.x + B.x) / 2, y = (A.y + B.y) / 2, r = 4 * px; ctx.strokeStyle = "#ff5a50"; ctx.lineWidth = 2 * px; ctx.beginPath(); ctx.moveTo(x - r, y - r); ctx.lineTo(x + r, y + r); ctx.moveTo(x + r, y - r); ctx.lineTo(x - r, y + r); ctx.stroke(); }
    for (let n = 0; n < this.tradeNodes.length; n++) this.drawNodeMarker(ctx, n, px, vx0, vy0, vx1, vy1);
  }
  private drawNodeMarker(ctx: CanvasRenderingContext2D, n: number, px: number, vx0: number, vy0: number, vx1: number, vy1: number) {
    const nd = this.tradeNodes[n]!; if (nd.x < vx0 || nd.x > vx1 || nd.y < vy0 || nd.y > vy1) return;
    const r = (this.cityRank[n]! === 0 ? 4.2 : this.cityRank[n]! === 1 ? 3.6 : 3.0) * px;
    ctx.fillStyle = "#f6e7bd"; ctx.strokeStyle = "#2a1a0a"; ctx.lineWidth = 1.2 * px; ctx.beginPath();
    if (nd.kind === "port") { ctx.moveTo(nd.x, nd.y - r * 1.25); ctx.lineTo(nd.x + r * 1.25, nd.y); ctx.lineTo(nd.x, nd.y + r * 1.25); ctx.lineTo(nd.x - r * 1.25, nd.y); ctx.closePath(); } else ctx.arc(nd.x, nd.y, r, 0, Math.PI * 2);
    ctx.fill(); ctx.stroke();
  }

  private measure(ctx: CanvasRenderingContext2D, text: string, font: string) { const k = font + "|" + text; let w = this.textW.get(k); if (w === undefined) { ctx.font = font; w = ctx.measureText(text).width; this.textW.set(k, w); } return w; }
  private halo(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, fill: string, halo: string, hw: number) { ctx.lineWidth = hw; ctx.strokeStyle = halo; ctx.strokeText(text, x, y); ctx.fillStyle = fill; ctx.fillText(text, x, y); }
  private spaced(ctx: CanvasRenderingContext2D, txt: string, sx: number, sy: number, fs: number, font: string, fill: string, halo: string, track: number) {
    const sp = fs * track; const w = this.measure(ctx, txt, font) + sp * (txt.length - 1); ctx.font = font; ctx.textAlign = "left"; let x = sx - w / 2;
    for (const ch of txt) { this.halo(ctx, ch, x, sy, fill, halo, Math.max(2, fs * 0.2)); x += this.measure(ctx, ch, font) + sp; } ctx.textAlign = "center"; return w;
  }
  /** Labels are placed greedily in priority order; anything that would overlap a higher-priority label is skipped.
   *  Priority: polity names, region names (when polities are off), major settlements, province names (largest first), then smaller settlements as zoom allows. */
  private drawLabels(ctx: CanvasRenderingContext2D, s: number, vw: number, vh: number) {
    const cam = this.camera; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.lineJoin = "round";
    const placed: number[][] = []; const hits = (x0: number, y0: number, x1: number, y1: number) => placed.some((r) => !(x1 < r[0]! || x0 > r[2]! || y1 < r[1]! || y0 > r[3]!));
    const claim = (x0: number, y0: number, x1: number, y1: number) => { if (hits(x0, y0, x1, y1)) return false; placed.push([x0, y0, x1, y1]); return true; };
    const onScreen = (sx: number, sy: number, m = 60) => sx > -m && sx < vw + m && sy > -m && sy < vh + m;
    // 1. polity names (political layer) or 2. region names (otherwise), large and letter-spaced, fading as province names take over
    const big = this.overlays.political ? this.polityLabels.map((l) => ({ name: l.name, x: l.x, y: l.y, area: l.area })) : this.regionLabels;
    const a = Math.max(0, Math.min(1, ((this.overlays.political ? 2.3 : 1.7) - s) / 0.9));
    if (a > 0.02) for (const pl of big) {
      let [sx, sy] = cam.toScreen(pl.x, pl.y); if (!onScreen(sx, sy, 80)) continue;
      const fs = Math.max(0, Math.min(26, Math.sqrt(pl.area) * s * 0.17)); if (fs < 9.5) continue;
      const txt = pl.name.toUpperCase(); const italic = this.overlays.political ? "" : "italic "; const font = `${italic}600 ${fs.toFixed(1)}px ${SERIF}`; const w = this.measure(ctx, txt, font) + fs * 0.16 * (txt.length - 1);
      if (w > Math.sqrt(pl.area) * s * 2.6 || w > vw - 16) continue; sx = Math.min(vw - w / 2 - 6, Math.max(w / 2 + 6, sx));
      if (!claim(sx - w / 2, sy - fs / 2, sx + w / 2, sy + fs / 2)) continue;
      ctx.globalAlpha = a * 0.92; this.spaced(ctx, txt, sx, sy, fs, font, this.overlays.political ? "#2b1b0b" : "#3b2a14", "rgba(245,232,200,.75)", 0.16); ctx.globalAlpha = 1;
    }
    const drawCity = (n: number, minScale: number) => {
      if (s < minScale) return false; const nd = this.tradeNodes[n]!; const [sx, sy] = cam.toScreen(nd.x, nd.y); if (!onScreen(sx, sy, 10)) return false;
      const text = nd.name.replace(/\s*\(.*\)/, ""); const font = `italic 600 11.5px ${SERIF}`; const w = this.measure(ctx, text, font); const h = 13;
      let side = 1; if (!claim(sx + 6, sy - h, sx + 6 + w, sy)) { side = -1; if (!claim(sx - 6 - w, sy - h, sx - 6, sy)) return false; }
      ctx.font = font; ctx.textAlign = side > 0 ? "left" : "right"; this.halo(ctx, text, sx + 7 * side, sy - h / 2, "#fff3d0", "rgba(25,12,0,.85)", 3.2); ctx.textAlign = "center";
      if (!this.overlays.trade) { ctx.save(); ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); ctx.fillStyle = "#f6e7bd"; ctx.strokeStyle = "#2a1a0a"; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.arc(sx, sy, 3.2, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); ctx.restore(); }
      return true;
    };
    const cityMin = [0.5, 1.0, 1.7, 2.4];
    // 3. major settlements
    this.tradeNodes.forEach((_, n) => { if (this.cityRank[n] === 0) drawCity(n, cityMin[0]!); });
    // 4. province names, largest first
    const pa = Math.max(0, Math.min(1, (s - 0.75) / 0.6));
    if (pa > 0.02) {
      ctx.globalAlpha = pa;
      for (const pi of this.provOrder) {
        const p = this.data.provinces[pi]!; const [sx, sy] = cam.toScreen(p.label[0], p.label[1]); const room = p.inradius * s; if (room < 9) break; if (!onScreen(sx, sy)) continue;
        const text = p.name.replace(/\s*\(.*\)/, "");
        for (const fs of [15, 13, 11.5, 10]) {
          const font = `600 ${fs}px ${SERIF}`; const w1 = this.measure(ctx, text, font); let lines = [text], w = w1;
          if (w1 > room * 2.0) { const parts = text.split(" "); if (parts.length > 1) { let best = 1, bd = 1e9; for (let k = 1; k < parts.length; k++) { const d = Math.abs(parts.slice(0, k).join(" ").length - parts.slice(k).join(" ").length); if (d < bd) { bd = d; best = k; } } lines = [parts.slice(0, best).join(" "), parts.slice(best).join(" ")]; w = Math.max(this.measure(ctx, lines[0]!, font), this.measure(ctx, lines[1]!, font)); } }
          const h = fs * 1.15 * lines.length; if (w > room * 2.0 || h > room * 2.0) continue;
          if (!claim(sx - w / 2, sy - h / 2, sx + w / 2, sy + h / 2)) break;
          ctx.font = font; lines.forEach((ln, i) => this.halo(ctx, ln, sx, sy + (i - (lines.length - 1) / 2) * fs * 1.15, "#2b1b0b", "rgba(245,232,200,.8)", 3));
          break;
        }
      }
      ctx.globalAlpha = 1;
    }
    // 5. remaining settlements as zoom allows
    this.tradeNodes.forEach((_, n) => { const r = this.cityRank[n]!; if (r > 0) drawCity(n, cityMin[r]!); });
  }
}
