export type RGB = [number, number, number];
export function hexToRgb(h: string): RGB { const n = parseInt(h.replace("#", ""), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
export function mix(a: RGB, b: RGB, t: number): RGB { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; }
/** Pack to the little-endian ABGR Uint32 layout of canvas ImageData. */
export function pack(c: RGB, alpha = 255): number { return ((alpha << 24) | (Math.round(c[2]) << 16) | (Math.round(c[1]) << 8) | Math.round(c[0])) >>> 0; }
export function css(c: RGB, a = 1): string { return `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${a})`; }
export const PARCHMENT: RGB = [217, 203, 163];
export const OUTLAND_COLOR: RGB = [176, 166, 138];
/** Terrain class colours: a display choice for the terrain overlay, not data. Unknown classes fall back to parchment. */
export const TERRAIN: Record<string, RGB> = {
  plain: [205, 191, 138], hills: [179, 165, 108], coast: [200, 192, 142], mountain: [154, 138, 115], plateau: [184, 164, 122],
  desert: [220, 196, 140], oasis: [169, 182, 107], river: [185, 196, 119], island: [199, 189, 143], steppe: [191, 184, 120],
  forest: [125, 149, 96], marsh: [138, 160, 124],
};
export const TERRAIN_LABEL: Record<string, string> = { plain: "Plain", hills: "Hills", coast: "Coastal", mountain: "Mountain", plateau: "Plateau", desert: "Desert", oasis: "Oasis", river: "River valley", island: "Island", steppe: "Steppe", forest: "Forest", marsh: "Marsh" };
