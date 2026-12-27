// Plays the built game in Chromium and writes screenshots to proof/. Usage: node scripts/proof.mjs [phase]
import { createRequire } from 'node:module';
import { preview } from 'vite';
const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch { pw = require('/opt/node22/lib/node_modules/playwright'); }
const only = process.argv[2] ? Number(process.argv[2]) : 0;
const pick = process.argv[3] ?? "";
const server = await preview({ preview: { port: 4100 + only, strictPort: false }, logLevel: 'error' });
const base = server.resolvedUrls.local[0], errors = [];
const browser = await pw.chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const DESK = { viewport: { width: 1280, height: 720 } }, IPHONE = { viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, PORT = { ...IPHONE, viewport: { width: 390, height: 844 } };
async function shot(phase, name, device, q, setup, arg) {
  if (only && only !== phase || pick && !name.includes(pick)) return;
  const ctx = await browser.newContext(device), page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error' || /WebGL|THREE/.test(m.text()) && m.type() === 'warning' && !/GPU stall/.test(m.text())) errors.push(`${name}: ${m.text()}`); }); page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  await page.goto(`${base}?manual&q=${q}`); await page.waitForFunction(() => window.gs);
  await page.evaluate(setup, arg); await page.waitForTimeout(60);
  // Black or flat frames are failures.
  const dev = await page.evaluate(() => { gs.frame(0.0001); const g = document.getElementById('gl'), c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d'); x.drawImage(g, 0, 0, 64, 64); const d = x.getImageData(0, 0, 64, 64).data; let s = 0, s2 = 0, n = 0; for (let i = 0; i < d.length; i += 4) { const v = d[i] * .3 + d[i + 1] * .6 + d[i + 2] * .1; s += v; s2 += v * v; n++; } return { mean: s / n, dev: Math.sqrt(s2 / n - (s / n) ** 2), calls: gs.view.info.calls, tris: gs.view.info.tris }; });
  if (dev.dev < 5) errors.push(`${name}: flat image (deviation ${dev.dev.toFixed(1)})`);
  if (q < 2 && (dev.tris > 400000 || dev.calls > 150)) errors.push(`${name}: over the phone budget`);
  await page.screenshot({ path: `proof/phase${phase}-${name}.jpg`, type: "jpeg", quality: 88 }); console.log(`phase${phase}-${name}  mean ${dev.mean.toFixed(0)} dev ${dev.dev.toFixed(0)}  ${dev.calls} calls  ${(dev.tris / 1000) | 0}k tris`); await ctx.close();
}
const guns = ({ mode, gun, fire, sec }) => { gs.start('light'); gs.s.mode = mode; const e = gs.w.squads.filter((s) => s.side === 1); const t = e.find((s) => s.kind === 'truck'); gs.aim.x = t.x; gs.aim.z = t.z; gs.w.cmds.push({ t: 'gun', i: gun }); gs.run(1); if (fire) { gs.w.cmds.push({ t: 'trigger', on: true }); gs.run(sec); } };
const cmd = ({ id, sk, sec, dist, sel, shop, at, yaw, bot }) => { gs.start(id, sk); gs.s.view = 'cmd'; gs.s.mode = 0; gs.run(sec, bot); if (at === 'fight') for (let i = 0; i < 40; i++) { const h = gs.w.squads.filter((s) => s.side === 0 && !s.dead && s.garrison < 0 && gs.w.time - s.contactT < 2 && s.target && gs.w.squads.some((e) => e.id === s.target && Math.hypot(e.x - s.x, e.z - s.z) < 55)); if (h.length > 1) break; gs.run(1, bot, false); } const f = gs.w.squads.filter((s) => !s.dead && s.side === 0 && s.garrison < 0), c = f.filter((s) => gs.w.time - s.contactT < 3), hot = (s) => gs.w.squads.filter((e) => !e.dead && gs.w.knows(0, e) && Math.hypot(e.x - s.x, e.z - s.z) < 50).length, t = (at === 'fight' && c.sort((a, b) => hot(b) - hot(a))[0]) || f[0]; if (at === 'hq') { const h = gs.w.map.hq[0]; gs.rig.x = h[0] + 12; gs.rig.z = h[1] - 16; } else if (Array.isArray(at)) { gs.rig.x = at[0]; gs.rig.z = at[1]; } else { gs.rig.x = t.x; gs.rig.z = t.z; } gs.rig.dist = dist; if (yaw) gs.rig.yaw = yaw; if (sel) f.slice(0, 4).forEach((s) => gs.s.sel.add(s.id)); gs.s.shop = !!shop; gs.frame(0.0001); gs.run(0.2); };
const ruin = ({ shells, sec, dist, time = 'day' }) => { gs.start('overwatch', { time, weather: 'clear' }); gs.s.view = 'cmd'; gs.s.mode = 0; const w = gs.w, p = w.map.points[0]; w.mission = null; w.opts.fog = false; const near = w.t.buildings.filter((b) => b.ny > 1).map((b) => ({ x: b.x + b.nx * 2, z: b.z + b.nz * 2 })).sort((a, b) => Math.hypot(a.x - p[0], a.z - p[1]) - Math.hypot(b.x - p[0], b.z - p[1])); gs.rig.x = (near[0].x + near[1].x + p[0]) / 3; gs.rig.z = (near[0].z + near[1].z + p[1]) / 3; gs.rig.dist = dist; for (let i = 0; i < shells; i++) { const q = i % 3 === 2 ? { x: p[0] + Math.cos(i) * 17, z: p[1] + Math.sin(i) * 17 } : near[i]; const s = w.shells.find((k) => !k.on); Object.assign(s, { on: true, kind: '105', side: 0, byPlayer: false, x: q.x, y: 60, z: q.z, px: q.x, py: 60, pz: q.z, vx: 5, vy: -300, vz: 5, t: 0 }); gs.run(i < shells - 1 ? 0.35 : 0.2); } gs.run(sec); };
const trench = () => { gs.start('skirmish', { seed: 5, style: 'farmland', time: 'day' }); gs.s.view = 'cmd'; const w = gs.w, h = w.map.hq[0]; w.sides[0].supply = 900; w.sides[0].auto = false; for (const [k, x, z, d] of [['trench', 30, -14, 0], ['sandbag', 34, 4, 1], ['mortarpit', 14, 30, 0]]) w.cmds.push({ t: 'build', side: 0, kind: k, x: h[0] + x, z: h[1] + z, dir: d }); const e = w.squads.filter((s) => s.side === 0 && s.kind === 'rifle'); gs.run(48); w.cmds.push({ t: 'order', side: 0, ids: [e[0].id], k: 'hold', x: h[0] + 30, z: h[1] - 14, manual: true }); gs.run(12); gs.rig.x = h[0] + 26; gs.rig.z = h[1] + 2; gs.rig.dist = 105; gs.run(0.3); };
const blackout = ({ mode }) => { gs.start('blackout'); gs.s.view = 'gun'; gs.s.mode = mode; const w = gs.w, p = w.map.points[0]; gs.aim.x = p[0]; gs.aim.z = p[1]; w.squads.forEach((s) => { if (s.kind === 'manpads') s.warnT = 3.4; if (s.kind === 'zu') s.warnT = 1; }); w.gs.a = 2.4; for (let i = 0; i < 40 && !w.missiles.some((m) => m.on && m.t > 0.9); i++) gs.run(0.2); const m = w.missiles.find((k) => k.on); if (m) { const s = w.squad(m.src); gs.aim.x = s.x; gs.aim.z = s.z; } w.cmds.push({ t: 'gun', i: 2 }); gs.run(0.5); };
const convoy = () => { gs.start('overwatch'); gs.s.view = 'gun'; gs.s.mode = 2; gs.run(38, true); const t = gs.w.squads.find((s) => s.kind === 'convoy' && !s.dead); gs.aim.x = t.x; gs.aim.z = t.z; gs.w.cmds.push({ t: 'trigger', on: false }, { t: 'gun', i: 2 }); gs.run(0.6); };
const air = ({ preset, mode = 0, el, dist, yaw, sec, low }) => { gs.editor(); if (!low) document.getElementById('ui').style.display = 'none'; document.querySelector(`[data-p="${preset}"]`).click(); for (let i = 0; i < mode; i++) document.querySelector('[data-e=mode]').click(); gs.s.view = 'cmd'; const w = gs.w, r = gs.rig; const near = w.t.buildings.filter((b) => b.ny > 1).map((b) => ({ x: b.x + b.nx * 2, z: b.z + b.nz * 2 })).sort((a, b) => Math.hypot(a.x - r.x, a.z - r.z) - Math.hypot(b.x - r.x, b.z - r.z)); for (let i = 0; i < 4; i++) { const q = i % 2 ? { x: r.x + 12 * i - 20, z: r.z + 9 } : near[i >> 1], s = w.shells.find((k) => !k.on); Object.assign(s, { on: true, kind: '105', side: 0, byPlayer: false, x: q.x, y: 60, z: q.z, px: q.x, py: 60, pz: q.z, vx: 5, vy: -300, vz: 5, t: 0 }); gs.run(1.2, false, false); if (i === 3) break; } for (const [dx, dz] of [[8, 14], [-16, -6], [26, -12]]) w.fires.push({ x: r.x + dx, z: r.z + dz, r: 2.4, t: 1, life: 60, dps: 0 }); r.el = el; r.dist = dist; r.yaw = yaw; gs.run(sec, false, false); for (let i = 0; i < 3; i++) gs.frame(.03); };
const storm = () => { gs.start('skirmish', { seed: 3, style: 'town', time: 'night', weather: 'rain' }); gs.s.view = 'cmd'; gs.run(75, false, false); const w = gs.w, r = gs.rig, hot = (s) => w.squads.filter((e) => !e.dead && Math.hypot(e.x - s.x, e.z - s.z) < 45).length, t = w.squads.filter((s) => !s.dead && s.side === 0 && s.garrison < 0).sort((a, b) => hot(b) - hot(a))[0]; for (const [dx, dz] of [[-24, 20], [26, -22]]) w.fires.push({ x: t.x + dx, z: t.z + dz, r: 2.4, t: 1, life: 90, dps: 0 }); Object.assign(r, { x: t.x - 4, z: t.z - 5, el: 0.36, dist: 76, yaw: 0.6, cinematic: true }); w.opts.fog = false; for (const id of ['ui', 'ov']) document.getElementById(id).style.display = 'none'; gs.look({ hour: 22.5, rain: 0.8, wet: 1, clouds: 0.8, fog: 1.6, wind: 5, dust: 0, motes: 0, fire: 1.6, bloom: 1.2, north: 34, saturation: 0.7, exposure: 1, windDir: 40 }); gs.run(4, false, false); const x = t.x + Math.sin(4.09) * 38, z = t.z + Math.cos(4.09) * 38; gs.view.fx.blast('105', x, gs.ground(x, z), z); gs.run(0.62, false, false); for (let i = 0; i < 3; i++) gs.frame(0.02); };
const jobs = [
  () => shot(1, 'thermal-white-105', DESK, 2, guns, { mode: 2, gun: 2, fire: true, sec: 1.9 }),
  () => shot(1, 'thermal-black-40', DESK, 2, guns, { mode: 3, gun: 1, fire: true, sec: 1.4 }),
  () => shot(1, 'night-25', DESK, 2, guns, { mode: 1, gun: 0, fire: true, sec: 1.2 }),
  () => shot(1, 'color-105', DESK, 2, guns, { mode: 0, gun: 2, fire: true, sec: 1.85 }),
  () => shot(1, 'iphone-thermal', IPHONE, 1, guns, { mode: 2, gun: 1, fire: true, sec: 1.5 }),
  () => shot(2, 'base-orders', DESK, 2, cmd, { id: 'skirmish', sk: { seed: 5, style: 'farmland', time: 'day' }, sec: 9, dist: 190, sel: true, shop: true, at: 'hq' }),
  () => shot(2, 'firefight', DESK, 2, cmd, { id: 'skirmish', sk: { seed: 3, style: 'town', time: 'day' }, sec: 75, dist: 125, at: 'fight' }),
  () => shot(2, 'infantry-close', DESK, 2, cmd, { id: 'skirmish', sk: { seed: 5, style: 'farmland', time: 'day' }, sec: 14, dist: 42, at: 'near' }),
  () => shot(2, 'iphone-command', IPHONE, 1, cmd, { id: 'hill', sec: 60, dist: 170, sel: true, at: 'fight' }),
  () => shot(2, 'iphone-portrait', PORT, 1, cmd, { id: 'skirmish', sk: { seed: 5, style: 'farmland', time: 'day' }, sec: 20, dist: 200, sel: true, at: 'hq' }),
  () => shot(3, 'town-before', DESK, 2, ruin, { shells: 0, sec: 0.2, dist: 150 }),
  () => shot(3, 'fireball', DESK, 2, ruin, { shells: 2, sec: 0.45, dist: 150 }),
  () => shot(3, 'ruins-craters', DESK, 2, ruin, { shells: 9, sec: 9, dist: 150 }),
  () => shot(3, 'trenches', DESK, 2, trench, {}),
  () => shot(3, 'iphone-ruins', IPHONE, 1, ruin, { shells: 6, sec: 2.2, dist: 130 }),
  () => shot(4, 'blackout-aa', DESK, 2, blackout, { mode: 2 }),
  () => shot(4, 'blackout-command', DESK, 2, cmd, { id: 'blackout', sec: 52, dist: 200, at: 'fight', bot: true }),
  () => shot(4, 'convoy-thermal', DESK, 2, convoy, {}),
  () => shot(4, 'ridge-map', DESK, 2, cmd, { id: 'skirmish', sk: { seed: 900, style: 'ridge', time: 'dawn' }, sec: 40, dist: 400, at: [250, 262] }),
  () => shot(4, 'debrief', DESK, 2, () => { gs.start('light'); gs.run(200, true); for (let i = 0; i < 5; i++) gs.frame(1); }),
  () => shot(5, 'title', DESK, 2, () => { for (let i = 0; i < 260; i++) gs.view.update(gs.rig, 1, 0.033); gs.run(4, true, false); gs.frame(0.03); }),
  () => shot(5, 'night-firelight', DESK, 2, ruin, { shells: 3, sec: 0.7, dist: 140, time: 'night' }),
  () => shot(5, 'dawn-fog', DESK, 2, cmd, { id: 'skirmish', sk: { seed: 12, style: 'farmland', time: 'dawn', weather: 'haze' }, sec: 30, dist: 300, at: [200, 300] }),
  () => shot(5, 'low-tier', DESK, 0, ruin, { shells: 3, sec: 0.7, dist: 140 }),
  () => shot(5, 'iphone-title', IPHONE, 1, () => { gs.run(3, true, false); gs.frame(0.03); }),
  () => shot(5, 'iphone-night-color', IPHONE, 1, ruin, { shells: 3, sec: 0.7, dist: 130, time: 'night' }),
  () => shot(4, 'iphone-missile', IPHONE, 1, blackout, { mode: 0 }),
  () => shot(6, 'storm', { viewport: { width: 1600, height: 900 } }, 2, storm),
  () => shot(6, 'night-rain', DESK, 2, air, { preset: 'Night rain', el: 0.5, dist: 110, yaw: 0.8, sec: 3 }),
  () => shot(6, 'burning-city', DESK, 2, air, { preset: 'Burning city', el: 0.3, dist: 120, yaw: 0.8, sec: 4 }),
  () => shot(6, 'fusion', DESK, 2, air, { preset: 'Moonlit raid', mode: 4, el: 0.7, dist: 120, yaw: 0.8, sec: 3 }),
  () => shot(6, 'editor', DESK, 1, air, { preset: 'Golden dusk', el: 0.12, dist: 150, yaw: 0.8, sec: 4, low: true }),
  () => shot(6, 'iphone-dust-storm', IPHONE, 1, air, { preset: 'Dust storm', el: 0.6, dist: 150, yaw: 0.8, sec: 3 }),
  () => shot(6, 'iphone-low-downpour', PORT, 0, air, { preset: 'Downpour', el: 0.7, dist: 170, yaw: 0.8, sec: 3, low: true }),
];
const run = async (l) => { const q = [...l]; await Promise.all([0, 1, 2].map(async () => { while (q.length) await q.shift()(); })); };
await run(jobs); await browser.close(); await server.close();
if (errors.length) { console.error('FAILED\n' + [...new Set(errors)].join('\n')); process.exit(1); } console.log('proof ok'); process.exit(0);
