// Optional real-browser test: set PUPPETEER_MODULE and CHROME_PATH if needed.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url), module = process.env.PUPPETEER_MODULE || 'puppeteer-core';
let puppeteer; try { puppeteer = require(module); } catch (_) { puppeteer = null; }
if (!puppeteer) { console.error('Install puppeteer-core and set PUPPETEER_MODULE / CHROME_PATH, or run with Chromium on PATH.'); process.exit(2); }
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium', headless: true, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--disable-dev-shm-usage'] });
const page = await browser.newPage(); await page.setViewport({ width: 800, height: 900 }); const requests = [], errors = [];
page.on('request', (r) => requests.push(r.url())); page.on('pageerror', (e) => errors.push(e.message));
await page.evaluateOnNewDocument(() => {
  window.__audio = { panners: [], convolvers: [], buffers: 0 }; window.__downloads = [];
  const cp = AudioContext.prototype.createPanner; AudioContext.prototype.createPanner = function () { const n = cp.call(this); window.__audio.panners.push(n); return n; };
  const cc = AudioContext.prototype.createConvolver; AudioContext.prototype.createConvolver = function () { const n = cc.call(this); window.__audio.convolvers.push(n); return n; };
  const cb = AudioContext.prototype.createBufferSource; AudioContext.prototype.createBufferSource = function () { window.__audio.buffers++; return cb.call(this); };
  const url = URL.createObjectURL; URL.createObjectURL = function (b) { window.__downloads.push(b); return url.call(this, b); };
  HTMLAnchorElement.prototype.click = function () { window.__lastDownload = this.download; };
});
const url = process.env.FO_URL || 'http://127.0.0.1:4173/';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const pointer = (id, type, pointerId) => page.evaluate((id, type, pointerId) => document.querySelector(id).dispatchEvent(new PointerEvent(type, { pointerId, bubbles: true })), id, type, pointerId);
try {
  await page.goto(url, { waitUntil: 'networkidle2' }); await page.waitForFunction(() => !document.querySelector('#startBtn').disabled);
  assert.match(await page.$eval('#engineBtn', (e) => e.textContent), /Hellcat/);
  await page.click('#startBtn'); await page.waitForFunction(() => document.querySelector('#startBtn').hidden, { timeout: 10000 });
  await page.waitForFunction(() => document.querySelector('#audioStatus').textContent === 'SYNTH ONLY', { timeout: 15000 });
  assert.equal(await page.$eval('#audioStatus', (e) => e.dataset.mode), 'worklet'); assert.equal(await page.$eval('#audioStatus', (e) => e.dataset.playerPack), ''); assert.equal(await page.$eval('#audioStatus', (e) => e.dataset.playerFit), 'synth'); assert.equal(await page.$eval('#audioStatus', (e) => e.dataset.playerSynth), '1');
  assert.equal(requests.filter((u) => /\/firing-order-core(?:-simd)?\.wasm$/.test(u)).length, 1, 'WASM must download once');
  assert.equal(requests.filter((u) => u.includes('/samples/')).length, 0, 'no recorded or procedural samples may load'); assert.equal(await page.evaluate(() => window.__audio.buffers), 0);
  assert.deepEqual(await page.evaluate(() => ({ p: window.__audio.panners.map((n) => n.panningModel), c: window.__audio.convolvers.length })), { p: ['HRTF'], c: 1 });
  await page.click('#audioBtn'); await page.click('[data-mic="cabin"]'); await page.click('[data-space="tunnel"]'); await page.click('#wetUp');
  assert.equal(await page.$eval('#wetValue', (e) => e.textContent), '75%'); assert.equal(await page.$eval('[data-mic="cabin"]', (e) => e.getAttribute('aria-pressed')), 'true');
  assert.match(await page.$eval('[data-layer="rival"]', (e) => e.textContent), /150%/); for (const level of [200, 100, 50, 0, 150]) { await page.click('[data-layer="rival"]'); assert.match(await page.$eval('[data-layer="rival"]', (e) => e.textContent), new RegExp(`${level}%`)); assert.equal(await page.$eval('[data-layer="rival"]', (e) => e.getAttribute('aria-pressed')), String(level > 0)); }
  await page.click('[data-layer="intake"]'); assert.match(await page.$eval('[data-layer="intake"]', (e) => e.textContent), /50%/); await page.click('#audioBtn');
  const cdp = await page.target().createCDPSession(); await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  const points = await page.evaluate(() => ['#pGas', '#pBrake'].map((s, i) => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, id: i + 1 }; }));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points }); await wait(150);
  assert.deepEqual(await page.evaluate(() => [document.querySelector('#pGas').classList.contains('down'), document.querySelector('#pBrake').classList.contains('down')]), [true, true]);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await pointer('#pGas', 'pointerdown', 1); await page.waitForFunction(() => Number(document.querySelector('#rpm').textContent) > 2500 && Number(document.querySelector('#dash').dataset.throttle) > 0.8, { timeout: 10000 });
  await page.click('#nextEng'); await page.waitForFunction(() => document.querySelector('#engineBtn').textContent.includes('AMG'), { timeout: 15000 });
  await page.waitForFunction(() => Number(document.querySelector('#rpm').textContent) > 2000 && Number(document.querySelector('#dash').dataset.throttle) > 0.8, { timeout: 10000 }); assert.equal(await page.$eval('#audioStatus', (e) => e.dataset.playerFit), 'synth'); assert.equal(await page.$eval('#audioStatus', (e) => e.dataset.playerSynth), '1');
  assert.equal(requests.filter((u) => u.includes('/samples/')).length, 0, 'engine switches must stay synth-only');
  await pointer('#pGas', 'pointerup', 1); await wait(700); assert.ok(Number(await page.$eval('#audioStatus', (e) => e.dataset.lift || 0)) > 0);
  await page.click('#prevEng'); await page.waitForFunction(() => document.querySelector('#engineBtn').textContent.includes('Hellcat')); assert.equal(requests.filter((u) => u.includes('/samples/')).length, 0); assert.equal(await page.evaluate(() => window.__audio.buffers), 0);
  await page.click('#valveBtn'); assert.match(await page.$eval('#valveBtn', (e) => e.textContent), /SHUT/); await page.click('#valveBtn'); assert.match(await page.$eval('#valveBtn', (e) => e.textContent), /AUTO/); await page.click('#valveBtn');
  await page.click('#crackleBtn'); assert.equal(await page.$eval('#crackleBtn', (e) => e.classList.contains('on')), false); await page.click('#crackleBtn');
  await page.click('#autoBtn'); assert.equal(await page.$eval('#autoBtn', (e) => e.classList.contains('on')), false); await page.click('#autoBtn');
  await page.click('#shiftUp'); await page.waitForFunction(() => document.querySelector('#gear').textContent === '1'); await page.click('#shiftDown'); await page.waitForFunction(() => document.querySelector('#gear').textContent === 'N');
  await page.click('#autoBtn'); await page.click('#shiftUp'); await pointer('#pGas', 'pointerdown', 9); await page.waitForFunction(() => document.querySelector('#dash').dataset.shift === 'true', { timeout: 15000 });
  const lamp = await page.$eval('#shiftLamp', (e) => { const s = getComputedStyle(e), a = e.getAnimations()[0]; a.pause(); a.currentTime = 0; const on = getComputedStyle(e).opacity; a.currentTime = 300; const off = getComputedStyle(e).opacity; a.play(); return { color: s.color, name: s.animationName, on, off }; }); assert.equal(lamp.color, 'rgb(255, 64, 64)'); assert.equal(lamp.name, 'shift-flash'); assert.equal(lamp.on, '1'); assert.equal(lamp.off, '0.2');
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]); assert.equal(await page.$eval('#shiftLamp', (e) => getComputedStyle(e).animationName), 'none'); await page.emulateMediaFeatures([]); await pointer('#pGas', 'pointerup', 9); await page.click('#shiftDown'); await page.click('#autoBtn');
  await page.evaluate(() => { Math.random = () => 0.01; }); await page.click('#raceBtn'); await page.click('#raceGo'); await pointer('#pBrake', 'pointerdown', 2); await pointer('#pGas', 'pointerdown', 3); await wait(3400); await pointer('#pBrake', 'pointerup', 2); await wait(1000);
  assert.ok(Number(await page.$eval('#racePanel', (e) => e.dataset.aiRpm || 0)) > 0); assert.match(await page.$eval('#raceInfo', (e) => e.textContent), /ahead|GO|RIVAL/); const peak = Number(await page.$eval('#audioStatus', (e) => e.dataset.peak || 0)); assert.ok(peak > 0 && peak < 0.99); assert.equal(await page.$eval('#audioStatus', (e) => e.dataset.rivalPack), ''); assert.equal(await page.$eval('#audioStatus', (e) => e.dataset.rivalFit), 'synth'); assert.equal(await page.$eval('#audioStatus', (e) => e.dataset.rivalSynth), '1'); assert.equal(requests.filter((u) => u.includes('/samples/')).length, 0); assert.equal(await page.evaluate(() => window.__audio.buffers), 0);
  assert.doesNotMatch(await page.$eval('#raceRivalInfo', (e) => e.textContent), /warming|learning/, 'he practises during the race');
  await page.waitForFunction(() => /YOU WIN|RIVAL WINS/.test(document.querySelector('#raceInfo').textContent), { timeout: 45000 }); await page.waitForFunction(() => Object.values(JSON.parse(localStorage.getItem('firing-order-rival-v1') || '{}')).some((h) => h.runs > 0), { timeout: 5000 }); await pointer('#pGas', 'pointerup', 3); await page.click('#raceExit');
  await page.click('#recordBtn'); await wait(900); await page.click('#recordBtn'); await page.waitForFunction(() => window.__downloads.length === 1, { timeout: 5000 });
  const rec = await page.evaluate(async () => { const b = window.__downloads[0], v = new DataView(await b.arrayBuffer()); return { size: b.size, rate: v.getUint32(24, true), data: v.getUint32(40, true) }; }); assert.ok(rec.size > 44); assert.equal(rec.data, rec.size - 44);
  await page.click('#drivebyBtn'); await page.waitForFunction(() => window.__downloads.length === 2, { timeout: 60000 });
  const drive = await page.evaluate(async () => { const b = window.__downloads[1], v = new DataView(await b.arrayBuffer()); return { size: b.size, rate: v.getUint32(24, true), data: v.getUint32(40, true) }; }); assert.equal(drive.rate, 48000); assert.equal(drive.data / 4 / drive.rate, 10);
  assert.deepEqual(errors, []);
  const context = await browser.createBrowserContext(), fallback = await context.newPage(); const blocked = []; await fallback.setRequestInterception(true); fallback.on('request', (r) => { if (r.url().includes('/samples/')) { blocked.push(r.url()); r.abort(); } else r.continue(); });
  await fallback.goto(url, { waitUntil: 'networkidle2' }); await fallback.waitForFunction(() => !document.querySelector('#startBtn').disabled); await fallback.click('#startBtn'); await fallback.waitForFunction(() => document.querySelector('#startBtn').hidden && document.querySelector('#audioStatus').dataset.mode === 'worklet', { timeout: 10000 });
  assert.equal(await fallback.$eval('#audioStatus', (e) => e.textContent), 'SYNTH ONLY'); assert.equal(await fallback.$eval('#audioStatus', (e) => e.dataset.mode), 'worklet'); assert.equal(await fallback.$eval('#audioStatus', (e) => e.dataset.playerSynth), '1'); assert.deepEqual(blocked, []); await context.close();
  console.log('BROWSER TEST OK: worklet, HRTF, one convolver, synth-only engine switching, lift, race, WAV/drive-by and no sample requests');
} finally { await browser.close(); }
