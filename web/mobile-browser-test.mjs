// Optional real-browser mobile regression: iPhone 15 portrait, Safari chrome and landscape.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url), module = process.env.PUPPETEER_MODULE || 'puppeteer-core';
let puppeteer; try { puppeteer = require(module); } catch (_) { puppeteer = null; }
if (!puppeteer) { console.error('Install puppeteer-core and set PUPPETEER_MODULE / CHROME_PATH.'); process.exit(2); }
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium', headless: true, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--disable-dev-shm-usage'] });
const url = process.env.FO_URL || 'http://127.0.0.1:4173/', wait = (ms) => new Promise((r) => setTimeout(r, ms));
const iphone = puppeteer.KnownDevices?.['iPhone 15'] || { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Version/17.5 Mobile/15E148 Safari/604.1', viewport: { width: 393, height: 659, deviceScaleFactor: 3, isMobile: true, hasTouch: true } };
const errors = [];
const rect = (page, selector) => page.$eval(selector, (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; });
const visible = (r, width, height) => r.x >= -1 && r.y >= -1 && r.right <= width + 1 && r.bottom <= height + 1;
const intersects = (a, b) => a.x < b.right - 1 && a.right > b.x + 1 && a.y < b.bottom - 1 && a.bottom > b.y + 1;
async function layout(page, width, height) {
  const data = await page.evaluate(() => {
    const box = (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
    const targets = [...document.querySelectorAll('#toggles button, #gearbtns button, #pedals button, #prevEng, #nextEng, #engineBtn')].filter((e) => !e.hidden).map((e) => ({ id: e.id, ...box(e) }));
    return { doc: [document.documentElement.scrollWidth, document.documentElement.scrollHeight], body: [document.body.scrollWidth, document.body.scrollHeight], workspace: box(document.querySelector('#workspace')), drive: box(document.querySelector('#drive')), targets };
  });
  assert.deepEqual(data.doc, [width, height], `root overflow at ${width}×${height}`);
  assert.deepEqual(data.body, [width, height], `body overflow at ${width}×${height}`);
  assert.ok(!intersects(data.workspace, data.drive), 'workspace and driving controls overlap');
  assert.ok(visible(data.drive, width, height), 'driving controls outside viewport');
  for (const t of data.targets) { assert.ok(t.width >= 44 && t.height >= 44, `${t.id}: ${t.width}×${t.height} target`); assert.ok(visible(t, width, height) || t.id in { autoBtn: 1, tracBtn: 1, crackleBtn: 1, valveBtn: 1, raceBtn: 1, twoStepBtn: 1, streetBtn: 1, tuneBtn: 1, ignBtn: 1, muteBtn: 1, audioBtn: 1, recordBtn: 1, drivebyBtn: 1 }, `${t.id} outside viewport`); }
}
async function load(page) { await page.goto(url, { waitUntil: 'networkidle2' }); await page.waitForFunction(() => !document.querySelector('#startBtn').disabled); }
async function start(page) { await page.click('#startBtn'); await page.waitForFunction(() => document.querySelector('#startBtn').hidden); }
async function closePanel(page, name) { await page.click(`[data-close-panel="${name}"]`); assert.equal(await page.$eval(`#${name}Panel`, (e) => e.hidden), true); assert.equal(await page.$eval('#workspace', (e) => e.scrollTop), 0); }

try {
  const page = await browser.newPage(); page.on('pageerror', (e) => errors.push(e.message));
  await page.emulate(iphone); await load(page);
  await layout(page, 393, 659); assert.ok(visible(await rect(page, '#startBtn'), 393, 659)); assert.ok((await rect(page, '#engineBtn')).width >= 250); assert.match(await page.$eval('#engineBtn', (e) => e.textContent), /Hellcat/); assert.equal(await page.$eval('#ignBtn', (e) => e.getAttribute('aria-pressed')), 'true');
  await page.click('#raceBtn'); assert.ok(visible(await rect(page, '#raceGo'), 393, 659), 'race start hidden before audio'); assert.ok((await rect(page, '#raceGo')).bottom <= (await rect(page, '#workspace')).bottom, 'race start clipped by the pedal dock'); assert.ok((await rect(page, '#raceRival')).bottom <= (await rect(page, '#workspace')).bottom, 'rival picker clipped by the pedal dock'); await closePanel(page, 'race');
  await start(page); await page.waitForFunction(() => document.querySelector('#audioStatus').dataset.mode === 'worklet'); await page.waitForFunction(() => [64, 128].includes(Number(document.querySelector('#audioStatus').dataset.block))); assert.equal(await page.$eval('#audioStatus', (e) => e.textContent), 'SYNTH ONLY'); assert.equal(await page.$eval('#audioStatus', (e) => e.dataset.playerSynth), '1');
  const pedals = await rect(page, '#pedals');
  { const bar = await rect(page, '#rpmwrap'), mark = await rect(page, '#redline'); assert.ok((mark.x - bar.x) / bar.width > 0.85, 'redline marker is not at the redline'); }
  await page.click('#streetBtn'); assert.equal(await page.$eval('#streetBtn', (e) => e.getAttribute('aria-expanded')), 'true'); assert.ok(Math.abs((await rect(page, '#streetPanel')).y - (await rect(page, '#workspace')).y) < 2); assert.deepEqual(await rect(page, '#pedals'), pedals); await layout(page, 393, 659);
  const grouped = await page.evaluate(() => [...document.querySelectorAll('.stepper')].map((e) => { const r = [...e.children].map((x) => x.getBoundingClientRect()); return { top: Math.abs(r[0].top - r[2].top), width: e.getBoundingClientRect().width, buttons: r.filter((_, i) => i !== 1).map((x) => x.width) }; }));
  for (const g of grouped) { assert.ok(g.top < 2 && g.width >= 148); assert.ok(g.buttons.every((w) => w >= 44)); }
  assert.equal(await page.$eval('#streetPanel', (e) => e.scrollWidth > e.clientWidth), false); assert.equal(await page.$eval('#streetPanel', (e) => e.dataset.scrollable), 'true');
  await page.click('#nosArmBtn'); assert.equal(await page.$eval('#nosArmBtn', (e) => e.getAttribute('aria-pressed')), 'true'); await page.click('#nosRefillBtn'); assert.ok(visible(await rect(page, '[data-close-panel="street"]'), 393, 659)); await closePanel(page, 'street');
  await page.click('#audioBtn'); assert.ok(Math.abs((await rect(page, '#audioPanel')).y - (await rect(page, '#workspace')).y) < 2); await page.click('#wetUp'); assert.equal(await page.$eval('#wetValue', (e) => e.textContent), '75%'); assert.match(await page.$eval('[data-layer="rival"]', (e) => e.textContent), /150%/); await page.click('[data-layer="rival"]'); assert.match(await page.$eval('[data-layer="rival"]', (e) => e.textContent), /200%/); await closePanel(page, 'audio');
  await page.click('#raceBtn'); assert.ok(Math.abs((await rect(page, '#racePanel')).y - (await rect(page, '#workspace')).y) < 2); assert.ok(visible(await rect(page, '#raceGo'), 393, 659), 'race start hidden below the panel'); await page.click('#raceGo'); await page.waitForFunction(() => document.querySelector('#racePanel').dataset.phase === 'staging');
  const cdp = await page.target().createCDPSession(); await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  const points = await page.evaluate(() => ['#pGas', '#pBrake', '#pClutch'].map((s, i) => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, id: i + 1 }; }));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points }); await wait(150);
  assert.deepEqual(await page.evaluate(() => ['#pGas', '#pBrake', '#pClutch'].map((s) => document.querySelector(s).classList.contains('down'))), [true, true, true]);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await wait(100);
  assert.deepEqual(await page.evaluate(() => ['#pGas', '#pBrake', '#pClutch'].map((s) => document.querySelector(s).classList.contains('down'))), [false, false, false]);
  // the page goes to the background mid-race: the race stops, the sound pauses, and both come back
  const hide = (v) => page.evaluate((v) => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => v }); document.dispatchEvent(new Event('visibilitychange')); }, v);
  await hide(true); await page.waitForFunction(() => document.querySelector('#racePanel').dataset.phase === 'false'); assert.match(await page.$eval('#raceInfo', (e) => e.textContent), /background/); await wait(200); const frozen = await page.$eval('#audioStatus', (e) => e.dataset.processed); await wait(500); assert.equal(await page.$eval('#audioStatus', (e) => e.dataset.processed), frozen, 'sound keeps running in the background');
  await hide(false); await page.waitForFunction((n) => document.querySelector('#audioStatus').dataset.processed !== n, { timeout: 5000 }, frozen); assert.equal(await page.$eval('#raceAgain', (e) => e.hidden), false);
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).userSelect), 'none'); assert.ok(await page.evaluate(() => [...document.querySelectorAll('input:not([type=range]), select')].every((e) => parseFloat(getComputedStyle(e).fontSize) >= 16)), 'a small field makes Safari zoom');
  await page.click('#raceExit'); assert.equal(await page.$eval('#racePanel', (e) => e.hidden), true);
  await page.click('#engineBtn'); assert.equal(await page.$eval('#picker', (e) => e.getAttribute('aria-modal')), 'true'); assert.ok(visible(await rect(page, '#pickerHead'), 393, 659)); assert.ok(visible(await rect(page, '#pickerFoot'), 393, 659)); await page.click('#buildToggle'); assert.equal(await page.$eval('#pickerFilters', (e) => e.hidden), false); assert.ok(visible(await rect(page, '#pickerSearch'), 393, 659)); assert.ok((await rect(page, '[data-category="0"]')).height >= 44); await page.click('#pickerGrid .carbtn'); assert.match(await page.$eval('#engineBtn', (e) => e.textContent), /Supra/); assert.equal(await page.$eval('#engineBtn', (e) => e.getAttribute('aria-expanded')), 'false');
  await page.setViewport({ width: 393, height: 852, deviceScaleFactor: 3, isMobile: true, hasTouch: true }); await wait(100); await layout(page, 393, 852);
  await page.setViewport({ width: 734, height: 343, deviceScaleFactor: 3, isMobile: true, hasTouch: true, isLandscape: true }); await wait(100); await layout(page, 734, 343); assert.ok((await rect(page, '#pedals')).height >= 150); assert.ok((await rect(page, '#drive')).x > (await rect(page, '#workspace')).right);
  await page.setViewport({ width: 852, height: 393, deviceScaleFactor: 3, isMobile: true, hasTouch: true, isLandscape: true }); await wait(100); await layout(page, 852, 393);
  await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 3, isMobile: true, hasTouch: true }); await wait(100); await layout(page, 320, 568); await page.click('#raceBtn'); assert.ok((await rect(page, '#raceGo')).bottom <= (await rect(page, '#workspace')).bottom, 'small-screen race start clipped'); assert.ok((await rect(page, '#raceRival')).bottom <= (await rect(page, '#workspace')).bottom, 'small-screen rival picker clipped'); await closePanel(page, 'race');
  await page.close();

  const fallback = await browser.newPage(); fallback.on('pageerror', (e) => errors.push(e.message)); await fallback.emulate(iphone);
  await fallback.evaluateOnNewDocument(() => {
    window.__downloads = []; const url = URL.createObjectURL; URL.createObjectURL = function (b) { window.__downloads.push(b); return url.call(this, b); }; HTMLAnchorElement.prototype.click = function () { window.__lastDownload = this.download; };
    window.AudioWorkletNode = class { constructor() { throw new Error('worklet unavailable'); } };
    const sp = AudioContext.prototype.createScriptProcessor; AudioContext.prototype.createScriptProcessor = function (n, i, o) { return sp.call(this, n, i, Math.min(o, 2)); };
  });
  await load(fallback); await fallback.click('#raceBtn'); await fallback.click('#raceGo'); await fallback.waitForFunction(() => document.querySelector('#racePanel').dataset.phase === 'staging', { timeout: 10000 }); assert.equal(await fallback.$eval('#startBtn', (e) => e.hidden), true, 'START RACE starts the sound'); await fallback.click('#raceExit'); await fallback.waitForFunction(() => document.querySelector('#audioStatus').dataset.mode === 'fallback'); await fallback.waitForFunction(() => Number(document.querySelector('#audioStatus').dataset.peak) > 0 && document.querySelector('#audioStatus').dataset.simd === '1', { timeout: 10000 }); assert.equal(await fallback.$eval('#audioStatus', (e) => e.dataset.simd), '1'); assert.equal(await fallback.$eval('#audioStatus', (e) => e.dataset.playerSynth), '1');
  await fallback.click('#raceBtn'); await fallback.click('#raceGo'); await fallback.waitForFunction(() => Number(document.querySelector('#racePanel').dataset.aiRpm) > 0, { timeout: 10000 }); assert.equal(await fallback.$eval('#audioStatus', (e) => e.dataset.rivalSynth), '1'); assert.equal(await fallback.$eval('#audioStatus', (e) => e.dataset.rivalPack), ''); await fallback.click('#raceExit');
  await fallback.click('#recordBtn'); await fallback.waitForFunction(() => document.querySelector('#mobileStatus').textContent === 'Recording…'); assert.ok(visible(await rect(fallback, '#mobileStatus'), 393, 659)); await wait(650); await fallback.click('#recordBtn'); await fallback.waitForFunction(() => window.__downloads.length === 1, { timeout: 10000 }); assert.match(await fallback.$eval('#mobileStatus', (e) => e.textContent), /Saved/); assert.match(await fallback.evaluate(() => window.__lastDownload), /hellcat/);
  assert.deepEqual(errors, []); console.log('MOBILE BROWSER OK: iPhone 15/Safari viewports, fixed pedals, scroll panels, picker, real multitouch and two-channel audio fallback');
} finally { await browser.close(); }
