import { type Atmos, CONTROLS, parseAtmos, PRESETS } from '../render/atmos';
import { type Rig } from '../render/view';
import { clamp } from '../sim/rng';

export interface EditorHost { readonly atm: Atmos; readonly rig: Rig; set(a: Partial<Atmos>): void; blast(): void; pause(): boolean; mode(): string; inUse(): boolean; use(on: boolean): void; close(): void }
const show = (k: keyof Atmos, v: number): string => (k === 'hour' ? `${String(Math.floor(v) % 24).padStart(2, '0')}:${String(Math.floor((v % 1) * 60)).padStart(2, '0')}` : v.toFixed(Math.abs(v) < 10 ? 2 : 0));

/** Atmosphere editor: presets, sliders and JSON files over a live battle. */
export class Editor {
  readonly el = document.createElement('div'); private pad = document.createElement('div'); private rows = new Map<keyof Atmos, [HTMLInputElement, HTMLOutputElement]>(); private msg: HTMLElement; private p = new Map<number, { x: number; y: number }>();
  constructor(root: HTMLElement, private h: EditorHost) {
    this.pad.className = 'pad'; this.el.className = 'atmo';
    this.el.innerHTML = `<div class="top"><b>Atmosphere</b><button data-e="hide">Hide</button><button data-e="close">Close</button></div><div class="body"><div class="ps">${Object.keys(PRESETS).map((n) => `<button data-p="${n}">${n}</button>`).join('')}</div>
<div class="ps"><button data-e="blast">Explosion</button><button data-e="mode">View: color</button><button data-e="pause">Pause</button></div>
${Object.entries(CONTROLS).map(([g, rs], i) => `<details${i ? '' : ' open'}><summary>${g}</summary>${rs.map(([k, n, lo, hi]) => `<label><span>${n}</span><output></output><input type="range" data-k="${k}" min="${lo}" max="${hi}" step="${(hi - lo) / 400}"></label>`).join('')}</details>`).join('')}
<div class="ps"><button data-e="save">Save file</button><button data-e="open">Open file</button><button data-e="use" aria-pressed="false">Use in battles</button></div><p role="status"></p><input type="file" accept=".json,application/json" hidden></div>`;
    root.append(this.pad, this.el); this.msg = this.el.querySelector('p')!;
    for (const i of this.el.querySelectorAll<HTMLInputElement>('input[data-k]')) { const k = i.dataset.k as keyof Atmos; this.rows.set(k, [i, i.parentElement!.querySelector('output')!]); i.oninput = () => { h.set({ [k]: Number(i.value) }); this.sync(); }; }
    for (const b of this.el.querySelectorAll<HTMLButtonElement>('[data-p]')) b.onclick = () => { h.set(PRESETS[b.dataset.p!]!); this.sync(); this.say(b.dataset.p!); };
    const file = this.el.querySelector<HTMLInputElement>('input[type=file]')!, on = (id: string, f: (b: HTMLButtonElement) => void): void => { const b = this.el.querySelector<HTMLButtonElement>(`[data-e="${id}"]`)!; b.onclick = () => f(b); };
    on('hide', (b) => { b.textContent = this.el.classList.toggle('shut') ? 'Show' : 'Hide'; }); on('close', () => h.close()); on('blast', () => h.blast()); on('mode', (b) => { b.textContent = `View: ${h.mode()}`; }); on('pause', (b) => { b.textContent = h.pause() ? 'Resume' : 'Pause'; });
    on('save', () => { const a = document.createElement('a'), u = URL.createObjectURL(new Blob([JSON.stringify(h.atm, null, 1)], { type: 'application/json' })); a.href = u; a.download = 'atmosphere.json'; a.click(); setTimeout(() => URL.revokeObjectURL(u), 1000); this.say('Saved atmosphere.json'); });
    on('open', () => file.click()); file.onchange = async () => { const f = file.files?.[0]; file.value = ''; if (!f) return; try { h.set(parseAtmos(await f.text())); this.sync(); this.say(`Opened ${f.name}`); } catch { this.say('That file is not an atmosphere preset'); } };
    const mark = (b: HTMLButtonElement): void => b.setAttribute('aria-pressed', String(h.inUse())); on('use', (b) => { h.use(!h.inUse()); mark(b); this.say(h.inUse() ? 'Every battle now uses this look' : 'Battles use their own look'); }); mark(this.el.querySelector<HTMLButtonElement>('[data-e="use"]')!);
    this.camera(); this.sync();
  }
  private say(t: string): void { this.msg.textContent = t; }
  /** Match the sliders to the settings; the clock moves the hour by itself. */
  sync(): void { for (const [k, [i, o]] of this.rows) { const v = this.h.atm[k]; if (document.activeElement !== i || k !== 'hour') i.value = String(v); const s = show(k, v); if (o.textContent !== s) o.textContent = s; } }
  /** Drag to look around, right-drag or two fingers to move, wheel or pinch to zoom. */
  private camera(): void {
    const c = this.pad, r = this.h.rig, zoom = (k: number): void => { r.dist = clamp(r.dist * k, 30, 460); };
    c.oncontextmenu = (e) => e.preventDefault(); c.onwheel = (e) => { e.preventDefault(); zoom(Math.exp(e.deltaY * 0.0011)); };
    c.onpointerdown = (e) => { try { c.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ } this.p.set(e.pointerId, { x: e.clientX, y: e.clientY }); };
    c.onpointermove = (e) => {
      const q = this.p.get(e.pointerId); if (!q) return; const two = this.p.size > 1, o = two ? [...this.p.entries()].find(([id]) => id !== e.pointerId)![1] : null, dx = e.clientX - q.x, dy = e.clientY - q.y, d0 = o ? Math.hypot(q.x - o.x, q.y - o.y) : 0; q.x = e.clientX; q.y = e.clientY;
      if (o) zoom(clamp(d0 / Math.max(20, Math.hypot(q.x - o.x, q.y - o.y)), 0.8, 1.25));
      if (o || e.buttons & 2) { const k = (r.dist / innerHeight) * (o ? 0.35 : 0.6), s = Math.sin(r.yaw), t = Math.cos(r.yaw); r.x = clamp(r.x - (dx * t + dy * s) * k, 0, 512); r.z = clamp(r.z + (dx * s - dy * t) * k, 0, 512); } else { r.yaw -= dx * 0.005; r.el = clamp((r.el ?? 0.93) + dy * 0.004, 0.03, 1.4); }
    };
    c.onpointerup = c.onpointercancel = (e) => { this.p.delete(e.pointerId); };
  }
  dispose(): void { this.el.remove(); this.pad.remove(); }
}
