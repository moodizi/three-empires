/** Pure camera maths (no DOM). World = map units. scale = CSS pixels per map unit. (cx,cy) = world point at the viewport centre. */
export class Camera {
  cx = 0; cy = 0; scale = 1; vw = 1; vh = 1;
  minScale = 0.1; maxScale = 14;
  constructor(public worldW: number, public worldH: number) {}
  setViewport(w: number, h: number) { this.vw = w; this.vh = h; this.minScale = Math.min(w / this.worldW, h / this.worldH) * 0.95; this.clamp(); }
  fitScale() { return Math.min(this.vw / this.worldW, this.vh / this.worldH); }
  toScreen(x: number, y: number): [number, number] { return [(x - this.cx) * this.scale + this.vw / 2, (y - this.cy) * this.scale + this.vh / 2]; }
  toWorld(sx: number, sy: number): [number, number] { return [(sx - this.vw / 2) / this.scale + this.cx, (sy - this.vh / 2) / this.scale + this.cy]; }
  /** Keep the map on screen: the viewport centre may not leave the map, and at low zoom the map stays centred. */
  clamp() {
    this.scale = Math.min(this.maxScale, Math.max(this.minScale, this.scale));
    const hw = this.vw / 2 / this.scale, hh = this.vh / 2 / this.scale;
    this.cx = hw * 2 >= this.worldW ? this.worldW / 2 : Math.min(this.worldW - hw * 0.35, Math.max(hw * 0.35, this.cx));
    this.cy = hh * 2 >= this.worldH ? this.worldH / 2 : Math.min(this.worldH - hh * 0.35, Math.max(hh * 0.35, this.cy));
  }
  panBy(dxScreen: number, dyScreen: number) { this.cx -= dxScreen / this.scale; this.cy -= dyScreen / this.scale; this.clamp(); }
  /** Zoom by factor keeping the world point under (sx,sy) fixed. */
  zoomAt(factor: number, sx: number, sy: number) {
    const [wx, wy] = this.toWorld(sx, sy);
    this.scale = Math.min(this.maxScale, Math.max(this.minScale, this.scale * factor));
    this.cx = wx - (sx - this.vw / 2) / this.scale; this.cy = wy - (sy - this.vh / 2) / this.scale; this.clamp();
  }
  /** Scale and centre that show a world rectangle with padding (css px) inside the usable area. */
  fitRect(x0: number, y0: number, x1: number, y1: number, pad = 30, bottomInset = 0) {
    const w = this.vw - pad * 2, h = this.vh - bottomInset - pad * 2;
    const s = Math.min(this.maxScale, Math.max(this.minScale, Math.min(w / (x1 - x0), h / (y1 - y0))));
    return { scale: s, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 + bottomInset / 2 / s };
  }
}
export const ease = (t: number) => (t < 0 ? 0 : t > 1 ? 1 : t * t * (3 - 2 * t));
