const { chromium, devices } = require('playwright'); const fs = require('fs'); const S = process.argv[2]; const BASE = process.argv[3];
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
(async () => {
  const b = await chromium.launch(); const errs = [];
  const ctx = await b.newContext({ ...devices['iPhone 14'], deviceScaleFactor: 2, acceptDownloads: true }); const p = await ctx.newPage();
  p.on('pageerror', e => errs.push(e.message)); p.on('console', m => { if (m.type()==='error') errs.push(m.text()); });
  const boot = async () => { await p.goto(BASE); await p.waitForSelector('#loading', { state: 'detached' }); await p.waitForTimeout(500); };
  await boot();
  const T = () => p.evaluate(() => window.__threeEmpires.game.world.tick);
  // 1 time, autosave, save/load
  await p.click('#speeds .spd[data-i="3"]'); await p.waitForTimeout(1500); await p.click('#speeds .spd[data-i="0"]'); const t1 = await T(); ok(t1 > 20, 'time advances');
  await p.waitForTimeout(400); await boot(); ok(await T() === t1, 'autosave resumes after reload');
  await p.click('#menuBtn'); await p.click('[data-save="slot1"]'); await p.waitForTimeout(300); await p.click('#modalClose');
  await p.click('#speeds .spd[data-i="3"]'); await p.waitForTimeout(1000); await p.click('#speeds .spd[data-i="0"]'); const t2 = await T(); ok(t2 > t1, 'advanced');
  await p.click('#menuBtn'); await p.click('[data-load="slot1"]'); await p.waitForTimeout(300); ok(await T() === t1, 'slot load restores');
  // 2 export / import round trip
  await p.click('#menuBtn'); const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#exportBtn')]); const path = S + '/export.json'; await dl.saveAs(path);
  ok(JSON.parse(fs.readFileSync(path, 'utf8')).format === 'three-empires-save', 'export produces a save file (' + dl.suggestedFilename() + ')');
  await p.click('#modalClose'); await p.click('#speeds .spd[data-i="3"]'); await p.waitForTimeout(800); await p.click('#speeds .spd[data-i="0"]'); ok(await T() > t1, 'advanced again');
  await p.click('#menuBtn'); await p.setInputFiles('#importFile', path); await p.waitForTimeout(500); ok(await T() === t1, 'import restores exported state');
  await p.click('#menuBtn'); await p.click('#updBtn'); await p.waitForTimeout(800); ok((await p.textContent('#toast')).includes('latest build'), 'update check says up to date: ' + await p.textContent('#toast')); await p.click('#modalClose');
  // 3 tolerant tap: tap just offshore of a coastal province
  const near = await p.evaluate(() => { const t = window.__threeEmpires; const r = t.renderer; const pr = t.data.provinces.find(x => x.key === 'irn_fars'); r.camera.scale = 1.2; r.camera.cx = pr.label[0]; r.camera.cy = pr.label[1]; r.camera.clamp(); const c = r.camera;
    // walk south from label until hit() fails, tap 6px beyond the coast
    for (let y = 0; y < 400; y += 2) { const [sx, sy] = c.toScreen(pr.label[0], pr.label[1]); if (!r.hit(sx, sy + y)) return { x: sx, y: sy + y + 6, direct: r.hit(sx, sy + y + 6), picked: r.pick(sx, sy + y + 6), id: pr.id, ok: [pr.id, ...Object.keys(pr.neighbors).map(Number)] }; } return null; });
  ok(near && near.direct === 0 && near.ok.includes(near.picked), 'tap 6px off the coast still selects the province (direct ' + (near && near.direct) + ', picked ' + (near && near.picked) + ')');
  // 4 page never scrolls; map drags
  await p.evaluate(() => { const t = window.__threeEmpires; t.renderer.resetView(false); });
  const sc0 = await p.evaluate(() => [window.scrollY, document.documentElement.scrollTop]);
  const cx0 = await p.evaluate(() => window.__threeEmpires.renderer.camera.cx);
  await p.touchscreen.tap(200, 400); // select something
  await p.mouse.move(200, 500); await p.mouse.down(); await p.mouse.move(120, 300, { steps: 8 }); await p.mouse.up(); await p.waitForTimeout(300);
  ok((await p.evaluate(() => window.scrollY)) === 0, 'page did not scroll during drag');
  ok(await p.evaluate(() => window.__threeEmpires.renderer.camera.cx) !== cx0, 'drag moved the map');
  // 5 draw cost with every overlay, at several zooms (desktop chromium; CPU throttled 4x as rough proxy)
  const cdp = await ctx.newCDPSession(p); await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const res = await p.evaluate(async () => { const t = window.__threeEmpires, r = t.renderer; t.ui.overlays = { political: true, terrain: true, trade: true }; t.ui.applyOverlays(); const out = {}; const cv = document.getElementById('map'); const g = cv.getContext('2d');
    for (const [name, s, k] of [['full', 0.5, 'irn_fars'], ['region', 1.5, 'irn_fars'], ['province', 4, 'mes_hira']]) { const pr = t.data.provinces.find(x => x.key === k); r.camera.scale = s; r.camera.cx = pr.label[0]; r.camera.cy = pr.label[1]; r.camera.clamp();
      for (const lite of [true, false]) { const times = []; for (let i = 0; i < 10; i++) { r.camera.cx += 3; const t0 = performance.now(); r.draw(lite); g.getImageData(0, 0, 1, 1); times.push(performance.now() - t0); } times.sort((a, b) => a - b); out[name + (lite ? '/moving' : '/still')] = Math.round(times[5]); } }
    return out; });
  console.log('median draw ms during motion, all overlays, 4x CPU throttle:', JSON.stringify(res)); await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  console.log('errors', JSON.stringify(errs)); await b.close();
})();
