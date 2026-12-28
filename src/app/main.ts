import { loadMapData } from "../mapdata/types";
import { MapRenderer } from "../render/mapRenderer";
import { Game } from "./game";
import { IdbSaveStore } from "./saves";
import { attachInput } from "./input";
import { UI } from "./ui";
import type { AssetLoader } from "../platform/interfaces";

const loader: AssetLoader = {
  async loadJSON<T>(path: string) { const r = await fetch(path); if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`); return (await r.json()) as T; },
  async loadBinary(path: string) { const r = await fetch(path); if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`); return r.arrayBuffer(); },
};

let offlineMsg = "Offline support: checking…"; let buildId = "unknown"; let swReg: ServiceWorkerRegistration | null = null; let onUpdated: (() => void) | null = null;
const readVersion = (t: string) => /VERSION = "([^"]+)"/.exec(t)?.[1] ?? "unknown";
async function registerSW() {
  if (!("serviceWorker" in navigator)) { offlineMsg = "Offline support is not available in this browser."; return; }
  try {
    const had = !!navigator.serviceWorker.controller; navigator.serviceWorker.addEventListener("controllerchange", () => { if (had) onUpdated?.(); });
    swReg = await navigator.serviceWorker.register("sw.js"); await navigator.serviceWorker.ready;
    const keys = await caches.keys(); const has = keys.some((k) => k.startsWith("three-empires-"));
    offlineMsg = has ? "Offline ready: the game and map data are stored on this device." : "Offline files are still downloading. Keep the page open until this says ready.";
    if (!has) setTimeout(registerSW, 3000);
  } catch { offlineMsg = "Offline support could not start (needs HTTPS or localhost)."; }
}

async function main() {
  const loading = document.getElementById("loading")!;
  try {
    const data = await loadMapData(loader);
    const game = new Game(data); const store = new IdbSaveStore();
    const canvas = document.getElementById("map") as HTMLCanvasElement;
    const renderer = new MapRenderer(canvas, data);
    let ui!: UI;
    let lastAutosaveTick = -1, lastYear = game.date().year;
    const pushState = () => { renderer.setOwners(game.world.provinceOwner); renderer.setTrade({ flow: game.world.trade.flow, security: game.world.trade.security, closed: game.world.trade.closed }); };
    const autosave = () => { if (game.world.tick !== lastAutosaveTick) { lastAutosaveTick = game.world.tick; void store.write("autosave", game.save(), { tick: game.world.tick, dateText: game.date().text }).catch(() => { /* storage unavailable */ }); } };
    let clockRaf = 0, lastT = 0;
    const clock = (t: number) => {
      clockRaf = 0; const dt = lastT ? t - lastT : 16; lastT = t;
      const { ticks, events } = game.frame(dt);
      if (ticks) {
        renderer.setTrade({ flow: game.world.trade.flow, security: game.world.trade.security, closed: game.world.trade.closed }); ui.updateClock();
        if (events.some((e) => e.type === "TRADE_ROUTE_SHIFT")) { ui.updateLegend(); }
        if (game.date().year !== lastYear) { lastYear = game.date().year; autosave(); }
      }
      if (game.speed) clockRaf = requestAnimationFrame(clock); else lastT = 0;
    };
    ui = new UI(game, renderer, store, {
      onLoaded: () => { pushState(); lastYear = game.date().year; },
      onSpeed: () => { if (game.speed && !clockRaf) { lastT = 0; clockRaf = requestAnimationFrame(clock); } },
      autosave, offline: () => offlineMsg, build: () => buildId,
      checkUpdate: async () => {
        try { await swReg?.update(); const r = await fetch("sw.js?check=" + Date.now(), { cache: "no-store" }); const v = readVersion(await r.text());
          return v === buildId ? "You have the latest build." : `A newer build (${v}) was found. Close and reopen the game to use it.`; }
        catch { return "Could not check: no connection to the server."; }
      },
    });
    onUpdated = () => ui.toast("Update installed. Reload to use the new version.");
    void fetch("sw.js").then((r) => r.text()).then((t) => { buildId = readVersion(t); }).catch(() => { /* offline first run */ });
    ui.restoreOverlays(); ui.init();
    pushState(); renderer.resize();
    // ResizeObserver covers rotation, Safari's collapsing address bar and split-screen; orientationchange is a fallback
    if (typeof ResizeObserver !== "undefined") new ResizeObserver(() => renderer.resize()).observe(canvas); else window.addEventListener("resize", () => renderer.resize());
    window.addEventListener("orientationchange", () => setTimeout(() => renderer.resize(), 300));
    // keep the page itself from scrolling or rubber-banding; only the info panel and menu scroll
    document.addEventListener("touchmove", (e) => { if (!(e.target as HTMLElement).closest("#panelBody, #modalBody")) e.preventDefault(); }, { passive: false });
    for (const g of ["gesturestart", "gesturechange", "gestureend"]) document.addEventListener(g, (e) => e.preventDefault());
    attachInput(canvas, renderer, (x, y) => { const id = renderer.pick(x, y); ui.select(id === ui.selected ? 0 : id); });
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") autosave(); }); window.addEventListener("pagehide", autosave);
    // resume the autosave if there is one
    try { if ((await store.list()).includes("autosave")) { const s = await store.read("autosave"); if (s) { game.load(s); pushState(); lastYear = game.date().year; lastAutosaveTick = game.world.tick; ui.updateClock(); ui.toast(game.takeNotice() || `Resumed autosave · ${game.date().text}`); } } } catch { /* no saved game or unusable save: start fresh */ }
    loading.classList.add("done"); setTimeout(() => loading.remove(), 600);
    void registerSW();
    (window as unknown as Record<string, unknown>).__threeEmpires = { game, renderer, ui, data };
  } catch (e) {
    loading.innerHTML = `<div class="err"><b>Could not start.</b><br>${String((e as Error).message ?? e)}<br><small>If this is the first visit, check your connection and reload.</small></div>`;
    console.error(e);
  }
}
void main();
