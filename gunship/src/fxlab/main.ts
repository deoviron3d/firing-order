import { Engine, QUALITY, type Camera, type Tier } from './engine';
import { type Effect, FIELDS, type Kind, type Light, LIGHTS, type Medium, newLayer, parseEffect, PRESETS } from './presets';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T, copy = <T>(o: T): T => structuredClone(o), P = new URLSearchParams(location.search), phone = matchMedia('(pointer: coarse)').matches;
const canvas = $<HTMLCanvasElement>('c'), msg = (t: string): void => { $('msg').textContent = t; };
let tier: Tier = P.get('q') as Tier in QUALITY ? P.get('q') as Tier : phone ? 'Low' : 'High', fx = copy(PRESETS[0]!), playing = true, loop = true, speed = 1, scale = 1, busy = false, at: [number, number] = [0, 0];
const light: Light = copy(LIGHTS.Afternoon), cam: Camera = { yaw: 1.15, pitch: 0.16, dist: 1.25, ty: 0.24, fov: 36 };
let eng: Engine; try { eng = new Engine(canvas, fx, light, tier); } catch (e) { msg(e instanceof Error ? e.message : String(e)); throw e; }

const title = (k: string): string => ({ n: 'Count', r: 'Radius', t: 'Start', dur: 'Duration', up: 'Upward', dust: 'Dust', temp: 'Heat', windX: 'Wind X', windZ: 'Wind Z', az: 'Sun angle', el: 'Sun height', sun: 'Sun power', warm: 'Warmth', y: 'Height', x: 'Offset X', z: 'Offset Z', size: 'Size' }[k] ?? k[0]!.toUpperCase() + k.slice(1));
function slider(o: object, k: string, min: number, max: number, done: () => void): HTMLElement {
  const v = o as Record<string, number>, l = document.createElement('label'), s = document.createElement('span'), i = document.createElement('input'), out = document.createElement('output'), show = (): void => { out.textContent = String(+v[k]!.toFixed(max > 20 ? 1 : 3)); };
  l.className = 'r'; s.textContent = title(k); i.type = 'range'; i.min = String(min); i.max = String(max); i.step = k === 'n' ? '1' : String((max - min) / 200); i.value = String(v[k]); i.oninput = () => { v[k] = +i.value; show(); }; i.onchange = done; show(); l.append(s, i, out); return l;
}
const btn = (t: string, f: () => void, on?: boolean): HTMLButtonElement => { const b = document.createElement('button'); b.type = 'button'; b.textContent = t; if (on !== undefined) b.setAttribute('aria-pressed', String(on)); b.onclick = (e) => { e.preventDefault(); f(); }; return b; };
const fold = (t: string, open: boolean, ...c: HTMLElement[]): HTMLDetailsElement => { const d = document.createElement('details'), s = document.createElement('summary'), g = document.createElement('span'); g.className = 'g'; g.textContent = t; s.append(g); d.open = open; d.append(s, ...c); return d; };
const row = (...c: HTMLElement[]): HTMLElement => { const d = document.createElement('div'); d.className = 'row'; d.append(...c); return d; };
const again = (): void => { if (busy) return; eng.restart(fx, ...at); playing = true; sync(); };
const sync = (): void => { $('play').textContent = playing ? 'Pause' : 'Play'; $('loop').setAttribute('aria-pressed', String(loop)); };
const RANGE: Record<keyof Medium, [number, number]> = { size: [4, 160], buoyancy: [-10, 80], weight: [0, 15], turbulence: [0, 30], swirl: [0, 2], cooling: [0, 4], burn: [0.2, 12], soot: [0, 3], fade: [0, 2], expand: [0, 12], drag: [0, 3], density: [0.1, 3], detail: [0, 1.4], glow: [0, 4], windX: [-12, 12], windZ: [-12, 12] };
function presets(): void {
  const box = $('presets'); box.replaceChildren(); let g = '';
  for (const p of PRESETS) { if (p.group !== g) { g = p.group; const h = document.createElement('h2'); h.textContent = g; box.append(h); } box.append(btn(p.name, () => load(copy(p)), p.name === fx.name)); }
}
function editor(): void {
  const R = $('right'), open = new Set([...R.querySelectorAll('details')].filter((d) => d.open).map((d) => d.dataset.k)), first = !R.childElementCount, y = R.scrollTop, is = (k: string, d = false): boolean => first ? d : open.has(k), F = (k: string, t: string, d: boolean, ...c: HTMLElement[]): HTMLDetailsElement => { const e = fold(t, is(k, d), ...c); e.dataset.k = k; return e; }, relit = (): void => { eng.relight(); };
  const color = (k: 'smoke' | 'dust' | 'flame', t: string): HTMLElement => { const l = document.createElement('label'), s = document.createElement('span'), i = document.createElement('input'); l.className = 'r'; s.textContent = t; i.type = 'color'; i.value = fx[k]; i.oninput = () => { fx[k] = i.value; relit(); }; l.append(s, i); return l; };
  const q = document.createElement('select'); q.setAttribute('aria-label', 'Quality'); for (const k of Object.keys(QUALITY)) { const o = new Option(`Quality: ${k}`, k, k === tier, k === tier); q.append(o); } q.onchange = () => { tier = q.value as Tier; scale = 1; eng.setTier(tier); again(); };
  const toggle = (t: string, on: boolean, f: () => void): HTMLElement => btn(t, () => { f(); relit(); editor(); }, on);
  const lightUi = F('light', 'Lighting', true, row(...Object.entries(LIGHTS).map(([k, v]) => btn(k, () => { Object.assign(light, v); relit(); editor(); }))), ...([['az', 0, 360], ['el', 3, 88], ['sun', 0, 8], ['warm', -1, 1], ['sky', 0, 2.5], ['haze', 0, 1.5], ['exposure', 0.2, 3]] as const).map(([k, a, b]) => slider(light, k, a, b, relit)), slider(eng, 'glow', 0, 3, relit), row(toggle('Bloom', eng.bloomOn, () => { eng.bloomOn = !eng.bloomOn; }), toggle('Test blocks', eng.blocks, () => { eng.blocks = !eng.blocks; })), q);
  const med = F('med', 'Smoke and fire', false, color('smoke', 'Smoke'), color('dust', 'Dust'), color('flame', 'Flame tint'), slider(fx, 'life', 0.5, 30, () => undefined), ...(Object.keys(RANGE) as (keyof Medium)[]).map((k) => slider(fx.m, k, ...RANGE[k], k === 'size' ? again : () => undefined)));
  const layers = fx.layers.map((l, i) => {
    const keys = [...new Set(['t', 'dur', ...Object.keys(FIELDS[l.kind]), 'x', 'y', 'z'])]; for (const k of keys) if (typeof l[k] !== 'number') l[k] = 0;
    const lim = (k: string): [number, number] => { const v = l[k] as number, b = FIELDS[l.kind][k] ?? 0, s = fx.m.size; return k === 't' ? [0, 10] : k === 'dur' ? [0.02, v > 10 ? 99 : 10] : k === 'x' || k === 'z' ? [-s / 2, s / 2] : k === 'y' ? [0, s * 0.8] : k === 'pitch' ? [-90, 90] : k === 'yaw' ? [-180, 180] : k === 'cone' ? [1, 180] : k === 'bounce' ? [0, 0.95] : k === 'n' ? [0, Math.max(b * 4, v * 2)] : [0, Math.max(b * 4, v * 3, 2)]; };
    const d = F(`l${i}`, `${title(l.kind)}`, false, ...keys.map((k) => slider(l, k, ...lim(k), again)), row(btn('Duplicate', () => { fx.layers.splice(i + 1, 0, copy(l)); editor(); again(); }), btn('Remove', () => { fx.layers.splice(i, 1); editor(); again(); })));
    d.querySelector('summary')!.append(btn(l.on ? 'On' : 'Off', () => { l.on = !l.on; editor(); again(); }, l.on)); return d;
  });
  const h = document.createElement('h2'); h.textContent = 'Layers'; const add = document.createElement('select'); add.setAttribute('aria-label', 'Add a layer'); add.append(new Option('Add a layer…', '')); for (const k of Object.keys(FIELDS)) add.append(new Option(title(k), k)); add.onchange = () => { if (add.value) { fx.layers.push(newLayer(add.value as Kind)); editor(); again(); } };
  R.replaceChildren(lightUi, med, h, ...layers, row(add, btn('New variation', () => { eng.seed++; again(); }))); R.scrollTop = y;
}
function load(e: Effect): void { if (busy) return; fx = e; at = [0, 0]; presets(); editor(); again(); }

const give = (b: Blob, name: string): void => { const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }, slug = (): string => fx.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'effect';
$('play').onclick = () => { playing = !playing; sync(); }; $('again').onclick = again; $('loop').onclick = () => { loop = !loop; sync(); }; $<HTMLSelectElement>('speed').onchange = (e) => { speed = +(e.target as HTMLSelectElement).value; };
$('save').onclick = () => give(new Blob([JSON.stringify(fx, null, 1)], { type: 'application/json' }), `${slug()}.json`); $('open').onclick = () => $('file').click();
$<HTMLInputElement>('file').onchange = async (e) => { const i = e.target as HTMLInputElement, f = i.files?.[0]; i.value = ''; if (!f) return; try { load(parseEffect(await f.text())); msg(''); } catch { msg('That file is not a Blast Lab effect.'); } };
$('png').onclick = () => { eng.render(cam, false); canvas.toBlob((b) => { if (b) give(b, `${slug()}.png`); }); };
/** Play the effect once from the side and tile transparent frames into one image. */
async function sheet(cols = 8, size = 256): Promise<HTMLCanvasElement> {
  busy = true; const o = document.createElement('canvas'), x = o.getContext('2d')!, W = canvas.width, H = canvas.height, n = cols * cols; o.width = o.height = cols * size; canvas.width = canvas.height = size;
  try { eng.restart(fx); const side: Camera = { yaw: cam.yaw, pitch: 0.06, dist: 2.1, ty: 0.47, fov: 30 }, len = Math.min(fx.life, 10) / n; let t = 0; for (let i = 0; i < n; i++) { const k = Math.max(1, Math.round(((i + 1) * len - t) * 60)); eng.advance(k / 60, k); t += k / 60; eng.render(side, true, true); x.drawImage(canvas, (i % cols) * size, Math.floor(i / cols) * size); msg(`Sprite sheet ${i + 1} of ${n}`); await new Promise((r) => setTimeout(r)); } }
  finally { canvas.width = W; canvas.height = H; busy = false; msg(''); again(); }
  return o;
}
$('sheet').onclick = async () => { if (busy) return; (await sheet()).toBlob((b) => { if (b) give(b, `${slug()}-8x8.png`); }); };
let rec: MediaRecorder | null = null; $('film').onclick = () => {
  if (rec) { rec.stop(); return; } if (busy || typeof MediaRecorder === 'undefined' || !canvas.captureStream) { msg('This browser cannot record video.'); return; }
  const type = ['video/mp4', 'video/webm;codecs=vp9', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t)); if (!type) { msg('This browser cannot record video.'); return; }
  const parts: Blob[] = []; rec = new MediaRecorder(canvas.captureStream(60), { mimeType: type, videoBitsPerSecond: 16e6 }); rec.ondataavailable = (e) => parts.push(e.data); rec.onstop = () => { give(new Blob(parts, { type }), `${slug()}.${type.includes('mp4') ? 'mp4' : 'webm'}`); rec = null; $('film').textContent = 'Record video'; }; again(); rec.start(); $('film').textContent = 'Stop and save';
};

const pts = new Map<number, { x: number; y: number }>(); let moved = 0, pinch = 0;
canvas.onpointerdown = (e) => { canvas.setPointerCapture(e.pointerId); pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); if (pts.size === 1) moved = 0; pinch = 0; };
canvas.onpointermove = (e) => {
  const p = pts.get(e.pointerId); if (!p) return; const dx = e.clientX - p.x, dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY; moved += Math.abs(dx) + Math.abs(dy);
  if (pts.size === 1) { cam.yaw += dx * 0.006; cam.pitch = Math.min(1.45, Math.max(0.02, cam.pitch + dy * 0.005)); } else if (pts.size === 2) { const [a, b] = [...pts.values()] as [typeof p, typeof p], d = Math.hypot(a.x - b.x, a.y - b.y); if (pinch) zoom(pinch / d); pinch = d; moved = 99; }
};
const lift = (e: PointerEvent): void => { const had = pts.delete(e.pointerId); pinch = 0; if (e.type === 'pointerup' && had && !pts.size && moved < 6) { const r = canvas.getBoundingClientRect(), p = eng.pick(cam, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height); if (p && !busy) { at = p; eng.restart(fx, ...at, true); playing = true; sync(); } } };
canvas.onpointerup = canvas.onpointercancel = lift; const zoom = (k: number): void => { cam.dist = Math.min(4, Math.max(0.4, cam.dist * k)); }; canvas.addEventListener('wheel', (e) => { e.preventDefault(); zoom(Math.exp(e.deltaY * 0.001)); }, { passive: false });
addEventListener('keydown', (e) => { if (e.target instanceof HTMLElement && /INPUT|SELECT|BUTTON|SUMMARY/.test(e.target.tagName)) return; if (e.key === ' ') { e.preventDefault(); playing = !playing; sync(); } else if (e.key === 'r') again(); });
canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); busy = true; msg('The graphics chip reset. Reload the page.'); });

const size = (): void => { const r = canvas.getBoundingClientRect(), d = Math.min(devicePixelRatio, QUALITY[tier].dpr) * scale, w = Math.max(16, Math.round(r.width * d)), h = Math.max(16, Math.round(r.height * d)); if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; } };
let prev = 0, ema = 16, n = 0; function tick(now: number): void {
  requestAnimationFrame(tick); const real = now - prev, dt = Math.min(0.05, real / 1000); prev = now; if (busy || document.hidden) return;
  if (real < 500) ema += (real - ema) * 0.05; if (++n > 90) { if (ema > 24 && scale > 0.55) { scale *= 0.85; n = 0; } else if (ema < 14 && scale < 1) { scale = Math.min(1, scale * 1.08); n = 0; } }
  size(); if (playing) { eng.advance(dt * speed); if (eng.time > fx.life) { if (loop && !rec) eng.restart(fx, ...at, true); else { playing = false; if (rec) rec.stop(); sync(); } } } eng.render(cam, playing); $('clock').textContent = `${eng.time.toFixed(2)} / ${fx.life.toFixed(1)} s`;
}
presets(); editor(); sync(); size(); if (!P.has('manual')) requestAnimationFrame(tick);
declare global { interface Window { lab: unknown } }
window.lab = { eng, cam, light, sheet, load: (name: string) => load(copy(PRESETS.find((p) => p.name === name)!)), light_: (k: keyof typeof LIGHTS) => { Object.assign(light, LIGHTS[k]); eng.relight(); }, run: (s: number) => { for (let i = Math.round(s * 60); i > 0; i -= 4) eng.advance(Math.min(4, i) / 60, 4); }, draw: (k = 1) => { size(); for (let i = 0; i < k; i++) eng.render(cam, false); } };
