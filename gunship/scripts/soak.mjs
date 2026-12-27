// Real input on the built game, automatic quality, and ten simulated minutes with every effect live.
import { createRequire } from 'node:module';
import { preview } from 'vite';
const require = createRequire(import.meta.url); let pw; try { pw = require('playwright'); } catch { pw = require('/opt/node22/lib/node_modules/playwright'); }
const server = await preview({ preview: { port: 4200 }, logLevel: 'error' }), base = server.resolvedUrls.local[0], bad = [];
const browser = await pw.chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
const ok = (c, s) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${s}`); if (!c) bad.push(s); };
const open = async (o, q) => { const c = await browser.newContext(o), p = await c.newPage(); p.on('pageerror', (e) => bad.push(e.message)); p.on('console', (m) => { if (m.type() === 'error') bad.push(m.text()); }); await p.goto(`${base}?${q}`); await p.waitForFunction(() => window.gs); return p; };
const text = (p, t) => p.getByRole('button', { name: t }).first();

async function phone() {
  const p = await open({ viewport: { width: 667, height: 375 }, isMobile: true, hasTouch: true }, 'q=0');
  await text(p, 'First Light').tap(); await p.waitForFunction(() => !gs.demo && gs.w.tick > 5);
  ok(await p.evaluate(() => gs.sound.state === 'running'), 'touch unlocks audio');
  const small = await p.evaluate(() => [...document.querySelectorAll('#ui button')].filter((b) => b.offsetParent).map((b) => [b.textContent, b.getBoundingClientRect()]).filter(([, r]) => r.width < 44 || r.height < 44 || r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight).map(([t]) => t)); ok(!small.length, `gun view targets at least 44 px and on screen ${small}`);
  const cdp = await p.context().newCDPSession(p), T = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts });
  await p.evaluate(() => { const c = gs.sound.c, a = c.createAnalyser(); a.fftSize = 2048; gs.sound.out.connect(a); window.pk = 0; const d = new Float32Array(2048); setInterval(() => { a.getFloatTimeDomainData(d); for (const v of d) pk = Math.max(pk, Math.abs(v)); }, 30); });
  const a0 = await p.evaluate(() => [gs.aim.x, gs.aim.z]); await T('touchStart', [{ x: 200, y: 220, id: 1 }]); await T('touchMove', [{ x: 260, y: 250, id: 1 }]); await T('touchMove', [{ x: 300, y: 260, id: 1 }]);
  const a1 = await p.evaluate(() => [gs.aim.x, gs.aim.z]); ok(Math.hypot(a1[0] - a0[0], a1[1] - a0[1]) > 5, 'drag moves the aim');
  const f = await p.locator('#fire').boundingBox(); const n0 = await p.evaluate(() => gs.w.gs.guns[1].ammo); await T('touchStart', [{ x: 300, y: 260, id: 1 }, { x: f.x + 48, y: f.y + 48, id: 2 }]); await p.waitForTimeout(1800); await T('touchEnd', []);
  const g = await p.evaluate(() => ({ a: gs.w.gs.guns[1].ammo, t: gs.w.gs.trigger, pk })); ok(g.a < n0, `second thumb fires while the first aims (${n0} to ${g.a})`); await p.waitForTimeout(900); ok(!(await p.evaluate(() => gs.w.gs.trigger)), 'release stops firing');
  const pk = await p.evaluate(() => pk); ok(pk > 0.05 && pk < 2.5, `audio is live, peak ${pk.toFixed(2)} before the limiter`);
  await text(p, 'WHOT').tap(); ok((await p.evaluate(() => gs.s.mode)) === 3, 'sensor button cycles'); await text(p, 'Command').tap(); ok((await p.evaluate(() => gs.s.view)) === 'cmd', 'view button switches');
  await p.evaluate(() => { const s = gs.w.squads.find((q) => q.side === 0); gs.rig.x = s.x; gs.rig.z = s.z; }); await p.waitForTimeout(1500);
  const q = await p.evaluate(() => { const s = gs.w.squads.find((q) => q.side === 0), o = gs.project(s.x, s.y + 1, s.z); return o; }); await p.touchscreen.tap(q.x, q.y); await p.waitForTimeout(500); ok((await p.evaluate(() => gs.s.sel.size)) === 1, 'tap selects a squad');
  await text(p, 'Move').tap(); await p.touchscreen.tap(360, 120); await p.waitForTimeout(700); ok((await p.evaluate(() => gs.w.squads.find((q) => q.side === 0).order)) === 'move', 'order button then tap sends it');
  const d0 = await p.evaluate(() => gs.rig.dist); await T('touchStart', [{ x: 280, y: 200, id: 1 }, { x: 380, y: 200, id: 2 }]); await T('touchMove', [{ x: 230, y: 200, id: 1 }, { x: 430, y: 200, id: 2 }]); await T('touchEnd', []); ok((await p.evaluate(() => gs.rig.dist)) < d0 * 0.7, 'pinch zooms');
  await text(p, 'Menu').tap(); const t0 = await p.evaluate(() => gs.w.tick); await p.waitForTimeout(500); ok((await p.evaluate(() => gs.w.tick)) === t0, 'menu pauses'); await text(p, 'Quit').tap(); ok(await p.evaluate(() => gs.demo), 'quit returns to missions'); await p.context().close();
}
async function desk() {
  const p = await open({ viewport: { width: 800, height: 450 } }, 'q=0'); await text(p, 'Hill 402').click(); await p.waitForFunction(() => !gs.demo && gs.w.tick > 5);
  await p.keyboard.press('g'); ok((await p.evaluate(() => gs.s.sel.size)) >= 4, 'G selects all'); await p.mouse.click(420, 200, { button: 'right' }); await p.waitForTimeout(600); ok(await p.evaluate(() => [...gs.s.sel].every((i) => ['move', 'attack'].includes(gs.w.squad(i).order) || gs.w.squad(i).kind === 'eng')), 'right click orders');
  await p.keyboard.press('b'); await text(p, 'MG team').click(); await p.waitForTimeout(500); ok((await p.evaluate(() => gs.w.sides[0].queue.length + gs.w.squads.filter((s) => s.side === 0 && s.kind === 'mg').length)) >= 2, 'shop buys');
  await p.keyboard.press('Escape'); await p.keyboard.press('Escape'); await p.mouse.move(300, 120); await p.mouse.down(); await p.mouse.move(520, 300, { steps: 4 }); await p.mouse.up(); await p.keyboard.press('Tab'); ok((await p.evaluate(() => gs.s.view)) === 'gun', 'Tab opens guns');
  await p.keyboard.press('1'); await p.mouse.move(400, 225); const n = await p.evaluate(() => gs.w.gs.guns[0].ammo); await p.mouse.down(); await p.waitForTimeout(1200); await p.mouse.up(); ok((await p.evaluate(() => gs.w.gs.guns[0].ammo)) < n, 'mouse fires the 25'); await p.context().close();
}
async function quality() {
  const p = await open({ viewport: { width: 400, height: 225 } }, 'manual&q=auto'); const r = await p.evaluate(() => { gs.start('light'); const a = gs.tier; gs.load(40); gs.load(40); const b = gs.tier; for (let i = 0; i < 6; i++) gs.load(40); const c = gs.tier; gs.frame(); return { a, b, c }; }); ok(r.a === 2 && r.b < r.a && r.c === 0, `load drops quality ${r.a} to ${r.b} to ${r.c}`); await p.context().close();
}
async function soak(id, tier, sec) {
  const p = await open({ viewport: { width: 422, height: 195 } }, `manual&q=${tier}`);
  const r = await p.evaluate(({ id, sec }) => { let sim = 0, vis = 0, n = 0, calls = 0, tris = 0, parts = 0, peak = 0, runs = 0, seed = 3; const go = () => { gs.start(id, { seed: seed++, style: ['town', 'ridge', 'farmland'][runs++ % 3] }); gs.s.view = runs % 2 ? 'cmd' : 'gun'; gs.s.mode = 0; }; go(); const st = { t: 0, id: 0 }, o = gs.run;
    void st; void o; const W = gs.w.constructor.prototype, step = W.step; W.step = function () { const a = performance.now(); step.call(this); const d = performance.now() - a; sim += d; n++; peak = Math.max(peak, d); }; for (let t = 0; t < sec; t += 5) { const a = performance.now(), s0 = sim; if (gs.w.over) go(); gs.w.cmds.push({ t: 'gun', i: 2 }); gs.run(5, true); vis += performance.now() - a - (sim - s0); calls = Math.max(calls, gs.view.info.calls); tris = Math.max(tris, gs.view.info.tris); parts = Math.max(parts, gs.view.fx.count); } return { sim: sim / n, vis: vis / n, peak, calls, tris, parts, runs, err: gs.err }; }, { id, sec });
  console.log(`     ${id} tier ${tier}: ${sec} s over ${r.runs} matches, sim ${r.sim.toFixed(2)} ms (peak ${r.peak.toFixed(1)}), view ${r.vis.toFixed(2)} ms, max ${r.calls} calls, ${(r.tris / 1000) | 0}k tris, ${r.parts} particles`);
  ok(!r.err.length, `${id} soak has no errors ${r.err}`); ok(r.sim < 6, 'sim under 6 ms'); ok(r.parts <= [600, 2000, 6000][tier], 'particles inside the pool'); if (tier < 2) { ok(r.calls < 150, 'under 150 draw calls'); ok(r.tris < 400000, 'under 400k triangles'); } await p.context().close();
}
const only = process.argv[2]; const sets = { input: [phone, desk, quality], soak: [() => soak('skirmish', 1, 300), () => soak('blackout', 1, 300)] };
await Promise.all((only ? sets[only] : [...sets.input, ...sets.soak]).map((f) => f().catch((e) => bad.push(String(e))))); await browser.close(); await server.close();
if (bad.length) { console.error('FAILED\n' + [...new Set(bad)].join('\n')); process.exit(1); } console.log('soak ok'); process.exit(0);
