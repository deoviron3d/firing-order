export interface Ptr { id: number; x: number; y: number; sx: number; sy: number; t: number; touch: boolean; btn: number; moved: boolean; box: boolean }
export interface InputActs {
  tap(x: number, y: number, right: boolean, add: boolean): void; drag(dx: number, dy: number, p: Ptr): void; pinch(k: number, rot: number): void; wheel(d: number): void;
  hover(x: number, y: number): void; box(x0: number, y0: number, x1: number, y1: number, done: boolean): void; press(on: boolean): void; key(k: string, down: boolean, e: KeyboardEvent): void;
}
/** Pointer and key events to intents. Mouse and touch share one path. */
export class Input {
  readonly keys = new Set<string>(); private p = new Map<number, Ptr>(); private pd = 0; private pa = 0; mx = -1; my = -1;
  constructor(c: HTMLElement, a: InputActs, gun: () => boolean) {
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('pointerdown', (e) => {
      e.preventDefault(); try { c.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
      const q: Ptr = { id: e.pointerId, x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t: performance.now(), touch: e.pointerType === 'touch', btn: e.button, moved: false, box: false }; this.p.set(e.pointerId, q);
      if (this.p.size === 2) { const [m, n] = [...this.p.values()]; this.pd = Math.hypot(m!.x - n!.x, m!.y - n!.y); this.pa = Math.atan2(n!.y - m!.y, n!.x - m!.x); }
      if (gun() && !q.touch && e.button === 0) a.press(true);
    });
    c.addEventListener('pointermove', (e) => {
      this.mx = e.clientX; this.my = e.clientY; const q = this.p.get(e.pointerId); if (!q) { if (e.pointerType !== 'touch') a.hover(e.clientX, e.clientY); return; }
      const dx = e.clientX - q.x, dy = e.clientY - q.y; q.x = e.clientX; q.y = e.clientY; if (Math.hypot(q.x - q.sx, q.y - q.sy) > (q.touch ? 9 : 4)) { if (!q.moved && !gun() && ((q.touch && performance.now() - q.t > 380) || (!q.touch && q.btn === 0))) q.box = true; q.moved = true; }
      if (this.p.size === 2) { const [m, n] = [...this.p.values()]; const d = Math.hypot(m!.x - n!.x, m!.y - n!.y), g = Math.atan2(n!.y - m!.y, n!.x - m!.x); let r = g - this.pa; if (r > Math.PI) r -= 6.283; if (r < -Math.PI) r += 6.283; m!.box = n!.box = false; m!.moved = n!.moved = true; a.pinch(this.pd / Math.max(20, d), r); this.pd = d; this.pa = g; a.drag(dx / 2, dy / 2, q); return; }
      if (gun() && !q.touch) { a.hover(q.x, q.y); return; }
      if (q.box) a.box(q.sx, q.sy, q.x, q.y, false); else if (q.moved) a.drag(dx, dy, q);
    });
    const up = (e: PointerEvent): void => { const q = this.p.get(e.pointerId); if (!q) return; this.p.delete(e.pointerId); if (gun() && !q.touch && q.btn === 0) a.press(false); if (q.box) a.box(q.sx, q.sy, q.x, q.y, true); else if (!q.moved && e.type === 'pointerup') a.tap(q.x, q.y, q.btn === 2, e.shiftKey); };
    c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
    c.addEventListener('wheel', (e) => { e.preventDefault(); a.wheel(e.deltaY); }, { passive: false });
    addEventListener('keydown', (e) => { if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return; if (e.code === 'Tab' || e.code === 'Space') e.preventDefault(); if (!e.repeat) { this.keys.add(e.code); a.key(e.code, true, e); } });
    addEventListener('keyup', (e) => { this.keys.delete(e.code); a.key(e.code, false, e); }); addEventListener('blur', () => { this.keys.clear(); this.p.clear(); a.press(false); });
    for (const k of ['gesturestart', 'touchmove'] as const) document.addEventListener(k, (e) => { if (!(e.target instanceof Element && e.target.closest('.full,.atmo'))) e.preventDefault(); }, { passive: false });
  }
}
