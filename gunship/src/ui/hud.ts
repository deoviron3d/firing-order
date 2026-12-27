import { ECON, FUEL, GUNS, STRUCTS, type StructKind, UNITS, type UnitKind } from '../sim/data';
import { canBuy } from '../sim/economy';
import { type OrderKind, type World } from '../sim/world';
import { type View, type Rig } from '../render/view';

export type Tool = '' | OrderKind | 'arty' | 'drop' | 'orbit' | StructKind;
export interface HudState { view: 'cmd' | 'gun'; mode: number; sel: Set<number>; tool: Tool; shop: boolean; perf: boolean; paused: boolean; dir: number }
export interface HudActs { order(k: OrderKind): void; tool(t: Tool): void; view(): void; mode(): void; gun(i: number): void; flare(): void; trigger(on: boolean): void; menu(): void; auto(): void; buy(k: UnitKind): void; all(): void; map(x: number, z: number, orbit: boolean): void }

const el = <K extends keyof HTMLElementTagNameMap>(t: K, id = '', html = ''): HTMLElementTagNameMap[K] => { const e = document.createElement(t); if (id) e.id = id; e.innerHTML = html; if (t !== 'button' && id) e.classList.add('abs'); if (t === 'button') (e as HTMLButtonElement).type = 'button'; return e; };
const MODES = ['COLOR', 'NIGHT', 'WHOT', 'BHOT', 'FUSION'];
const set = (e: HTMLElement, s: string): void => { if (e.dataset.v !== s) { e.dataset.v = s; e.innerHTML = s; } };
const P = { x: 0, y: 0 };

/** DOM panels plus one canvas for symbology. DOM text only changes when its value does. */
export class Hud {
  readonly root = el('div'); readonly map = el('canvas'); private mc: CanvasRenderingContext2D; private o: CanvasRenderingContext2D;
  private obj = el('div', 'obj'); private log = el('div', 'log'); private warn = el('div', 'warn'); private orders = el('div', 'orders'); private side = el('div', 'side'); private shop = el('div', 'shop'); private info = el('div', 'info'); private guns = el('div', 'guns'); private fire = el('button', 'fire', 'FIRE'); private gbtn = el('div', 'gbtn'); private perf = el('div', 'perf'); readonly marq = el('div', 'marq');
  private gb: HTMLButtonElement[] = []; private ob: Partial<Record<string, HTMLButtonElement>> = {}; private sb: Record<string, HTMLButtonElement> = {}; private mb: HTMLButtonElement; private fb: HTMLButtonElement; private ab: HTMLButtonElement; private lines: { e: HTMLElement; t: number }[] = []; private mt = 1; private dpr = 1; private W = 1; private H = 1; private toast = 0; private toastS = '';
  constructor(ui: HTMLElement, private ov: HTMLCanvasElement, private s: HudState, a: HudActs, private econ: boolean) {
    ui.append(this.root); this.o = ov.getContext('2d')!; this.map.id = 'map'; this.map.width = this.map.height = 264; this.mc = this.map.getContext('2d')!;
    this.obj.innerHTML = '<b></b><span></span><div id="res"></div>';
    const top = el('div', 'top'), B = (html: string, f: () => void, p: HTMLElement): HTMLButtonElement => { const b = el('button', '', html); b.onclick = () => { f(); b.blur(); }; p.append(b); return b; };
    B('Menu', a.menu, top);
    const key = (k: string): string => `<small class="key">${k}</small>`;
    for (const [k, n, h] of [['move', 'Move', '1'], ['attack', 'Attack', '2'], ['hold', 'Hold', '3'], ['suppress', 'Suppress', '4'], ['retreat', 'Retreat', '5']] as const) this.ob[k] = B(n + key(h), () => a.order(k), this.orders);
    B(`All${key('G')}`, a.all, this.orders);
    this.ab = B('Auto', a.auto, this.side); if (econ) B('Build', () => a.tool(''), this.side).dataset.shop = '1'; this.ob.orbit = B('Orbit here', () => a.tool('orbit'), this.side); B(`Guns${key('Tab')}`, a.view, this.side);
    const H = (t: string): void => { this.shop.append(el('h4', '', t)); };
    H('Units'); for (const k of ['rifle', 'mg', 'at', 'eng', 'truck', 'apc', 'tank', 'mortar'] as UnitKind[]) this.sb[k] = B(`${UNITS[k].name}<small>${UNITS[k].cost}</small>`, () => a.buy(k), this.shop);
    H('Structures'); for (const k of ['barracks', 'motor', 'mortarpit', 'sandbag', 'trench'] as StructKind[]) this.sb[k] = B(`${STRUCTS[k].name}<small>${STRUCTS[k].cost}</small>`, () => a.tool(k), this.shop);
    H('Command points'); this.sb.arty = B(`Artillery<small>${ECON.artyCost} CP</small>`, () => a.tool('arty'), this.shop); this.sb.drop = B(`Rifle drop<small>${ECON.dropCost} CP</small>`, () => a.tool('drop'), this.shop);
    GUNS.forEach((g, i) => { const b = B(`<b>${g.name}</b><small></small><i></i>`, () => a.gun(i), this.guns); this.gb.push(b); });
    B(`Command`, a.view, this.gbtn); this.mb = B('', a.mode, this.gbtn); this.fb = B('', a.flare, this.gbtn);
    this.fire.addEventListener('pointerdown', (e) => { e.preventDefault(); try { this.fire.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ } a.trigger(true); }); for (const k of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) this.fire.addEventListener(k, () => a.trigger(false));
    let drag = false; const mp = (e: PointerEvent): void => { const r = this.map.getBoundingClientRect(); a.map(((e.clientX - r.left) / r.width) * 512, ((e.clientY - r.top) / r.height) * 512, e.button === 2 || e.shiftKey); };
    this.map.addEventListener('pointerdown', (e) => { drag = true; this.map.setPointerCapture(e.pointerId); mp(e); }); this.map.addEventListener('pointermove', (e) => { if (drag) mp(e); }); this.map.addEventListener('pointerup', () => { drag = false; });
    this.marq.hidden = true; this.root.append(this.map, this.obj, top, this.log, this.warn, this.orders, this.side, this.shop, this.info, this.guns, this.fire, this.gbtn, this.perf, this.marq);
  }
  resize(w: number, h: number, dpr: number): void { this.W = w; this.H = h; this.dpr = Math.min(2, dpr); this.ov.width = Math.round(w * this.dpr); this.ov.height = Math.round(h * this.dpr); }
  radio(s: string, pri: number): void {
    const e = el('p', '', ''); e.className = `p${pri}`; e.textContent = s; this.log.append(e); this.lines.push({ e, t: 0 }); while (this.lines.length > (this.H < 430 ? 4 : 6)) this.lines.shift()!.e.remove();
  }
  /** Redraw the minimap on the next update. */
  refresh(): void { this.mt = 1; }
  say(s: string): void { this.toast = 2.2; this.toastS = s; }

  update(w: World, v: View, rig: Rig, dt: number, fps: string): void {
    const s = this.s, g = w.gs, gun = s.view === 'gun', m = w.mission;
    for (let i = this.lines.length - 1; i >= 0; i--) { const l = this.lines[i]!; l.t += dt; if (l.t > 6) l.e.style.opacity = '0'; if (l.t > 6.8) { l.e.remove(); this.lines.splice(i, 1); } }
    const [b, d, r] = this.obj.children as unknown as HTMLElement[]; if (m) { set(b!, m.objective); set(d!, m.detail); }
    const sd = w.sides[0]; set(r!, this.econ ? `Supply ${sd.supply | 0} <span>+${sd.income.toFixed(1)}/s</span>  CP ${sd.cp | 0}` : '');
    this.orders.hidden = gun || !s.sel.size; this.side.hidden = gun; this.shop.hidden = gun || !s.shop; this.guns.hidden = this.fire.hidden = this.gbtn.hidden = !gun; this.perf.hidden = !s.perf; if (s.perf) set(this.perf, fps);
    for (const k in this.ob) this.ob[k]!.classList.toggle('on', s.tool === k); this.ab.classList.toggle('on', sd.auto); set(this.ab, `Auto ${sd.auto ? 'on' : 'off'}`);
    if (!this.shop.hidden && w.tick % 6 === 0) for (const k in this.sb) { const u = this.sb[k]!; if (k in UNITS) { const why = canBuy(w, 0, k as UnitKind); u.disabled = why !== ''; u.title = why; } else if (k === 'arty') u.disabled = sd.cp < ECON.artyCost; else if (k === 'drop') u.disabled = sd.cp < ECON.dropCost; else u.disabled = sd.supply < STRUCTS[k as StructKind].cost; u.classList.toggle('on', s.tool === k); }
    this.toast -= dt; let inf = this.toast > 0 ? this.toastS : '';
    if (!inf && !gun) { if (s.tool) inf = s.tool === 'arty' ? 'Tap a target for artillery' : s.tool === 'drop' ? 'Tap a landing point' : s.tool === 'orbit' ? 'Tap the new orbit centre' : s.tool in STRUCTS ? `Tap to place ${STRUCTS[s.tool as StructKind].name.toLowerCase()}` : `Tap ground to ${s.tool}`; else if (s.sel.size === 1) { const q = w.squad([...s.sel][0]!); if (q) inf = `${q.def.name} ${q.id}  ${q.n}/${q.def.n}  morale ${q.morale | 0}  ${q.rout ? 'routing' : q.supp > 80 ? 'pinned' : q.supp > 50 ? 'suppressed' : q.order}`; } else if (s.sel.size) inf = `${s.sel.size} squads selected`; else if (sd.queue[0]) inf = `${UNITS[sd.queue[0].kind].name} in ${Math.ceil(sd.queue[0].t)} s`; }
    set(this.info, inf); this.info.hidden = !inf;
    if (gun) {
      GUNS.forEach((q, i) => { const n = g.guns[i]!, u = this.gb[i]!, rl = n.reload > 0; u.classList.toggle('on', g.gun === i); set(u.children[1] as HTMLElement, n.off > 0 ? `down ${Math.ceil(n.off)}` : rl ? `load ${n.reload.toFixed(0)}` : n.heat >= 0.95 ? 'hot' : `${n.ammo}/${q.mag}`); (u.children[2] as HTMLElement).style.transform = `scaleX(${rl ? (1 - n.reload / q.reload).toFixed(2) : (n.ammo / q.mag).toFixed(2)})`; });
      set(this.mb, MODES[s.mode]! + '<small class="key">T</small>'); set(this.fb, `Flares ${g.flares}<small class="key">F</small>`); this.fb.disabled = g.flares < 1; this.fire.classList.toggle('hold', g.held || g.danger); set(this.fire, g.held ? 'CONFIRM' : 'FIRE');
    }
    const mis = w.missiles.find((q) => q.on && !q.decoy); let ws = '', am = false;
    if (g.away > 0) { ws = `OFF STATION ${Math.ceil(g.away)}`; am = true; } else if (mis) ws = mis.kind === 'sam' ? 'SAM INBOUND: KILL THE SITE' : 'MISSILE: FLARES'; else if (g.lock > 0.05 && g.lockKind !== 'zu') { ws = g.lockKind === 'sam' ? 'RADAR LOCK' : 'MISSILE TEAM TRACKING'; am = true; } else if (gun && g.held) ws = 'DANGER CLOSE: FIRE AGAIN'; else if (gun && g.danger) { ws = 'DANGER CLOSE'; am = true; }
    set(this.warn, ws); this.warn.classList.toggle('amber', am);
    this.overlay(w, v, rig, gun); this.mt += dt; if (this.mt > 0.16) { this.mt = 0; this.minimap(w, v, rig, gun); }
  }
  private overlay(w: World, v: View, rig: Rig, gun: boolean): void {
    const c = this.o; c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); c.clearRect(0, 0, this.W, this.H); c.font = '11px ui-monospace,Menlo,Consolas,monospace'; c.textBaseline = 'middle';
    if (gun) this.reticle(c, w, v, rig); else this.markers(c, w, v);
  }
  private reticle(c: CanvasRenderingContext2D, w: World, v: View, rig: Rig): void {
    const g = w.gs, x = this.W / 2, y = this.H / 2, k = Math.min(this.W, this.H), ink = rig.mode === 1 ? '#b9ffbf' : rig.mode === 3 ? '#0a0d0c' : '#eef3ec', L = (...p: number[]): void => { c.beginPath(); for (let i = 0; i < p.length; i += 4) { c.moveTo(p[i]!, p[i + 1]!); c.lineTo(p[i + 2]!, p[i + 3]!); } c.stroke(); };
    c.strokeStyle = c.fillStyle = ink; c.lineWidth = 1.5; c.shadowColor = rig.mode === 3 ? '#fff8' : '#000a'; c.shadowBlur = 2;
    const a = g.gun === 2 ? k * 0.2 : g.gun === 1 ? k * 0.12 : k * 0.07, b = a * 0.35;
    if (g.gun === 0) { L(x - a, y, x - b, y, x + b, y, x + a, y, x, y - a, x, y - b, x, y + b, x, y + a); c.fillRect(x - 1, y - 1, 2, 2); }
    else if (g.gun === 1) { c.strokeRect(x - a, y - a * 0.72, a * 2, a * 1.44); L(x - a * 1.7, y, x - a, y, x + a, y, x + a * 1.7, y, x, y - a * 1.3, x, y - a * 0.72, x, y + a * 0.72, x, y + a * 1.3, x - 5, y, x + 5, y, x, y - 5, x, y + 5); }
    else { for (const [i, j] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) L(x + i * a, y + j * a * 0.75, x + i * (a - b), y + j * a * 0.75, x + i * a, y + j * a * 0.75, x + i * a, y + j * (a * 0.75 - b)); L(x - a * 1.9, y, x - b, y, x + b, y, x + a * 1.9, y, x, y - a * 1.05, x, y - b, x, y + b, x, y + a * 1.05); for (let i = 1; i < 4; i++) L(x - b - i * a * 0.35, y - 4, x - b - i * a * 0.35, y + 4, x + b + i * a * 0.35, y - 4, x + b + i * a * 0.35, y + 4); }
    // Predicted impact.
    if (v.project(g.pipX, g.pipY, g.pipZ, P)) { c.strokeStyle = g.danger ? '#ff6a4a' : ink; c.beginPath(); c.arc(P.x, P.y, 6, 0, 6.29); c.moveTo(P.x, P.y - 10); c.lineTo(P.x, P.y - 6); c.moveTo(P.x, P.y + 6); c.lineTo(P.x, P.y + 10); c.stroke(); if (P.y > y + 2) { c.globalAlpha = 0.4; L(x, y, P.x, P.y - 6); c.globalAlpha = 1; } c.fillStyle = c.strokeStyle; c.fillText(`${g.pipT.toFixed(1)}s`, P.x + 13, P.y); c.fillStyle = ink; }
    const rx = this.W * 0.5 - Math.min(230, this.W * 0.32), hd = ((-g.a * 57.2958 + 720) % 360) | 0, rows = [`ALT ${(380 * 3.281) | 0} FT`, `HDG ${String(hd).padStart(3, '0')}`, `RNG ${Math.hypot(g.x - g.pipX, g.y - g.pipY, g.z - g.pipZ) | 0} M`]; c.textAlign = 'right';
    if (this.W > 760) rows.forEach((r, i) => c.fillText(r, rx, y + 60 + i * 15)); c.textAlign = 'left';
    const f = Math.max(0, g.fuel), lx = this.W * 0.5 + Math.min(230, this.W * 0.32), low = f < 60, bar = (yy: number, n: string, q: number, bad: boolean): void => { c.fillStyle = c.strokeStyle = bad ? '#ff6a4a' : ink; c.fillText(n, lx, yy); c.strokeRect(lx + 38, yy - 4, 54, 7); c.fillRect(lx + 38, yy - 4, 54 * q, 7); };
    if (this.W > 760) { bar(y - 66, 'FUEL', f / FUEL, low); bar(y - 50, 'HULL', g.hull / 100, g.hull < 35); }
    c.shadowBlur = 0;
  }
  private markers(c: CanvasRenderingContext2D, w: World, v: View): void {
    const s = this.s; c.textAlign = 'center';
    for (const p of w.points) if (v.project(p.x, w.t.height(p.x, p.z) + 10, p.z, P) && this.on(P.x, P.y)) { c.fillStyle = p.contested ? '#ffb13d' : p.owner === 0 ? '#86c5e6' : p.owner === 1 ? '#ef8a5f' : '#c9cfc6'; c.fillText(p.name, P.x, P.y - 8); if (Math.abs(p.prog) < 1 && p.prog) { c.fillRect(P.x - 18, P.y, 36 * Math.abs(p.prog), 3); c.strokeStyle = c.fillStyle; c.lineWidth = 1; c.strokeRect(P.x - 18, P.y, 36, 3); } }
    for (const q of w.sites) if (!q.done && q.side === 0 && v.project(q.x, w.t.height(q.x, q.z) + 4, q.z, P)) { c.strokeStyle = c.fillStyle = '#ffb13d'; c.lineWidth = 1; c.strokeRect(P.x - 16, P.y, 32, 4); c.fillRect(P.x - 16, P.y, 32 * q.prog, 4); }
    for (const b of w.barrages) if (v.project(b.x, w.t.height(b.x, b.z), b.z, P)) { c.strokeStyle = b.side ? '#ff6a4a' : '#ffb13d'; c.lineWidth = 2; c.beginPath(); c.ellipse(P.x, P.y, 26, 20, 0, 0, 6.29); c.stroke(); }
    this.used.length = 0;
    for (const q of w.squads) {
      if (q.dead || q.side === 2 || !w.knows(0, q)) continue;
      if (!v.project(q.x, q.y + (q.garrison >= 0 ? 12 : q.def.vehicle ? 4.6 : 3.9), q.z, P) || !this.on(P.x, P.y)) continue;
      const me = q.side === 0, x = Math.round(P.x), y = this.stack(x, Math.round(P.y - 10)), sel = s.sel.has(q.id), f = q.def.vehicle ? q.m[0]!.hp / q.def.hp : q.n / q.def.n; c.globalAlpha = 0.94;
      c.fillStyle = me ? (sel ? '#dff2ff' : '#6fb4d8') : '#e07a4c'; c.beginPath(); if (me) c.rect(x - 9, y - 7, 18, 14); else { c.moveTo(x, y - 10); c.lineTo(x + 11, y); c.lineTo(x, y + 10); c.lineTo(x - 11, y); } c.fill();
      c.fillStyle = '#0b0e0e'; c.font = '700 10px ui-monospace,Menlo,Consolas,monospace'; c.fillText(q.def.icon, x, y + 0.5);
      c.fillStyle = '#0b0e0eb0'; c.fillRect(x - 10, y + 11, 20, 3); c.fillStyle = q.supp > 50 ? '#ffb13d' : me ? '#dff2ff' : '#ffcdb8'; c.fillRect(x - 10, y + 11, 20 * f, 3); if (q.rout) { c.fillStyle = '#ff6a4a'; c.fillText('!', x + 15, y); }
      if (sel) { c.strokeStyle = '#dff2ff'; c.lineWidth = 1.5; c.strokeRect(x - 13, y - 11, 26, 28); if (q.pi < q.path.length) { c.globalAlpha = 0.55; c.lineWidth = 1; c.beginPath(); if (v.project(q.x, q.y, q.z, P)) c.moveTo(P.x, P.y); for (let i = q.pi; i < q.path.length; i += 2) if (v.project(q.path[i]!, w.t.height(q.path[i]!, q.path[i + 1]!), q.path[i + 1]!, P)) c.lineTo(P.x, P.y); c.stroke(); } }
      c.globalAlpha = 1; c.font = '11px ui-monospace,Menlo,Consolas,monospace';
    }
    c.textAlign = 'left';
  }
  private used: number[] = [];
  /** Nudge a marker up until it clears earlier ones. */
  private stack(x: number, y: number): number {
    const u = this.used; for (let i = 0; i < u.length; i += 2) if (Math.abs(u[i]! - x) < 21 && Math.abs(u[i + 1]! - y) < 23) { y = u[i + 1]! - 24; i = -2; if (y < -200) break; }
    u.push(x, y); return y;
  }
  private on(x: number, y: number): boolean { return x > -20 && y > -20 && x < this.W + 20 && y < this.H + 20; }
  private minimap(w: World, v: View, rig: Rig, gun: boolean): void {
    const c = this.mc, k = 264 / 512, V = w.visT[0], E = w.explored[0]; c.setTransform(1, 0, 0, 1, 0, 0); c.imageSmoothingEnabled = true; c.drawImage(v.ground.canvas, 0, 0, 264, 264);
    const q = 264 / 64; if (w.opts.fog) for (let j = 0; j < 64; j++) for (let i = 0; i < 64; ) { const f = (n: number): number => (w.tick - V[n]! < 45 ? 0 : E[n] ? 1 : 2), z = f(j * 64 + i); let e = i + 1; while (e < 64 && f(j * 64 + e) === z) e++; if (z) { c.fillStyle = z === 1 ? '#0709098c' : '#070909d9'; c.fillRect(i * q, j * q, (e - i) * q, q + 0.5); } i = e; }
    for (const p of w.points) { c.fillStyle = p.owner === 0 ? '#86c5e6' : p.owner === 1 ? '#ef8a5f' : '#c9cfc6'; c.strokeStyle = '#0b0e0e'; c.lineWidth = 2; c.beginPath(); c.arc(p.x * k, p.z * k, 7, 0, 6.29); c.fill(); c.stroke(); }
    for (const s of w.squads) { if (s.dead || !w.knows(0, s)) continue; const n = s.def.vehicle ? 8 : 6; c.fillStyle = s.side === 0 ? '#a9ddf7' : s.side === 1 ? '#ff7a4a' : '#e8e2c4'; c.fillRect(s.x * k - n / 2, s.z * k - n / 2, n, n); if (s.side === 1 && (s.kind === 'sam' || s.kind === 'zu' || s.kind === 'manpads')) { c.strokeStyle = '#ff6a4a88'; c.lineWidth = 1.5; c.beginPath(); c.arc(s.x * k, s.z * k, 12, 0, 6.29); c.stroke(); } }
    c.lineWidth = 2; const g = w.gs;
    if (gun) { c.strokeStyle = '#fff'; c.beginPath(); c.arc(rig.x * k, rig.z * k, 9, 0, 6.29); c.stroke(); } else { c.strokeStyle = '#ffffffb0'; c.beginPath(); let n = 0; for (const [sx, sy] of [[0, 0], [1, 0], [1, 1], [0, 1]]) { const o = { x: 0, z: 0 }; v.pick(sx! * this.W, sy! * this.H, o); if (n++) c.lineTo(o.x * k, o.z * k); else c.moveTo(o.x * k, o.z * k); } c.closePath(); c.stroke(); }
    // Aircraft: an arrow on the rim, since the orbit runs outside the map.
    if (g.away <= 0) { const dx = g.x - 256, dz = g.z - 256, m = Math.max(Math.abs(dx), Math.abs(dz)) / 244, px = (256 + dx / Math.max(1, m)) * k, pz = (256 + dz / Math.max(1, m)) * k; c.save(); c.translate(px, pz); c.rotate(Math.atan2(g.vz, g.vx)); c.fillStyle = '#fff'; c.beginPath(); c.moveTo(11, 0); c.lineTo(-7, 7); c.lineTo(-3, 0); c.lineTo(-7, -7); c.fill(); c.restore(); }
  }
  dispose(): void { this.root.remove(); this.o.setTransform(1, 0, 0, 1, 0, 0); this.o.clearRect(0, 0, this.ov.width, this.ov.height); }
}
