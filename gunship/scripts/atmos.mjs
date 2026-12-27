// Drives the atmosphere editor in Chromium. Usage: node scripts/atmos.mjs [ui|day]
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { preview } from 'vite';
const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch { pw = require('/opt/node22/lib/node_modules/playwright'); }
const only = process.argv[2], server = await preview({ preview: { port: only === 'day' ? 4171 : 4170 }, logLevel: 'error' }), base = server.resolvedUrls.local[0], bad = [];
const browser = await pw.chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const ok = (v, n) => { if (!v) bad.push(n); }, open = async (o, q) => { const p = await (await browser.newContext(o)).newPage(); p.on('console', (m) => { if (m.type() === 'error') bad.push(m.text()); }); p.on('pageerror', (e) => bad.push(e.message)); await p.goto(`${base}?manual&atmo&q=${q}`); await p.waitForFunction(() => window.gs?.ed); return p; };
const atm = (p) => p.evaluate(() => ({ ...gs.atm })), text = (p, t) => p.getByRole('button', { name: t, exact: true });
if (only !== 'day') {
  const p = await open({ viewport: { width: 900, height: 600 }, acceptDownloads: true }, 0);
  await text(p, 'Downpour').click(); ok((await atm(p)).rain === 1, 'preset applies');
  const hour = p.locator('input[data-k=hour]'); await hour.fill('6'); ok((await atm(p)).hour === 6, 'hour slider'); await p.locator('summary', { hasText: 'Fog and dust' }).click(); await p.locator('input[data-k=fog]').fill('5'); ok((await atm(p)).fog === 5, 'fog slider');
  const saved = await atm(p), [dl] = await Promise.all([p.waitForEvent('download'), text(p, 'Save file').click()]), file = `${tmpdir()}/atmosphere-check.json`; await dl.saveAs(file); ok(JSON.stringify(JSON.parse(readFileSync(file, 'utf8'))) === JSON.stringify(saved), 'saved file matches');
  await text(p, 'Hard noon').click(); await p.locator('input[type=file]').setInputFiles(file); await p.waitForFunction(() => gs.atm.rain === 1); ok(JSON.stringify(await atm(p)) === JSON.stringify(saved), 'opened file matches');
  writeFileSync(file, '{"nope":1}'); await p.locator('input[type=file]').setInputFiles(file); await p.getByText('not an atmosphere preset').waitFor(); ok(JSON.stringify(await atm(p)) === JSON.stringify(saved), 'bad file changes nothing');
  const cam = () => p.evaluate(() => ({ ...gs.rig })), a = await cam(); await p.mouse.move(200, 300); await p.mouse.down(); await p.mouse.move(280, 260, { steps: 4 }); await p.mouse.up(); const b = await cam(); ok(a.yaw !== b.yaw && a.el !== b.el, 'drag looks around'); await p.mouse.wheel(0, 300); await p.waitForFunction((d) => gs.rig.dist > d, b.dist); await p.mouse.down({ button: 'right' }); await p.mouse.move(240, 300, { steps: 4 }); await p.mouse.up({ button: 'right' }); ok((await cam()).x !== b.x, 'right-drag moves');
  await text(p, 'Explosion').click(); ok(await p.evaluate(() => gs.view.fx.count > 0), 'explosion'); await text(p, 'View: color').click(); await text(p, 'View: night').waitFor();
  await text(p, 'Pause').click(); const t = await p.evaluate(() => { const t = gs.w.time; gs.frame(0.1); return gs.w.time - t; }); ok(t === 0, 'pause holds the battle'); await text(p, 'Resume').click();
  await text(p, 'Use in battles').click(); await text(p, 'Close').click(); ok(await p.evaluate(() => { gs.start('light'); return gs.atm.rain === 1 && !gs.ed; }), 'battles use the saved look'); await p.evaluate(() => { localStorage.removeItem('gs.atmos'); gs.start('blackout'); }); ok((await atm(p)).hour > 23, 'missions keep their own look otherwise');
  const f = await open({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, 0); await text(f, 'Dust storm').tap(); ok((await atm(f)).dust > 2, 'tap preset'); ok(await f.evaluate(() => { const r = document.querySelector('.atmo').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth; }), 'panel fits a phone'); await text(f, 'Hide').tap(); await text(f, 'Show').waitFor();
  console.log(bad.length ? '' : 'editor ok');
}
if (only !== 'ui') {
  const p = await open({ viewport: { width: 320, height: 240 } }, 1);
  const v = await p.evaluate(() => { gs.rig.el = 0.25; const c = document.createElement('canvas'), x = c.getContext('2d', { willReadFrequently: true }), g = document.getElementById('gl'), out = []; c.width = c.height = 32; gs.run(3, true, false); gs.look({ clock: 0 }); for (let h = 0; h < 24; h += 0.5) { gs.look({ hour: h }); for (let i = 0; i < 4; i++) gs.frame(0.1); x.drawImage(g, 0, 0, 32, 32); const d = x.getImageData(0, 0, 32, 32).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += (d[i] + d[i + 1] + d[i + 2]) / 3; out.push(Math.round(s / 1024)); } return out; });
  console.log(`brightness by half hour: ${v.join(' ')}`); ok(Math.min(...v) > 6, 'never black'); ok(Math.max(...v) < 225, 'never white'); v.forEach((x, i) => ok(i === 0 || Math.abs(x - v[i - 1]) < 45, `jump at ${i / 2}:00`)); console.log(bad.length ? '' : 'day ok');
}
if (bad.length) console.log('FAILED\n' + bad.join('\n')); await browser.close(); await server.close(); process.exit(bad.length ? 1 : 0);
