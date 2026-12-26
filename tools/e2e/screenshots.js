const { chromium, devices } = require('playwright'); const S = process.argv[2]; const BASE = 'http://localhost:8081/three-empires/';
(async () => {
  const b = await chromium.launch();
  const mk = async (name, opts) => { const ctx = await b.newContext({ ...opts, deviceScaleFactor: 2, hasTouch: true, isMobile: true }); const p = await ctx.newPage(); await p.goto(BASE); await p.waitForSelector('#loading', { state: 'detached' }); await p.waitForTimeout(700); return { ctx, p, name }; };
  const fly = (p, k, s, dx = 0, dy = 0) => p.evaluate(([k, s, dx, dy]) => { const t = window.__threeEmpires; const pr = t.data.provinces.find(x => x.key === k); t.renderer.flyTo(pr.label[0] + dx, pr.label[1] + dy, s, 1); }, [k, s, dx, dy]);
  // 390x844 low zoom, mid zoom, trade corridors
  let { ctx, p } = await mk('a', { viewport: { width: 390, height: 844 }, userAgent: devices['iPhone 14'].userAgent });
  await p.screenshot({ path: S + '/G1_low_zoom.png' });
  await fly(p, 'irn_media', 1.3, 0, 10); await p.waitForTimeout(500); await p.screenshot({ path: S + '/G2_mid_zoom_cities.png' });
  await fly(p, 'cas_sogdiana', 3.2); await p.waitForTimeout(500).catch(() => {});
  await ctx.close();
  // terrain off political off => regions at low zoom
  ({ ctx, p } = await mk('b', { viewport: { width: 390, height: 844 }, userAgent: devices['iPhone 14'].userAgent }));
  await p.click('#layers [data-layer=political]'); await p.waitForTimeout(500); await p.screenshot({ path: S + '/G3_regions_no_political.png' });
  await p.click('#layers [data-layer=political]'); await p.click('#layers [data-layer=trade]'); await fly(p, 'cas_sogdiana', 1.0); await p.waitForTimeout(700); await p.screenshot({ path: S + '/G4_trade_corridors.png' });
  await fly(p, 'byz_constantinople', 2.4); await p.waitForTimeout(700); await p.screenshot({ path: S + '/G5_high_zoom_trade.png' });
  await ctx.close();
  // device size sweep with panel open
  for (const [n, w, h] of [['se', 375, 667], ['promax', 430, 932], ['land', 844, 390], ['small_land', 667, 375]]) {
    ({ ctx, p } = await mk(n, { viewport: { width: w, height: h } }));
    await p.evaluate(() => { const t = window.__threeEmpires; const pr = t.data.provinces.find(x => x.key === 'irn_fars'); t.renderer.flyTo(pr.label[0], pr.label[1], 1.6, 1); t.ui.select(pr.id); }); await p.waitForTimeout(900);
    await p.click('#layers [data-layer=trade]').catch(() => {});
    await p.screenshot({ path: S + '/D_' + n + '.png' });
    const over = await p.evaluate(() => { const r = (id) => document.getElementById(id).getBoundingClientRect(); const a = r('layers'), pn = r('panel'); const vw = innerWidth, vh = innerHeight; return { layersBelowSheet: a.bottom <= pn.top + 1 || a.left >= pn.right || a.right <= pn.left, sheetTop: Math.round(pn.top), layersBottom: Math.round(a.bottom), layersRight: Math.round(a.right), vw, vh }; });
    console.log(n, JSON.stringify(over)); await ctx.close();
  }
  await b.close();
})();
