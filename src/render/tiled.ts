/** Polylines bucketed into spatial tiles with a Path2D per tile, so only tiles in view are stroked each frame.
 *  This is what keeps drawing cost proportional to what is visible, not to the number of provinces in the data. */
export type TileSet = Map<number, Path2D>;
export interface Piece { pts: number[]; tag: number; x0: number; y0: number; x1: number; y1: number }
export class TiledLines {
  pieces: Piece[] = [];
  constructor(private tile = 160, private maxPts = 48) {}
  add(pts: number[], tag: number, closed = false) {
    const n = pts.length / 2;
    for (let s = 0; s < n - 1 || (closed && s === 0); s += this.maxPts - 1) {
      const e = Math.min(n, s + this.maxPts);
      const seg = pts.slice(s * 2, e * 2);
      if (closed && e === n) seg.push(pts[0]!, pts[1]!);
      let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
      for (let i = 0; i < seg.length; i += 2) { const x = seg[i]!, y = seg[i + 1]!; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      this.pieces.push({ pts: seg, tag, x0, y0, x1, y1 });
      if (e >= n) break;
    }
  }
  /** Build per-tile paths from the pieces accepted by `accept`. */
  build(accept: (p: Piece) => boolean): TileSet {
    const tiles: TileSet = new Map();
    for (const p of this.pieces) {
      if (!accept(p)) continue;
      const key = Math.floor((p.x0 + p.x1) / 2 / this.tile) * 100000 + Math.floor((p.y0 + p.y1) / 2 / this.tile);
      let path = tiles.get(key); if (!path) { path = new Path2D(); tiles.set(key, path); }
      path.moveTo(p.pts[0]!, p.pts[1]!);
      for (let i = 2; i < p.pts.length; i += 2) path.lineTo(p.pts[i]!, p.pts[i + 1]!);
    }
    return tiles;
  }
  /** Stroke tiles intersecting the world-space view rectangle. The caller sets style and transform. */
  draw(tiles: TileSet, ctx: CanvasRenderingContext2D, vx0: number, vy0: number, vx1: number, vy1: number) {
    const m = this.maxPts * 3, t = this.tile;
    const i0 = Math.max(0, Math.floor((vx0 - m) / t)), i1 = Math.floor((vx1 + m) / t), j0 = Math.max(0, Math.floor((vy0 - m) / t)), j1 = Math.floor((vy1 + m) / t);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) { const p = tiles.get(i * 100000 + j); if (p) ctx.stroke(p); }
  }
}
