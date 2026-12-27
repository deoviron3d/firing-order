// Optional real-browser test: favourites, random car, share link, remembered settings, rev show and race bests.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const puppeteer = createRequire(import.meta.url)(process.env.PUPPETEER_MODULE || 'puppeteer-core');
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium', headless: true, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--disable-dev-shm-usage'] });
const url = process.env.FO_URL || 'http://127.0.0.1:4173/', wait = (ms) => new Promise((r) => setTimeout(r, ms)), errors = [];
try {
  const page = await browser.newPage(); await page.setViewport({ width: 393, height: 659, isMobile: true, hasTouch: true }); page.on('pageerror', (e) => errors.push(e.message));
  const text = (s) => page.$eval(s, (e) => e.textContent), ready = () => page.waitForFunction(() => !document.querySelector('#startBtn').disabled), press = (s) => page.$eval(s, (e) => e.click());
  await page.evaluateOnNewDocument(() => { navigator.share = async (d) => { window.__shared = d.url; }; });
  await page.goto(url, { waitUntil: 'networkidle2' }); await ready(); assert.match(await text('#engineBtn'), /Hellcat/);
  await press('#faveBtn'); assert.equal(await text('#faveBtn'), '★ FAVE'); await press('#nextEng'); assert.equal(await text('#faveBtn'), '☆ FAVE');
  const car = await text('#engineBtn'); await press('#shareBtn'); const link = await page.evaluate(() => window.__shared); assert.match(link, /#car=/);
  await page.click('#engineBtn'); await page.click('#pickerFaves'); assert.equal((await page.$$('.carbtn')).length, 1); assert.match(await text('.carbtn'), /★ .*Hellcat/); assert.equal(await page.$eval('#picker', (e) => e.scrollWidth > e.clientWidth), false);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-picker.png` });
  await page.click('.carbtn'); assert.match(await text('#engineBtn'), /Hellcat/);
  await page.click('#engineBtn'); await page.click('#pickerRandom'); assert.equal(await page.$eval('#picker', (e) => e.hidden), true); assert.doesNotMatch(await text('#engineBtn'), /Hellcat/);
  await press('[data-mic="cabin"]'); await press('[data-space="tunnel"]'); await press('#wetUp'); await press('#tracBtn'); await press('#crackleBtn'); await press('[data-layer="intake"]'); await press('#valveBtn'); await page.$eval('#vol', (e) => { e.value = 35; e.dispatchEvent(new Event('input', { bubbles: true })); });
  const state = () => page.evaluate(() => [document.querySelector('#engineBtn').textContent, ...['[data-mic="cabin"]', '[data-space="tunnel"]', '#tracBtn', '#crackleBtn'].map((s) => document.querySelector(s).classList.contains('on')), document.querySelector('#wetValue').textContent, document.querySelector('[data-layer="intake"]').textContent, document.querySelector('#valveBtn').textContent, document.querySelector('#vol').value]);
  const before = await state(); assert.deepEqual(before.slice(1), [true, true, false, false, '75%', 'INTAKE 50%', 'VALVE SHUT', '35']);
  await wait(600); await page.reload({ waitUntil: 'networkidle2' }); await ready(); assert.deepEqual(await state(), before, 'settings must survive a reload');
  if (process.env.SHOT) { await page.$eval('#shareBtn', (e) => e.scrollIntoView({ block: 'end' })); await page.screenshot({ path: `${process.env.SHOT}-main.png` }); }
  await page.goto('about:blank'); await page.goto(link, { waitUntil: 'networkidle2' }); await ready(); assert.equal(await text('#engineBtn'), car); assert.equal(await page.evaluate(() => location.hash), '');
  await press('#revShowBtn'); await page.waitForFunction(() => document.querySelector('#startBtn').hidden); const top = Date.now() + 15000; let peak = 0, speed = 0, seen = false;
  while (Date.now() < top) { const [r, k, on] = await page.evaluate(() => [Number(document.querySelector('#rpm').textContent), Number(document.querySelector('#speed').textContent), document.querySelector('#revShowBtn').classList.contains('on')]); peak = Math.max(peak, r); speed = Math.max(speed, k); if (on) seen = true; else if (seen) break; await wait(50); }
  console.log('rev show peak', peak, 'rpm, speed', speed); assert.ok(seen && peak > 5000, `rev show must reach the top end: ${peak}`); assert.ok(speed < 3, `the car must stay put: ${speed}`); assert.equal(await page.$eval('#revShowBtn', (e) => e.classList.contains('on')), false);
  await press('#revShowBtn'); await wait(400); await page.$eval('#pBrake', (e) => { e.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 9, bubbles: true })); e.dispatchEvent(new PointerEvent('pointerup', { pointerId: 9, bubbles: true })); }); assert.equal(await page.$eval('#revShowBtn', (e) => e.classList.contains('on')), false, 'a pedal must end the show');
  await press('#raceBtn'); await press('[data-mode="roll40"]'); await press('[data-dist="201.168"]'); await press('#raceGo'); await page.$eval('#pGas', (e) => e.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 8, bubbles: true })));
  await page.waitForFunction(() => document.querySelector('#racePanel').dataset.phase === 'done', { timeout: 60000 }); assert.match(await text('#raceInfo'), /NEW BEST/); assert.match(await page.evaluate(() => localStorage.getItem('fo-garage-bests')), /roll40\|201/);
  await page.evaluate(() => { localStorage.setItem('fo-garage-settings', '{"wet":"x","mic":5'); localStorage.setItem('fo-garage-faves', '7'); }); await page.goto('about:blank'); await page.goto(url, { waitUntil: 'networkidle2' }); await ready();
  assert.deepEqual(errors, []); console.log('GARAGE BROWSER TEST OK');
} finally { await browser.close(); }
