import type { Game } from "./game";
import { SPEEDS } from "./game";
import type { MapRenderer, Overlays } from "../render/mapRenderer";
import { TERRAIN_LABEL } from "../render/palette";
import type { IdbSaveStore } from "./saves";
import type { Confidence, Country, Province } from "../mapdata/types";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const short = (n: string) => n.replace(/\s*\(.*\)/, "");
const CONF_TEXT: Record<Confidence, string> = { documented: "Documented", consensus: "Broad consensus", approximate: "Approximate", disputed: "Disputed", conjectural: "Conjectural" };
const CONF_HELP: Record<Confidence, string> = {
  documented: "Checked against a specific source.", consensus: "General picture widely agreed; details approximate.",
  approximate: "Our own estimate for gameplay.", disputed: "Scholars disagree; one reading chosen.", conjectural: "Plausible but poorly evidenced.",
};
const badge = (c: Confidence) => `<span class="badge c-${c}" title="${esc(CONF_HELP[c])}">${CONF_TEXT[c]}</span>`;
const KIND_LABEL: Record<string, string> = { empire: "Empire", kingdom: "Kingdom", stateless: "Stateless lands", khaganate: "Khaganate", caliphate: "Caliphate", confederation: "Confederation", city: "City-state" };

/** Rounded to about 3 significant figures: avoids implying precision the model does not have. */
function fmtPop(x: number): string { if (x >= 1e6) return `${(x / 1e6).toPrecision(3)} M`; if (x >= 1e3) return `${Math.round(x / 1e3 * (x >= 1e5 ? 1 : 10)) / (x >= 1e5 ? 1 : 10)} k`; return String(Math.round(x)); }

export class UI {
  selected = 0; focus = 0; overlays: Overlays = { political: true, terrain: false, trade: false };
  private liveTimer = 0; private panelOpen = false; private collapsed = false;
  constructor(private game: Game, private r: MapRenderer, private store: IdbSaveStore, private hooks: { onLoaded: () => void; onSpeed: () => void; autosave: () => void; offline: () => string; build: () => string; checkUpdate: () => Promise<string> }) {}

  init() {
    // layer toggles
    for (const b of document.querySelectorAll<HTMLButtonElement>("#layers [data-layer]")) b.addEventListener("click", () => {
      const k = b.dataset.layer as keyof Overlays; this.overlays[k] = !this.overlays[k]; this.applyOverlays();
    });
    $("polBtn").addEventListener("click", () => this.openPolities());
    const lg = $("tradeLegend"); if (window.matchMedia("(max-width: 500px)").matches) lg.classList.add("compact"); lg.firstElementChild!.addEventListener("click", () => lg.classList.toggle("compact"));
    $("menuBtn").addEventListener("click", () => this.openMenu());
    $("zin").addEventListener("click", () => this.zoom(1.8)); $("zout").addEventListener("click", () => this.zoom(1 / 1.8)); $("zhome").addEventListener("click", () => { this.r.resetView(true); });
    $("modalClose").addEventListener("click", () => this.closeModal()); $("modal").addEventListener("click", (e) => { if (e.target === $("modal")) this.closeModal(); });
    $("focusClear").addEventListener("click", () => this.setFocus(0));
    $("grab").addEventListener("click", () => this.togglePanelCollapse()); $("panelClose").addEventListener("click", () => this.select(0));
    // speed controls
    const sp = $("speeds"); SPEEDS.forEach((_, i) => { const b = document.createElement("button"); b.className = "spd"; b.dataset.i = String(i); b.setAttribute("aria-label", i ? `Speed ${i}` : "Pause"); b.innerHTML = i === 0 ? '<svg viewBox="0 0 12 12"><rect x="2" y="1.5" width="3" height="9"/><rect x="7" y="1.5" width="3" height="9"/></svg>' : `<svg viewBox="0 0 ${i * 5 + 4} 12">${Array.from({ length: i }, (_, k) => `<path d="M${k * 5 + 1} 1.5 L${k * 5 + 7} 6 L${k * 5 + 1} 10.5Z"/>`).join("")}</svg>`; b.addEventListener("click", () => this.setSpeed(i)); sp.appendChild(b); });
    this.setSpeed(0);
    // panel delegation
    $("panel").addEventListener("click", (e) => this.onPanelClick(e));
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") { if (!$("modal").classList.contains("hidden")) this.closeModal(); else this.select(0); } if (e.key === " " && (e.target as HTMLElement).tagName !== "BUTTON") { e.preventDefault(); this.setSpeed(this.game.speed ? 0 : 1); } });
    this.applyOverlays(); this.updateClock(); this.liveTimer = window.setInterval(() => this.updateLive(), 500);
  }

  // ---- layers ----
  applyOverlays() {
    for (const b of document.querySelectorAll<HTMLButtonElement>("#layers [data-layer]")) b.setAttribute("aria-pressed", String(this.overlays[b.dataset.layer as keyof Overlays]));
    this.r.setOverlays(this.overlays); $("tradeLegend").classList.toggle("hidden", !this.overlays.trade); this.updateLegend();
    try { localStorage.setItem("te-overlays", JSON.stringify(this.overlays)); } catch { /* storage unavailable: fine */ }
  }
  restoreOverlays() { try { const o = JSON.parse(localStorage.getItem("te-overlays") ?? "null"); if (o && typeof o.political === "boolean") this.overlays = { political: o.political, terrain: !!o.terrain, trade: !!o.trade }; } catch { /* ignore */ } }
  private zoom(f: number) { const c = this.r.camera; this.r.flyTo(c.cx, c.cy, Math.min(c.maxScale, Math.max(c.minScale, c.scale * f)), 280); }
  updateLegend() {
    if (!this.overlays.trade) return; const sh = this.game.shifts;
    $("tradeShifts").innerHTML = sh.length ? sh.slice(0, 5).map((s) => `<li>${esc(s.text)}</li>`).join("") : '<li class="dim">No route changes yet. Advance time or close a route.</li>';
  }

  // ---- clock ----
  setSpeed(i: number) { const was = this.game.speed; this.game.speed = i; for (const b of document.querySelectorAll<HTMLButtonElement>("#speeds .spd")) b.setAttribute("aria-pressed", String(Number(b.dataset.i) === i)); this.hooks.onSpeed(); if (i === 0 && was !== 0) this.hooks.autosave(); }
  updateClock() { $("date").textContent = this.game.date().text; }

  // ---- selection / panel ----
  select(id: number, fly = false) {
    this.selected = id; this.r.setSelected(id);
    if (!id) { this.panelOpen = false; $("panel").classList.add("hidden"); document.body.classList.remove("panel-open"); return; }
    this.panelOpen = true; this.collapsed = false; $("panel").classList.remove("hidden", "collapsed"); document.body.classList.add("panel-open"); this.renderPanel();
    requestAnimationFrame(() => {
      const p = this.game.data.provinceById.get(id)!; const ins = this.insets();
      if (fly) this.r.focusProvince(id, ins.bottom); else this.r.revealPoint(p.label[0], p.label[1], ins.bottom, ins.right);
    });
  }
  insets() { const el = $("panel"); if (!this.panelOpen) return { bottom: 0, right: 0 }; const wide = window.matchMedia("(min-width: 900px) and (min-aspect-ratio: 1/1), (orientation: landscape) and (max-height: 500px)").matches; return wide ? { bottom: 0, right: el.offsetWidth } : { bottom: el.offsetHeight, right: 0 }; }
  private owner(p: Province): { idx: number; c: Country | null } { const idx = this.game.world.provinceOwner[p.id - 1] ?? 0; return { idx, c: idx ? this.game.data.countries[idx - 1] ?? null : null }; }
  private nodesIn(p: Province) { return this.game.data.trade.graph.nodes.map((n, i) => ({ n, i })).filter((x) => x.n.province === p.id); }
  renderPanel() {
    const p = this.game.data.provinceById.get(this.selected); if (!p) return; const d = this.game.data, o = this.owner(p), rec = d.ownership[String(p.id)];
    const neigh = Object.entries(p.neighbors).map(([k, km]) => ({ p: d.provinceById.get(Number(k))!, km })).filter((x) => x.p).sort((a, b) => b.km - a.km);
    const basis = [...p.basis].map((ch) => d.meta.basis_legend[ch]).filter(Boolean).join(", ");
    const tn = this.nodesIn(p); const E = d.trade.graph.edges, N = d.trade.graph.nodes;
    const tradeHtml = tn.length ? tn.map(({ n, i }) => {
      const rows = E.map((e, ei) => ({ e, ei })).filter(({ e }) => e.a === i || e.b === i).map(({ e, ei }) => {
        const other = N[e.a === i ? e.b : e.a]!; const op = d.provinceById.get(other.province);
        return `<li class="route"><div class="r1"><b>${esc(short(other.name))}</b><span class="tag k-${esc(e.kind)}">${esc(e.kind)}</span></div>
          <div class="r2">${op ? esc(op.name.replace(/\s*\(.*\)/, "")) : ""} · ${esc(e.family.replace(/_/g, " "))} · ${e.distance_km} km</div>
          <div class="r3"><span>Security <b data-live="sec" data-e="${ei}">–</b></span><span>Flow <b data-live="flow" data-e="${ei}">–</b></span><span data-live="status" data-e="${ei}"></span>
          <button class="mini" data-act="toggle-edge" data-e="${ei}"></button></div></li>`;
      }).join("");
      return `<div class="node"><div class="nh"><span class="nd"></span><b>${esc(short(n.name))}</b><span class="dim">${esc(n.kind)}</span></div><ul class="routes">${rows || '<li class="dim">No routes in the candidate network.</li>'}</ul></div>`;
    }).join("") : '<p class="dim">No trade node in this province in the candidate network.</p>';
    $("panelBody").innerHTML = `
      <div class="ph"><div class="ph-main"><h2>${esc(p.name)}</h2><div class="seat">Seat: ${esc(p.seat)}</div></div></div>
      <button class="polity" data-act="focus-polity" data-i="${o.idx}">
        <span class="sw" style="background:${esc(o.c?.color ?? "#999")}"></span>
        <span class="pn"><b>${esc(o.c?.name ?? "Unowned")}</b><small>${esc(KIND_LABEL[o.c?.kind ?? ""] ?? o.c?.kind ?? "")} · tap to highlight</small></span>${rec ? badge(rec.confidence) : ""}</button>
      ${rec?.note ? `<p class="note">Ownership note: ${esc(rec.note)}</p>` : ""}
      <dl class="facts">
        <div><dt>Region</dt><dd>${esc(d.meta.regions[p.region] ?? p.region)}</dd></div>
        <div><dt>Terrain</dt><dd>${esc(TERRAIN_LABEL[p.terrain] ?? p.terrain)}</dd></div>
        <div><dt>Area</dt><dd>≈ ${Math.round(p.area_km2 / 1000).toLocaleString("en")}k km²</dd></div>
        <div><dt>Coast</dt><dd>${p.coastal ? "Yes" : "Inland"}</dd></div>
        <div><dt>Population</dt><dd><b data-live="pop">–</b><small class="dim"> modelled</small></dd></div>
        <div><dt>Density</dt><dd data-live="dens">–</dd></div>
        <div><dt>Development</dt><dd data-live="dev">–</dd></div>
        <div><dt>Food supply</dt><dd data-live="food">–</dd></div>
        <div><dt>Output</dt><dd data-live="out">–</dd></div>
        <div><dt>Stability</dt><dd><b data-live="stab">–</b><small class="dim" data-live="stabnote"></small></dd></div>
      </dl>
      <p class="dim sm">${this.game.world.econ.projected ? "This campaign was upgraded from an older save: its population and economy are a model projection from 610, not a record of the campaign. " : ""}Population, food, development and output come from a simple simulation with assumed starting values. They are model estimates, not historical figures. Stability responds to food shortage, crowding and economic conditions; taxes, rulers and war are not modelled yet.</p>
      <h3>Government <small class="dim">(model data)</small></h3><div id="gov" data-live="gov"></div>
      <h3>Trade connections</h3>${tradeHtml}
      <h3>Neighbours</h3><div class="chips">${neigh.map((x) => `<button class="chip" data-act="goto" data-id="${x.p.id}">${esc(short(x.p.name))}</button>`).join("") || '<span class="dim">None</span>'}</div>
      <h3>About this record</h3>
      <div class="rec"><div>Province definition ${badge(p.confidence)}</div>
      <p class="dim">Boundaries are this project's own estimate, drawn from: ${esc(basis || "not stated")}. No source has been verified yet for this record; sources listed in the project are candidates only.</p>
      ${p.note ? `<p class="note"><b>Project note (unverified, written for this project):</b> ${esc(p.note)}</p>` : ""}</div>`;
    $("panelTitle").textContent = p.name; this.syncCollapse(); this.updateLive();
  }
  /** Read-only political panel for the owner of province `id` (M3.1). Everything here is generated by the model: no personal names, no historical claims. */
  private govHtml(id: number): string {
    const w = this.game.world, slot = w.provinceOwner[id - 1] ?? 0, pol = w.polity, c = slot ? this.game.data.countries[slot - 1] : null;
    if (!c || !pol.ready) return '<p class="dim sm">No government data.</p>';
    if (slot === 49 && c.kind === "stateless") return '<p class="dim sm">Stateless land: no ruler, treasury or taxes.</p>';
    const f = this.game.polSys.finance(w, slot); if (!f) return '<p class="dim sm">No government data.</p>';
    const age = Math.floor((w.tick - pol.rulerBorn[slot]!) / 365), reign = Math.floor((w.tick - pol.rulerAccession[slot]!) / 365);
    const capId = pol.capital[slot]!, cap = this.game.data.provinceById.get(capId);
    const heirs = (() => { let n = 0; for (let i = 0; i < pol.heirCount; i++) if (pol.heirPolity[i] === slot) n++; return n; })();
    const st = f.balance >= 0 ? `Treasury ${fmtPop(f.balance)}` : `Debt ${fmtPop(f.debt)} (limit ${fmtPop(f.cap)})`;
    return `<dl class="facts">
      <div><dt>Ruler</dt><dd>Ruler of ${esc(short(c.name))} <small class="dim">(model)</small>, age ${age}, reigning ${reign} yr</dd></div>
      <div><dt>Ability</dt><dd>${pol.rulerAdmin[slot]} / 10 administration · legitimacy ${pol.legitimacy[slot]!.toFixed(0)}</dd></div>
      <div><dt>Heirs</dt><dd>${heirs} <small class="dim">generated</small>${pol.regency[slot] ? " · child ruler, regency" : ""}${pol.crisis[slot] ? " · succession crisis" : ""}</dd></div>
      <div><dt>Capital</dt><dd>${esc(cap ? short(cap.name) : "–")} <small class="dim">${cap && short(cap.seat) !== short(cap.name) ? esc(cap.seat) : ""}</small></dd></div>
      <div><dt>Tax rate</dt><dd>${(f.taxRate * 100).toFixed(1)}% · collected ${fmtPop(f.revenue)}/yr of ${fmtPop(f.spendDemand)} needed</dd></div>
      <div><dt>Finances</dt><dd>${st}${f.phi < 0.99 ? ` · only ${Math.round(f.phi * 100)}% of spending funded` : ""}</dd></div>
      <div><dt>Corruption</dt><dd>${(f.corruption * 100).toFixed(0)}% · administration ${f.adminEff.toFixed(0)}/100</dd></div></dl>
      <p class="dim sm">${pol.projected ? "Rulers, houses and treasuries were generated when this older save was upgraded: model data, not simulated history. " : ""}Rulers, ages, abilities and treasuries at the start are generated by the model, not drawn from history; capitals are the project's proposed historical list. Rulers die, heirs are born and successions follow fixed model rules (hereditary, or elective for confederations, khaganates and city-states); real dynasties and events are not modelled.</p>`;
  }
  private syncCollapse() { $("panel").classList.toggle("collapsed", this.collapsed); }
  updateLive() {
    if (this.panelOpen) {
      const w = this.game.world, t = w.trade; const p = this.selected;
      for (const el of $("panelBody").querySelectorAll<HTMLElement>("[data-live]")) {
        const k = el.dataset.live, e = Number(el.dataset.e);
        const i = p - 1, ec = w.econ;
        if (k === "gov") el.innerHTML = this.govHtml(p);
        else if (k === "stab") el.textContent = (w.provinceStability[i] ?? 0).toFixed(0);
        else if (k === "stabnote") el.textContent = ` → tends to ${(ec.stabTarget[i] ?? 0).toFixed(0)}`;
        else if (k === "pop") el.textContent = `≈ ${fmtPop(ec.pop[i] ?? 0)}`;
        else if (k === "dens") el.textContent = `≈ ${((ec.pop[i] ?? 0) / Math.max(1, this.game.data.provinceById.get(p)?.area_km2 ?? 1)).toFixed(1)} per km²`;
        else if (k === "dev") el.textContent = `${(ec.dev[i] ?? 0).toFixed(0)} / 100`;
        else if (k === "food") { const r = ec.foodRatio[i] ?? 1; el.textContent = r >= 1.05 ? `Surplus (${Math.round(r * 100)}% of need)` : r >= 0.95 ? "Adequate" : r >= 0.7 ? `Shortage (${Math.round(r * 100)}% of need)` : `Famine (${Math.round(r * 100)}% of need)`; }
        else if (k === "out") el.textContent = `${fmtPop((ec.output[i] ?? 0) * 1)} value/yr · ${((ec.output[i] ?? 0) / Math.max(1, ec.pop[i] ?? 1)).toFixed(2)} per person`;
        else if (k === "sec") el.textContent = `${t.security[e]}%`;
        else if (k === "flow") el.textContent = t.flow[e]! > 0.01 ? t.flow[e]!.toFixed(1) : "none";
        else if (k === "status") { el.textContent = t.closed[e] ? "Closed" : t.flow[e]! > 0.01 ? "Carrying trade" : "Idle"; el.className = t.closed[e] ? "st closed" : t.flow[e]! > 0.01 ? "st active" : "st idle"; }
      }
      for (const b of $("panelBody").querySelectorAll<HTMLButtonElement>('[data-act="toggle-edge"]')) b.textContent = t.closed[Number(b.dataset.e)] ? "Reopen route" : "Close route";
    }
    this.updateClock();
  }
  private onPanelClick(e: Event) {
    const t = (e.target as HTMLElement).closest<HTMLElement>("[data-act]"); if (!t) { if ((e.target as HTMLElement).closest("#panelHead")) { /* handled below */ } return; }
    const act = t.dataset.act;
    if (act === "goto") this.select(Number(t.dataset.id), true);
    else if (act === "focus-polity") { const i = Number(t.dataset.i); if (i) this.setFocus(i, true); }
    else if (act === "toggle-edge") {
      const ei = Number(t.dataset.e); this.game.command({ type: "SET_EDGE_CLOSED", edge: ei, closed: !this.game.world.trade.closed[ei] });
      this.r.requestRender(); this.updateLive(); this.updateLegend(); this.hooks.autosave();
    }
  }
  togglePanelCollapse() { this.collapsed = !this.collapsed; this.syncCollapse(); }

  // ---- polity focus ----
  setFocus(idx: number, fly = false) {
    this.focus = idx; this.r.setFocusPolity(idx); const c = idx ? this.game.data.countries[idx - 1] : null;
    $("focusBar").classList.toggle("hidden", !idx); if (c) $("focusName").textContent = c.name;
    if (idx && fly) { this.r.focusPolityView(idx, this.insets().bottom); }
  }
  private polityStats() {
    const w = this.game.world, d = this.game.data; const rows = d.countries.map((c, i) => ({ c, idx: i + 1, n: 0, area: 0 }));
    for (const p of d.provinces) { const o = w.provinceOwner[p.id - 1] ?? 0; if (o) { rows[o - 1]!.n++; rows[o - 1]!.area += p.area_km2; } }
    return rows.filter((r) => r.n > 0).sort((a, b) => b.area - a.area);
  }
  openPolities() {
    const rows = this.polityStats();
    this.modal(`Polities in ${this.game.date().year} AD`, `<p class="dim sm">${rows.length} polities own provinces. Tap one to highlight it and zoom to its lands.</p><ul class="plist">${rows.map((r) => `<li><button data-pol="${r.idx}"><span class="sw" style="background:${esc(r.c.color)}"></span><span class="pn"><b>${esc(r.c.name)}</b><small>${esc(KIND_LABEL[r.c.kind] ?? r.c.kind)} · ${r.n} province${r.n > 1 ? "s" : ""}</small></span>${badge(r.c.confidence)}</button></li>`).join("")}</ul>`);
    for (const b of $("modalBody").querySelectorAll<HTMLButtonElement>("[data-pol]")) b.addEventListener("click", () => { this.closeModal(); this.setFocus(Number(b.dataset.pol), true); });
  }

  // ---- menu / saves ----
  async openMenu() {
    const slots = ["slot1", "slot2", "slot3"]; let metas: Record<string, { dateText: string; savedAt: number }> = {}; let err = "";
    try { for (const m of await this.store.listMeta()) metas[m.slot] = m; } catch { err = "Saving is unavailable in this browser mode (private browsing or storage blocked)."; }
    const fmt = (s: string) => { const m = metas[s]; return m ? `${esc(m.dateText)} <span class="dim">· saved ${new Date(m.savedAt).toLocaleString()}</span>` : '<span class="dim">Empty</span>'; };
    const row = (s: string, label: string, canSave: boolean) => `<li class="slot"><div class="sl"><b>${label}</b><div class="sm">${fmt(s)}</div></div>${canSave ? `<button class="btn" data-save="${s}" ${err ? "disabled" : ""}>Save</button>` : ""}<button class="btn" data-load="${s}" ${metas[s] ? "" : "disabled"}>Load</button>${canSave && metas[s] ? `<button class="btn ghost" data-del="${s}" aria-label="Delete ${label}">✕</button>` : ""}</li>`;
    this.modal("Menu", `${err ? `<p class="warn">${esc(err)}</p>` : ""}<h3>Save and load</h3><ul class="slots">${row("autosave", "Autosave", false)}${slots.map((s, i) => row(s, `Slot ${i + 1}`, true)).join("")}</ul>
      <p class="dim sm">Autosave runs when time is paused, every game year while time runs, and when you leave the page.</p>
      <h3>Game</h3><button class="btn wide" id="newGame">New game (1 January 610)</button>
      <h3>Backup</h3><div class="row2"><button class="btn" id="exportBtn">Export save</button><button class="btn" id="importBtn">Import save</button></div><input type="file" id="importFile" accept=".json,application/json" hidden>
      <p class="dim sm">Exports the current game as a file you can keep or move to another device. Browsers can clear site storage, so export anything you care about.</p>
      <h3>About this build</h3><p class="dim sm">Build ${esc(this.hooks.build())}. ${esc(this.hooks.offline())}</p><button class="btn wide" id="updBtn">Check for updates</button>
      <p class="dim sm">Map: Natural Earth 1:10m coastlines, lakes and rivers (modern geography, reference only). Provinces, polities and trade nodes are this project's own estimates; none are marked as documented yet. Population, food and a simple provincial economy are simulated from assumed starting values (not historical data); armies and diplomacy are not simulated yet.</p>`);
    const b = $("modalBody");
    b.querySelectorAll<HTMLButtonElement>("[data-save]").forEach((x) => x.addEventListener("click", async () => { await this.save(x.dataset.save!); this.openMenu(); }));
    b.querySelectorAll<HTMLButtonElement>("[data-load]").forEach((x) => x.addEventListener("click", async () => { if (await this.load(x.dataset.load!)) this.closeModal(); }));
    b.querySelectorAll<HTMLButtonElement>("[data-del]").forEach((x) => x.addEventListener("click", async () => { try { await this.store.remove(x.dataset.del!); } catch { /* ignore */ } this.openMenu(); }));
    $("exportBtn").addEventListener("click", () => this.exportSave());
    $("importBtn").addEventListener("click", () => $<HTMLInputElement>("importFile").click());
    $<HTMLInputElement>("importFile").addEventListener("change", async (ev) => { const f = (ev.target as HTMLInputElement).files?.[0]; if (!f) return; try { this.game.load(await f.text()); this.afterWorldReplaced(); this.closeModal(); this.toast(this.game.takeNotice() || `Imported · ${this.game.date().text}`); this.hooks.autosave(); } catch (e) { this.toast(`Could not import: ${(e as Error).message}`); } });
    $("updBtn").addEventListener("click", async () => { $("updBtn").setAttribute("disabled", ""); this.toast(await this.hooks.checkUpdate()); $("updBtn").removeAttribute("disabled"); });
    $("newGame").addEventListener("click", () => { if (confirm("Start a new game at 1 January 610? Unsaved progress is lost.")) { this.game.reset(); this.afterWorldReplaced(); this.closeModal(); this.toast("New game started"); } });
  }
  exportSave() {
    const d = this.game.date(); const name = `three-empires-${d.year}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}.json`;
    const url = URL.createObjectURL(new Blob([this.game.save()], { type: "application/json" })); const a = document.createElement("a"); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000); this.toast("Save file exported");
  }
  async save(slot: string) {
    try { await this.store.write(slot, this.game.save(), { tick: this.game.world.tick, dateText: this.game.date().text }); this.toast(slot === "autosave" ? "Autosaved" : "Game saved"); return true; }
    catch { this.toast("Could not save in this browser mode"); return false; }
  }
  async load(slot: string) {
    try { const s = await this.store.read(slot); if (!s) { this.toast("Nothing to load"); return false; } this.game.load(s); this.afterWorldReplaced(); this.toast(this.game.takeNotice() || `Loaded · ${this.game.date().text}`); return true; }
    catch (e) { this.toast(`Could not load: ${(e as Error).message}`); return false; }
  }
  afterWorldReplaced() { this.setSpeed(0); this.hooks.onLoaded(); this.updateClock(); this.updateLegend(); if (this.selected) this.renderPanel(); }

  // ---- modal / toast ----
  modal(title: string, html: string) { $("modalTitle").textContent = title; $("modalBody").innerHTML = html; $("modal").classList.remove("hidden"); document.body.classList.add("modal-open"); }
  closeModal() { $("modal").classList.add("hidden"); document.body.classList.remove("modal-open"); }
  private toastT = 0;
  toast(msg: string) { const t = $("toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(this.toastT); this.toastT = window.setTimeout(() => t.classList.remove("show"), 3200); }
}
