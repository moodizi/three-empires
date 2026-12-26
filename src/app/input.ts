import type { MapRenderer } from "../render/mapRenderer";

/** Touch / mouse / trackpad navigation: drag to pan with momentum, pinch or wheel to zoom, double-tap to zoom in, tap to select. */
export function attachInput(canvas: HTMLCanvasElement, r: MapRenderer, onTap: (x: number, y: number) => void) {
  const ptrs = new Map<number, { x: number; y: number }>();
  let moved = false, downT = 0, startX = 0, startY = 0, lastT = 0, vx = 0, vy = 0, pinchD = 0, lastTap = { t: 0, x: 0, y: 0 };
  const rect = () => canvas.getBoundingClientRect();
  const local = (e: PointerEvent) => { const b = rect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };
  const changed = () => { r.markMoving(); r.onViewChange?.(); };
  let slop = 8;

  canvas.addEventListener("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId); const p = local(e); ptrs.set(e.pointerId, p); r.cancelAnim();
    if (ptrs.size === 1) { slop = e.pointerType === "mouse" ? 4 : 10; moved = false; downT = e.timeStamp; startX = p.x; startY = p.y; lastT = e.timeStamp; vx = vy = 0; }
    else { moved = true; const [a, b] = [...ptrs.values()]; pinchD = Math.hypot(a!.x - b!.x, a!.y - b!.y); }
  });
  canvas.addEventListener("pointermove", (e) => {
    const prev = ptrs.get(e.pointerId); if (!prev) return; const p = local(e);
    if (ptrs.size === 1) {
      const dx = p.x - prev.x, dy = p.y - prev.y;
      if (!moved && Math.hypot(p.x - startX, p.y - startY) < slop) { ptrs.set(e.pointerId, p); return; }
      moved = true; r.camera.panBy(dx, dy); const dt = Math.max(1, e.timeStamp - lastT); lastT = e.timeStamp; vx = 0.7 * vx + 0.3 * dx / dt; vy = 0.7 * vy + 0.3 * dy / dt; changed();
    } else if (ptrs.size === 2) {
      const old = [...ptrs.values()]; const om = { x: (old[0]!.x + old[1]!.x) / 2, y: (old[0]!.y + old[1]!.y) / 2 };
      ptrs.set(e.pointerId, p); const [a, b] = [...ptrs.values()]; const d = Math.hypot(a!.x - b!.x, a!.y - b!.y), m = { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 };
      r.camera.panBy(m.x - om.x, m.y - om.y); if (pinchD > 0 && d > 0) r.camera.zoomAt(d / pinchD, m.x, m.y); pinchD = d; changed(); return;
    }
    ptrs.set(e.pointerId, p);
  });
  const up = (e: PointerEvent) => {
    if (!ptrs.has(e.pointerId)) return; const p = local(e); const wasSingle = ptrs.size === 1; ptrs.delete(e.pointerId);
    if (ptrs.size === 1) { pinchD = 0; moved = true; return; }
    if (!wasSingle) return;
    if (!moved && e.timeStamp - downT < 600) {
      if (e.timeStamp - lastTap.t < 320 && Math.hypot(p.x - lastTap.x, p.y - lastTap.y) < 30) { const c = r.camera; const [wx, wy] = c.toWorld(p.x, p.y); r.flyTo(wx - (p.x - c.vw / 2) / (c.scale * 2.2), wy - (p.y - c.vh / 2) / (c.scale * 2.2), c.scale * 2.2, 350); lastTap = { t: 0, x: 0, y: 0 }; }
      else { lastTap = { t: e.timeStamp, x: p.x, y: p.y }; onTap(p.x, p.y); }
    } else if (moved && Math.hypot(vx, vy) > 0.12 && e.type !== "pointercancel" && e.timeStamp - lastT < 80) r.fling(vx, vy);
  };
  canvas.addEventListener("pointerup", up); canvas.addEventListener("pointercancel", up);
  canvas.addEventListener("wheel", (e) => { e.preventDefault(); const b = rect(); r.cancelAnim(); r.camera.zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0016)), e.clientX - b.left, e.clientY - b.top); changed(); }, { passive: false });
  for (const g of ["gesturestart", "gesturechange", "gestureend"]) canvas.addEventListener(g, (e) => e.preventDefault());
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());
}
