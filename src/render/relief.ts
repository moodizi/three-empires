/**
 * Relief shading derived from the real Natural Earth named-region polygons (mountain ranges, plateaus, deserts) and the land/sea mask.
 * HONESTY NOTE: this is NOT an elevation model. The project has no DEM yet, so there are no heights. Inside each real range polygon a
 * "height proxy" rises with distance from the polygon edge (broad ranges get higher cores than narrow ones; the spine falls on the polygon's
 * medial axis), is lightly textured with deterministic noise, and is lit from the north-west. Where a range is drawn, what is drawn is a real
 * region from the data; how high or steep it looks is a stylisation. A real DEM replaces `heightProxy` later without touching the rest.
 * Pure typed-array code (no DOM) so it is unit-testable.
 */

/** 3-4 chamfer distance (in pixels) from every pixel with mask === `inside` to the nearest pixel with mask !== `inside`. Pixels not equal to `inside` get 0. */
export function distanceTransform(mask: Uint8Array, w: number, h: number, inside: 0 | 1 = 1): Float32Array {
  const INF = 1e9, d = new Float32Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = mask[i] === inside ? INF : 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; let v = d[i]!; if (v === 0) continue;
    if (x > 0) v = Math.min(v, d[i - 1]! + 3);
    if (y > 0) { v = Math.min(v, d[i - w]! + 3); if (x > 0) v = Math.min(v, d[i - w - 1]! + 4); if (x < w - 1) v = Math.min(v, d[i - w + 1]! + 4); }
    d[i] = v;
  }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
    const i = y * w + x; let v = d[i]!; if (v === 0) continue;
    if (x < w - 1) v = Math.min(v, d[i + 1]! + 3);
    if (y < h - 1) { v = Math.min(v, d[i + w]! + 3); if (x < w - 1) v = Math.min(v, d[i + w + 1]! + 4); if (x > 0) v = Math.min(v, d[i + w - 1]! + 4); }
    d[i] = v;
  }
  for (let i = 0; i < d.length; i++) d[i] = d[i]! >= INF ? w + h : d[i]! / 3;   // a pixel with no boundary at all is "infinitely" deep
  return d;
}

/** Separable box blur (running sums), in place, `passes` times. */
export function boxBlur(a: Float32Array, w: number, h: number, r: number, passes = 2): void {
  if (r < 1) return; const tmp = new Float32Array(Math.max(w, h)), n = 2 * r + 1;
  for (let p = 0; p < passes; p++) {
    for (let y = 0; y < h; y++) {
      const o = y * w; let s = 0; for (let k = -r; k <= r; k++) s += a[o + Math.min(w - 1, Math.max(0, k))]!;
      for (let x = 0; x < w; x++) { tmp[x] = s / n; s += a[o + Math.min(w - 1, x + r + 1)]! - a[o + Math.max(0, x - r)]!; }
      for (let x = 0; x < w; x++) a[o + x] = tmp[x]!;
    }
    for (let x = 0; x < w; x++) {
      let s = 0; for (let k = -r; k <= r; k++) s += a[Math.min(h - 1, Math.max(0, k)) * w + x]!;
      for (let y = 0; y < h; y++) { tmp[y] = s / n; s += a[Math.min(h - 1, y + r + 1) * w + x]! - a[Math.max(0, y - r) * w + x]!; }
      for (let y = 0; y < h; y++) a[y * w + x] = tmp[y]!;
    }
  }
}

/** Deterministic value noise in [0,1] (integer hash, no randomness, no time). */
function hash2(x: number, y: number): number { let h = Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1); h = Math.imul(h ^ (h >>> 15), 0x85ebca6b); h ^= h >>> 13; return (h >>> 0) / 4294967296; }
export function valueNoise(x: number, y: number, wavelength: number): number {
  const fx = x / wavelength, fy = y / wavelength, ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy;
  const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
  const a = hash2(ix, iy), b = hash2(ix + 1, iy), c = hash2(ix, iy + 1), d = hash2(ix + 1, iy + 1);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

export interface ReliefMasks { mountain: Uint8Array; plateau: Uint8Array; desert: Uint8Array; land: Uint8Array }
export const RELIEF = { RAMP_MOUNTAIN: 7, RAMP_PLATEAU: 14, PLATEAU_HEIGHT: 0.35, NOISE: 0.30, BLUR_R: 1, EXAGGERATION: 10, LIGHT_AZ_DEG: 315 } as const;

/** Height proxy in [0, ~1.2]; 0 at sea, outside the regions, and on region edges. See the honesty note at the top of the file. */
/** `ppu` = pixels per map unit of the grid being computed (1 = full resolution; 0.5 halves the cost). All lengths below are in map units. */
export function heightProxy(m: ReliefMasks, w: number, h: number, ppu = 1): Float32Array {
  const dm = distanceTransform(m.mountain, w, h, 1), dp = distanceTransform(m.plateau, w, h, 1), H = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; if (!m.land[i]) continue;
    const hm = m.mountain[i] ? dm[i]! / (dm[i]! + RELIEF.RAMP_MOUNTAIN * ppu) : 0, hp = m.plateau[i] ? RELIEF.PLATEAU_HEIGHT * (dp[i]! / (dp[i]! + RELIEF.RAMP_PLATEAU * ppu)) : 0;
    const base = Math.max(hm, hp); if (base <= 0) continue;
    const n = 0.45 * valueNoise(x, y, 28 * ppu) + 0.35 * valueNoise(x + 911, y + 377, 10 * ppu) + 0.20 * valueNoise(x + 53, y + 4001, Math.max(2, 4 * ppu));        // 0..1
    H[i] = base * (1 + RELIEF.NOISE * (2 * n - 1));
  }
  boxBlur(H, w, h, Math.max(1, Math.round(RELIEF.BLUR_R * ppu)), 2);
  return H;
}

/** Signed hillshade in [-1, 1] (positive = facing the light), light from the north-west. */
export function hillshade(H: Float32Array, w: number, h: number, exaggeration: number = RELIEF.EXAGGERATION, azDeg: number = RELIEF.LIGHT_AZ_DEG): Float32Array {
  const S = new Float32Array(w * h), az = (azDeg * Math.PI) / 180;
  const lx = Math.sin(az), ly = -Math.cos(az);   // unit vector pointing TOWARDS the light, image coordinates (y down); az 315 => (-0.71, -0.71) = upper left
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, gx = (H[i + 1]! - H[i - 1]!) * 0.5, gy = (H[i + w]! - H[i - w]!) * 0.5;
    // a slope whose height rises AWAY from the light faces the light: brightness = -(grad H . L)
    const s = exaggeration * (-gx * lx - gy * ly);
    S[i] = s > 1 ? 1 : s < -1 ? -1 : s;
  }
  return S;
}

/** Compose the RGBA relief layer (land only): rock tint on high ground, desert tint, then light and shadow. Returns RGBA bytes. */
export function composeRelief(m: ReliefMasks, H: Float32Array, shade: Float32Array, desertSoft: Float32Array, w: number, h: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    if (!m.land[i]) continue;
    let r = 0, g = 0, b = 0, a = 0;
    const over = (cr: number, cg: number, cb: number, ca: number) => { if (ca <= 0) return; const na = ca + a * (1 - ca); r = (cr * ca + r * a * (1 - ca)) / na; g = (cg * ca + g * a * (1 - ca)) / na; b = (cb * ca + b * a * (1 - ca)) / na; a = na; };
    over(226, 200, 140, 0.30 * Math.min(1, desertSoft[i]!));                       // sand
    over(118, 106, 92, Math.min(0.42, 0.55 * H[i]!));                               // rock on high ground
    const s = shade[i]!;
    if (s > 0) over(255, 247, 222, 0.50 * s); else if (s < 0) over(38, 30, 46, 0.50 * -s);
    const o = i * 4; out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = a * 255;
  }
  return out;
}

/** Shallow-water shelf: alpha rises towards the coast (distance from land, in pixels). Stylised, not bathymetry. Returns RGBA bytes (sea only). */
export function composeShelf(land: Uint8Array, w: number, h: number, reach = 10): Uint8ClampedArray {
  const ds = distanceTransform(land, w, h, 0), out = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    if (land[i]) continue; const t = 1 - Math.min(1, ds[i]! / reach); if (t <= 0) continue;
    const o = i * 4; out[o] = 120; out[o + 1] = 186; out[o + 2] = 204; out[o + 3] = 255 * 0.34 * t * t;
  }
  return out;
}
