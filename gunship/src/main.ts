import * as THREE from 'three';
import { Sound } from './audio/audio';
import { Input } from './input/input';
import { type Atmos, missionLook, parseAtmos } from './render/atmos';
import { View, type Rig } from './render/view';
import { TIERS, type Tier } from './render/shared';
import { botGunner } from './sim/bot';
import { DT, GUNS, STRUCTS, type StructKind, type UnitKind } from './sim/data';
import { canPlace } from './sim/economy';
import { createWorld, MISSIONS, type MissionDef, type SkirmishOpts, type TimeOfDay, type Weather } from './sim/mission';
import { type MapStyle } from './sim/mapgen';
import { clamp } from './sim/rng';
import { type OrderKind, type World } from './sim/world';
import { Editor } from './ui/editor';
import { Hud, type HudState } from './ui/hud';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('gl'), ov = $<HTMLCanvasElement>('ov'), ui = $('ui'), qs = new URLSearchParams(location.search);
const touch = matchMedia('(pointer: coarse)').matches, renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, stencil: false, depth: false, powerPreference: 'high-performance' });
const store = { get: (k: string): string => { try { return localStorage.getItem(`gs.${k}`) ?? ''; } catch { return ''; } }, set: (k: string, v: string): void => { try { localStorage.setItem(`gs.${k}`, v); } catch { /* private mode */ } } };
const sound = new Sound(); sound.setMuted(store.get('mute') === '1'); sound.speech = store.get('speech') === '1';
let lock = qs.has('q') ? qs.get('q')! : store.get('q') || 'auto', tier: Tier = lock !== 'auto' ? (clamp(Number(lock), 0, 2) as Tier) : touch ? 1 : 2, dprScale = 1;

let w!: World, def!: MissionDef, view!: View, hud: Hud | null = null, demo = true, st: { t: number; id: number } = { t: 0, id: 0 }, last: { id: string; sk?: Partial<SkirmishOpts> | undefined } = { id: 'light' };
const s: HudState = { view: 'gun', mode: 2, sel: new Set(), tool: '', shop: false, perf: qs.has('perf'), paused: false, dir: 0 };
const rig: Rig = { gun: true, mode: 2, x: 256, z: 256, dist: 230, yaw: 0.78, cinematic: false }, aim = { x: 256, z: 256 };
let atm!: Atmos, ed: Editor | null = null, edMode = 0, hold = false; let panel: HTMLElement | null = null, endT = 0;

const resize = (): void => { const W = innerWidth, H = innerHeight, d = Math.min(devicePixelRatio || 1, TIERS[tier]!.dpr) * dprScale; view.load = 1 - (1 - dprScale) * 1.4; view.resize(W, H, d); hud?.resize(W, H, devicePixelRatio || 1); };
function rebuildView(): void { const old = view as View | undefined; view = new View(renderer, w, atm, tier); old?.dispose(); resize(); }

/** A look saved from the editor for every battle. */
function savedLook(): Atmos | null { try { return parseAtmos(store.get('atmos')); } catch { return null; } }
function start(id: string, sk?: Partial<SkirmishOpts>, isDemo = false): void {
  last = { id, sk }; demo = isDemo; const r = createWorld(id, sk); w = r.w; def = r.def; s.sel.clear(); s.tool = ''; s.shop = false; s.paused = false; endT = 0; st = { t: 0, id: 0 };
  if (!ed) atm = savedLook() ?? missionLook(def.time, def.weather, w.wind);
  s.view = id === 'light' || isDemo ? 'gun' : 'cmd'; s.mode = def.time === 'night' || id === 'light' || isDemo ? 2 : 0;
  const h = w.map.hq[0]!; rig.x = id === 'light' ? w.gs.aimX : h[0] + 20; rig.z = id === 'light' ? w.gs.aimZ : h[1] - 22; rig.dist = innerWidth < innerHeight ? 230 : 190; rig.yaw = 0.78;
  aim.x = w.gs.aimX = id === 'light' ? w.gs.aimX : 256; aim.z = w.gs.aimZ = id === 'light' ? w.gs.aimZ : 256;
  if (!ed) rig.el = undefined; rebuildView(); hud?.dispose(); hud = null; if (!isDemo) { hud = new Hud(ui, ov, s, acts, w.opts.economy); hud.resize(innerWidth, innerHeight, devicePixelRatio || 1); }
  closePanel(); w.step(); drain(true);
}

const acts = {
  order(k: OrderKind): void { if (!s.sel.size) return; if (k === 'retreat' || k === 'hold') { for (const id of s.sel) { const q = w.squad(id); if (q) w.cmds.push({ t: 'order', side: 0, ids: [id], k, x: q.x, z: q.z, manual: true }); } s.tool = ''; } else s.tool = s.tool === k ? '' : k; },
  tool(t: HudState['tool']): void { if (t === '') { s.shop = !s.shop; s.tool = ''; } else { s.tool = s.tool === t ? '' : t; if (s.tool && innerHeight < 500) s.shop = false; } },
  view(): void { if (s.view === 'cmd' && w.gs.away > 0) { hud?.say('Gunship is off station'); return; } s.view = s.view === 'gun' ? 'cmd' : 'gun'; trigger(false); s.tool = ''; if (s.view === 'gun') { aim.x = rig.x; aim.z = rig.z; } else { rig.x = aim.x; rig.z = aim.z; } },
  mode(): void { s.mode = (s.mode + 1) % 5; }, gun(i: number): void { w.cmds.push({ t: 'gun', i }); trigger(false); }, flare(): void { w.cmds.push({ t: 'flare' }); }, trigger(on: boolean): void { trigger(on); }, menu(): void { pause(); },
  auto(): void { w.cmds.push({ t: 'auto', side: 0, on: !w.sides[0].auto }); }, buy(k: UnitKind): void { w.cmds.push({ t: 'buy', side: 0, kind: k }); },
  all(): void { s.sel.clear(); for (const q of w.squads) if (q.side === 0 && !q.dead && q.kind !== 'convoy') s.sel.add(q.id); },
  map(x: number, z: number, orbit: boolean): void { if (orbit || s.tool === 'orbit') { w.cmds.push({ t: 'orbit', x, z }); s.tool = ''; hud?.say('Orbit moving'); return; } if (s.view === 'gun') { aim.x = x; aim.z = z; } else { rig.x = x; rig.z = z; } },
};
let trig = false; const trigger = (on: boolean): void => { if (on !== trig || !on) { trig = on; w.cmds.push({ t: 'trigger', on }); } };

const G = { x: 0, z: 0 }, P = { x: 0, y: 0 };
function pickSquad(x: number, y: number, side: number, r = 26): number {
  let b = 0, bd = r; for (const q of w.squads) { if (q.dead || q.side !== side || !w.knows(0, q)) continue; for (const up of [1, q.garrison >= 0 ? 12 : 4.4]) if (view.project(q.x, q.y + up, q.z, P)) { const d = Math.hypot(P.x - x, P.y - (up > 1 ? 10 : 0) - y); if (d < bd) { bd = d; b = q.id; } } } return b;
}
function command(k: OrderKind, x: number, z: number, tgt = 0): void { w.cmds.push({ t: 'order', side: 0, ids: [...s.sel], k, x, z, tgt, manual: true }); ping.x = x; ping.z = z; ping.t = 0.6; }
const ping = { x: 0, z: 0, t: 0 };
const input = new Input(canvas, {
  tap(x, y, right, add) {
    if (demo || panel) return; sound.unlock(); if (s.view === 'gun') return; const ok = view.pick(x, y, G);
    if (right) { if (s.tool) { s.tool = ''; return; } if (ok && s.sel.size) { const e = pickSquad(x, y, 1); const q = e ? w.squad(e) : null; command(q ? 'attack' : 'move', q ? q.x : G.x, q ? q.z : G.z, e); } return; }
    if (s.tool && ok) {
      const t = s.tool; if (t === 'orbit') { w.cmds.push({ t: 'orbit', x: G.x, z: G.z }); hud?.say('Orbit moving'); s.tool = ''; return; }
      if (t === 'arty' || t === 'drop') { w.cmds.push({ t, side: 0, x: G.x, z: G.z }); s.tool = ''; return; }
      if (t in STRUCTS) { const why = canPlace(w, 0, t as StructKind, G.x, G.z); if (why) hud?.say(why); else { w.cmds.push({ t: 'build', side: 0, kind: t as StructKind, x: G.x, z: G.z, dir: s.dir }); s.tool = ''; } return; }
      const e = pickSquad(x, y, 1), q = e ? w.squad(e) : null; command(t as OrderKind, q ? q.x : G.x, q ? q.z : G.z, e); s.tool = ''; return;
    }
    const id = pickSquad(x, y, 0, touch ? 34 : 24); if (id) { if (!add) s.sel.clear(); if (add && s.sel.has(id)) s.sel.delete(id); else s.sel.add(id); } else if (!add) s.sel.clear();
  },
  drag(dx, dy, p) {
    if (demo || panel) return;
    if (s.view === 'gun') { if (!p.touch) return; moveAim(-dx * 1.15, -dy * 1.15); return; }
    const k = (2 * Math.tan((view.cam.fov * Math.PI) / 360) * rig.dist) / innerHeight, sn = Math.sin(rig.yaw), cs = Math.cos(rig.yaw), fx = -dx * k, fz = (-dy * k) / 0.8; rig.x = clamp(rig.x + fx * cs + fz * sn, 0, 512); rig.z = clamp(rig.z - fx * sn + fz * cs, 0, 512);
  },
  pinch(k, r) { if (demo || panel || s.view === 'gun') return; rig.dist = clamp(rig.dist * k, 70, 460); rig.yaw += r; },
  wheel(d) { if (demo || panel) return; if (s.view === 'gun') { const i = clamp(w.gs.gun + (d > 0 ? 1 : -1), 0, 2); if (i !== w.gs.gun) acts.gun(i); } else rig.dist = clamp(rig.dist * Math.exp(d * 0.0011), 70, 460); },
  hover() { /* polled each frame */ },
  box(x0, y0, x1, y1, done) {
    if (demo || panel || !hud) return; const m = hud.marq, a = Math.min(x0, x1), b = Math.min(y0, y1), c = Math.abs(x1 - x0), d = Math.abs(y1 - y0); m.hidden = done; m.style.cssText = `left:${a}px;top:${b}px;width:${c}px;height:${d}px`;
    if (done) { s.sel.clear(); for (const q of w.squads) if (q.side === 0 && !q.dead && q.kind !== 'convoy' && view.project(q.x, q.y + 1, q.z, P) && P.x > a && P.x < a + c && P.y > b && P.y < b + d) s.sel.add(q.id); }
  },
  press(on) { if (demo || panel) return; if (on) sound.unlock(); if (s.view === 'gun') trigger(on); },
  key(k, down) {
    if (k === 'Escape' && down) { if (panel && !demo && !w.over) closePanel(); else if (!demo && !panel) { if (s.tool) s.tool = ''; else if (s.shop) s.shop = false; else if (s.sel.size) s.sel.clear(); else pause(); } return; }
    if (demo || panel) return; const gun = s.view === 'gun';
    if (k === 'Space') { if (gun) trigger(down); return; } if (!down) return;
    const n = Number(k.replace('Digit', '')); if (n >= 1 && n <= 5) { if (gun) { if (n <= 3) acts.gun(n - 1); } else acts.order((['move', 'attack', 'hold', 'suppress', 'retreat'] as const)[n - 1]!); }
    else if (k === 'Tab') acts.view(); else if (k === 'KeyT') acts.mode(); else if (k === 'KeyF') acts.flare(); else if (k === 'KeyR') { if (gun) w.cmds.push({ t: 'reload' }); else s.dir ^= 1; } else if (k === 'KeyG') acts.all(); else if (k === 'KeyB' && w.opts.economy) acts.tool(''); else if (k === 'KeyP') s.perf = !s.perf;
  },
}, () => s.view === 'gun' && !demo && !panel);

/** Move the aim in screen space, so up is always away from the aircraft. */
function moveAim(px: number, py: number): void {
  const g = w.gs, dx = aim.x - g.x, dz = aim.z - g.z, l = Math.hypot(dx, dz), slant = Math.hypot(l, g.y), k = (2 * Math.tan((view.cam.fov * Math.PI) / 360) * slant) / innerHeight, ux = dx / l, uz = dz / l, f = -py * k * (slant / g.y);
  aim.x = clamp(aim.x + -uz * px * k + ux * f, 4, 508); aim.z = clamp(aim.z + ux * px * k + uz * f, 4, 508);
}
function controls(dt: number): void {
  const K = input.keys, x = (K.has('KeyD') || K.has('ArrowRight') ? 1 : 0) - (K.has('KeyA') || K.has('ArrowLeft') ? 1 : 0), y = (K.has('KeyS') || K.has('ArrowDown') ? 1 : 0) - (K.has('KeyW') || K.has('ArrowUp') ? 1 : 0);
  if (s.view === 'gun') {
    if (x || y) moveAim(x * 420 * dt, y * 420 * dt);
    // Mouse offset from centre slews the sensor, with a small dead zone.
    if (!touch && input.mx >= 0) { const ox = (input.mx - innerWidth / 2) / (innerHeight / 2), oy = (input.my - innerHeight / 2) / (innerHeight / 2), m = Math.hypot(ox, oy), z = Math.max(0, m - 0.05); if (z > 0 && m < 2.2) { const v = Math.min(1, z) ** 1.5 * 900 * dt; moveAim((ox / m) * v, (oy / m) * v); } }
    return;
  }
  let ex = x, ey = y; if (!touch && document.hasFocus() && input.mx >= 0) { if (input.mx < 3) ex = -1; else if (input.mx > innerWidth - 4) ex = 1; if (input.my < 3) ey = -1; else if (input.my > innerHeight - 4) ey = 1; }
  const v = rig.dist * 0.75 * dt, sn = Math.sin(rig.yaw), cs = Math.cos(rig.yaw); rig.x = clamp(rig.x + (ex * cs + ey * sn) * v, 0, 512); rig.z = clamp(rig.z + (-ex * sn + ey * cs) * v, 0, 512); rig.yaw += ((K.has('KeyQ') ? 1 : 0) - (K.has('KeyE') ? 1 : 0)) * dt * 1.6;
}
function drain(quiet = false): void {
  for (let i = 0; i < w.evN; i++) { const e = w.ev[i]!; if (!quiet) { view.fx.event(e); if (!demo) sound.event(e, w); if (e.k === 'gun' && rig.gun) view.recoil(GUNS[e.a]!.kick * (e.s === '25' ? 0.5 : 1)); if (e.k === 'hull' && e.s) view.hit(); } if (e.k === 'radio' && hud) hud.radio(e.s, e.a); }
}

// Panels.
function closePanel(): void { panel?.remove(); panel = null; s.paused = false; }
function open(html: string): HTMLElement { panel?.remove(); panel = document.createElement('div'); panel.className = 'full'; panel.innerHTML = `<div class="col">${html}</div>`; ui.append(panel); return panel; }
const on = (id: string, f: (e: HTMLElement) => void): void => { const e = panel!.querySelector<HTMLElement>(`[data-a="${id}"]`); if (e) { if (e instanceof HTMLSelectElement) e.onchange = () => f(e); else e.onclick = () => { sound.unlock(); f(e); }; } };
const optRow = (): string => `<div class="row"><select data-a="q" aria-label="Quality">${['auto', '0', '1', '2'].map((v) => `<option value="${v}"${lock === v ? ' selected' : ''}>Quality: ${v === 'auto' ? 'auto' : TIERS[Number(v)]!.name}</option>`).join('')}</select><button data-a="snd">Sound ${sound.muted ? 'off' : 'on'}</button><button data-a="spk">Radio voice ${sound.speech ? 'on' : 'off'}</button></div>`;
function wireOpts(): void {
  on('q', (e) => { lock = (e as HTMLSelectElement).value; store.set('q', lock); const t = lock === 'auto' ? tier : (Number(lock) as Tier); dprScale = 1; if (t !== tier) { tier = t; rebuildView(); } });
  on('snd', (e) => { sound.setMuted(!sound.muted); store.set('mute', sound.muted ? '1' : '0'); e.textContent = `Sound ${sound.muted ? 'off' : 'on'}`; }); on('spk', (e) => { sound.speech = !sound.speech; store.set('speech', sound.speech ? '1' : '0'); e.textContent = `Radio voice ${sound.speech ? 'on' : 'off'}`; });
}
const best = (id: string): string => (store.get(`win.${id}`) ? ' (won)' : '');
function title(): void {
  start('skirmish', { seed: 77, style: 'town', time: 'dawn' }, true);
  open(`<h1>Gunship RTS</h1><p>You have the guns. The ground force has the rest.</p><div class="ms">${MISSIONS.map((m) => `<button data-a="${m.id}"><b>${m.name}${best(m.id)}</b><small>${m.brief}</small></button>`).join('')}</div><div class="row"><button data-a="atmo">Atmosphere editor</button></div>${optRow()}`);
  on('atmo', editor); for (const m of MISSIONS) on(m.id, () => (m.id === 'skirmish' ? skirmish() : start(m.id))); wireOpts();
}
const VIEWS = ['color', 'night', 'white hot', 'black hot', 'fusion'];
function editor(): void {
  panel?.remove(); panel = null; hud?.dispose(); hud = null; if (!demo) start('skirmish', { seed: 77, style: 'town', time: 'dawn' }, true); hold = false; edMode = 0;
  const p = w.map.points[0]; if (p) { rig.x = p[0]; rig.z = p[1]; } rig.dist = 170; rig.el = 0.42; rig.cinematic = true;
  ed = new Editor(ui, {
    get atm() { return atm; }, rig, set(a) { Object.assign(atm, a); view.relight(); }, blast() { const a = Math.random() * 6.28, r = 10 + Math.random() * 25, x = rig.x + Math.cos(a) * r, z = rig.z + Math.sin(a) * r; view.fx.blast('105', x, w.t.height(x, z), z); }, pause: () => (hold = !hold), mode: () => VIEWS[(edMode = (edMode + 1) % 5)]!,
    inUse: () => !!savedLook(), use(on) { store.set('atmos', on ? JSON.stringify(atm) : ''); }, close() { ed?.dispose(); ed = null; hold = false; rig.cinematic = false; title(); },
  });
}
function skirmish(): void {
  const sel = (id: string, o: [string, string][]): string => `<select data-a="${id}" aria-label="${id}">${o.map(([v, n]) => `<option value="${v}">${n}</option>`).join('')}</select>`;
  open(`<h2>Skirmish</h2><p>Same seed, same map. Change the seed for a new one.</p><div class="row"><label>Seed <input data-a="seed" inputmode="numeric" value="${1 + Math.floor(Math.random() * 9999)}"></label>${sel('style', [['farmland', 'Farmland'], ['town', 'Town'], ['ridge', 'Ridge']])}${sel('time', [['day', 'Day'], ['dawn', 'Dawn'], ['dusk', 'Dusk'], ['night', 'Night']])}${sel('wx', [['clear', 'Clear'], ['haze', 'Haze'], ['rain', 'Overcast']])}${sel('hard', [['1', 'Normal'], ['0.4', 'Easy'], ['2.2', 'Hard']])}</div><div class="row"><button data-a="go">Start</button><button data-a="back">Back</button></div>`);
  const v = (id: string): string => (panel!.querySelector(`[data-a="${id}"]`) as HTMLInputElement).value; on('go', () => start('skirmish', { seed: Math.abs(Number.parseInt(v('seed'), 10)) || 1, style: v('style') as MapStyle, time: v('time') as TimeOfDay, weather: v('wx') as Weather, hard: Number(v('hard')) })); on('back', title);
}
function pause(): void {
  trigger(false); open(`<h2>Paused</h2><p>${def.name}. ${def.brief}</p><div class="row"><button data-a="res">Resume</button><button data-a="re">Restart</button><button data-a="quit">Quit</button></div>${optRow()}<p style="margin-top:14px">${touch ? 'Guns: drag to aim, hold FIRE. Command: drag to pan, pinch to zoom, twist to turn, long-press and drag to box-select.' : 'Guns: mouse aims, left button fires, 1-3 guns, T sensor, F flares, R reload. Command: WASD pan, wheel zoom, Q/E turn, drag to box-select, right-click to order, 1-5 orders. Tab switches view.'} The ring shows where the shell will land.</p>`); s.paused = true; on('res', closePanel); on('re', () => start(last.id, last.sk)); on('quit', title); wireOpts();
}
function debrief(): void {
  const g = w.gs, win = w.over === 'win'; if (win) store.set(`win.${def.id}`, '1'); trigger(false);
  open(`<h2 class="${win ? 'win' : 'lose'}">${win ? 'Mission complete' : 'Mission failed'}</h2><p>${w.reason}.</p><table class="tab"><tr><td>Time</td><td>${Math.floor(w.time / 60)}:${String(Math.floor(w.time % 60)).padStart(2, '0')}</td></tr><tr><td>Gunship kills</td><td>${g.kills}</td></tr><tr><td>Shells that hit</td><td>${g.shots ? Math.round((g.hits / g.shots) * 100) : 0}%</td></tr><tr><td>Ground force kills / losses</td><td>${Math.max(0, w.sides[0].kills - g.kills)} / ${w.sides[0].losses}</td></tr><tr><td>Friendly fire</td><td>${g.ffKills}</td></tr><tr><td>Civilian harm</td><td>${g.civKills}</td></tr></table><div class="row"><button data-a="re">Play again</button><button data-a="quit">Missions</button></div>`); on('re', () => start(last.id, last.sk)); on('quit', title);
}

// Frame loop with automatic quality.
let prev = 0, acc = 0, ema = 16, slow = 0, fast = 0, warm = 0, cpu = 0, frames = 0; const err: string[] = []; addEventListener('error', (e) => err.push(e.message));
function scale(ft: number, dt: number): void {
  ema += (ft - ema) * 0.06; warm += dt; if (lock !== 'auto' || warm < 2.5 || document.hidden) return;
  slow = ema > 18 ? slow + dt : 0; fast = ema < 17.2 && cpu < 9 ? fast + dt : 0;
  if (slow > 1) { slow = 0; warm = 0; ema = 16; if (dprScale > 0.72) { dprScale -= ema > 30 ? 0.28 : 0.14; resize(); } else if (tier > 0) { tier = (tier - 1) as Tier; dprScale = 1; noUp = true; rebuildView(); } }
  else if (fast > 10) { fast = 0; if (dprScale < 1) { dprScale = Math.min(1, dprScale + 0.14); resize(); } else if (!noUp && tier < (touch ? 1 : 2)) { tier = (tier + 1) as Tier; warm = 0; rebuildView(); } }
}
let noUp = false;
function tick(dt: number, ft: number): void {
  const c0 = performance.now(); frames++;
  if (!s.paused && !w.over) acc = Math.min(acc + dt, 0.15); else if (w.over) acc = Math.min(acc + dt * 0.35, 0.15);
  if (!demo && !panel) controls(dt);
  if (hold) acc = 0;
  while (acc >= DT) { if (demo) { botGunner(w, st); w.step(); if (w.over || w.time > 240) { const p = panel; panel = null; start('skirmish', { seed: 77, style: 'town', time: 'dawn' }, true); panel = p; return; } } else { if (s.view === 'gun' && !w.over) w.cmds.push({ t: 'aim', x: aim.x, z: aim.z }); w.step(); } drain(); acc -= DT; }
  if (demo) { aim.x += (w.gs.aimX - aim.x) * Math.min(1, dt * 3); aim.z += (w.gs.aimZ - aim.z) * Math.min(1, dt * 3); if (!ed && w.map.points[0]) { rig.dist = 210; rig.yaw = 0.7 + w.time * 0.018; rig.x += (w.map.points[0][0] - rig.x) * 0.05; rig.z += (w.map.points[0][1] - rig.z) * 0.05; } }
  else if (s.view === 'gun' && w.gs.away > 0) { s.view = 'cmd'; rig.x = aim.x; rig.z = aim.z; trig = false; }
  rig.gun = s.view === 'gun' && !demo; rig.mode = ed ? edMode : demo ? 0 : s.view === 'gun' ? s.mode : s.mode === 1 ? 1 : 0; if (s.view === 'gun' && !demo) { const k = { x: rig.x, z: rig.z }; rig.x = aim.x; rig.z = aim.z; paint(dt); rig.x = k.x; rig.z = k.z; } else paint(dt);
  for (const id of s.sel) { const q = w.squad(id); if (!q || q.dead) s.sel.delete(id); }
  if (w.over && !demo && !panel) { endT += dt; if (endT > 2.4) debrief(); }
  cpu += (performance.now() - c0 - cpu) * 0.1; scale(ft, dt);
}
function paint(dt: number): void {
  const al = clamp(acc / DT, 0, 1), d = s.paused || hold ? 0 : w.over ? dt * 0.35 : dt; view.update(rig, al, d); if (ping.t > 0) { ping.t -= dt; view.fx.glow(ping.x, w.t.height(ping.x, ping.z) + 0.6, ping.z, 5 * (1.2 - ping.t), 0.5, 0.8, 1, 2); } view.render(rig);
  if (ed && frames % 15 === 0) ed.sync();
  hud?.update(w, view, rig, dt, `${(1000 / ema).toFixed(0)} fps  cpu ${cpu.toFixed(1)} ms\n${TIERS[tier]!.name} x${dprScale.toFixed(2)}  ${view.info.calls} calls  ${(view.info.tris / 1000) | 0}k tris`);
  const c = view.cam.position; sound.listener(c.x, c.y, c.z, rig.gun); if (!demo) sound.update(w, dt, s.paused || !!w.over);
}
const manual = qs.has('manual');
function loop(t: number): void { requestAnimationFrame(loop); const ft = prev ? t - prev : 16; prev = t; if (document.hidden) return; tick(Math.min(0.1, ft / 1000), ft); }
addEventListener('resize', () => resize()); addEventListener('orientationchange', () => setTimeout(resize, 250)); document.addEventListener('visibilitychange', () => { prev = 0; warm = 0; if (document.hidden && !demo && !panel && !w.over) pause(); });
canvas.addEventListener('webglcontextlost', (e) => e.preventDefault()); canvas.addEventListener('webglcontextrestored', () => rebuildView());

title(); if (qs.has('atmo')) editor();
/** Hooks for the proof and soak scripts. */
const api = {
  start, s, rig, aim, err, sound, get w() { return w; }, get view() { return view; }, get tier() { return tier; }, get cpu() { return cpu; }, get frames() { return frames; }, get demo() { return demo; }, get atm() { return atm; }, get ed() { return ed; }, editor, look(a: Partial<Atmos>): void { Object.assign(atm, a); view.relight(); },
  frame: (dt = DT): void => tick(dt, 16), ground: (x: number, z: number): number => w.t.height(x, z), project: (x: number, y: number, z: number): { x: number; y: number } => { const o = { x: 0, y: 0 }; view.project(x, y, z, o); return o; },
  /** Advance the sim with effects but only draw the last frame. */
  run(sec: number, bot = false, draw = true): void { for (let i = 0; i < sec * 30 && !w.over; i++) { if (bot) botGunner(w, st); else if (s.view === 'gun') w.cmds.push({ t: 'aim', x: aim.x, z: aim.z }); w.step(); drain(); if (bot) { aim.x = w.gs.aimX; aim.z = w.gs.aimZ; } view.update({ ...rig, gun: s.view === 'gun', x: s.view === 'gun' ? aim.x : rig.x, z: s.view === 'gun' ? aim.z : rig.z }, 1, DT); } acc = 0; if (!draw) return; hud?.refresh(); tick(0.0001, 16); },
  load(sim: number): void { warm = 9; for (let i = 0; i < 200; i++) scale(sim, 1 / 30); },
};
(window as unknown as { gs: typeof api }).gs = api;
if (!manual) requestAnimationFrame(loop); else tick(DT, 16);
