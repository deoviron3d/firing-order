import { CIV, VIS, VISC } from './data';
import { type World } from './world';

/** Line of sight between two raised points. Smoke adds up along the ray. */
export function los(w: World, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, skip = 3): boolean {
  const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0, d = Math.hypot(dx, dz), n = Math.ceil(d / 3), t = w.t;
  let fog = 0;
  for (let i = 1; i < n; i++) {
    const k = i / n, x = x0 + dx * k, y = y0 + dy * k, z = z0 + dz * k;
    if (d * k > skip && d * (1 - k) > skip && t.solid(x, y, z)) return false;
    const c = Math.floor(z / VISC) * VIS + Math.floor(x / VISC);
    fog += w.smokeG[c]! * 3;
    if (fog > 9) return false;
  }
  return true;
}

function reveal(w: World, side: 0 | 1, x: number, y: number, z: number, r: number, ray: boolean): void {
  const i0 = Math.max(0, Math.floor((x - r) / VISC)), i1 = Math.min(VIS - 1, Math.floor((x + r) / VISC));
  const j0 = Math.max(0, Math.floor((z - r) / VISC)), j1 = Math.min(VIS - 1, Math.floor((z + r) / VISC));
  const vt = w.visT[side], ex = w.explored[side];
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const cx = (i + 0.5) * VISC, cz = (j + 0.5) * VISC, d = Math.hypot(cx - x, cz - z);
    if (d > r) continue;
    const c = j * VIS + i;
    if (w.tick - vt[c]! < 6) continue;
    if (!ray || d < 14 || los(w, x, y + 2.2, z, cx, w.t.height(cx, cz) + 2, cz, 6)) { vt[c] = w.tick; ex[c] = 1; }
  }
}

export function stepVision(w: World): void {
  const T = w.tick;
  for (const s of w.squads) {
    if (s.dead || s.side === CIV || (T + s.id * 3) % 20) continue;
    const r = s.def.sight * (s.garrison >= 0 ? 1.15 : 1);
    reveal(w, s.side as 0 | 1, s.x, s.y + (s.garrison >= 0 ? 3 : 0), s.z, r, true);
    for (const e of w.squads) {
      if (e.dead || e.side === s.side) continue;
      const d = Math.hypot(e.x - s.x, e.z - s.z), hide = e.garrison >= 0 && w.time - e.contactT > 4 ? 0.45 : e.supp < 5 && w.time - e.contactT > 6 && e.order === 'hold' ? 0.75 : 1;
      if (d < r * hide && los(w, s.x, s.y + 2.2, s.z, e.x, e.y + 1.8, e.z, 6)) e.seen[s.side] = T;
    }
  }
  if (T % 10 === 0) for (const b of w.sites) if (b.done && b.b >= 0 && !w.t.buildings[b.b]!.dead) reveal(w, b.side as 0 | 1, b.x, w.t.height(b.x, b.z) + 5, b.z, 70, false);
  const g = w.gs;
  if (w.opts.gunship && g.away <= 0 && T % 5 === 0) {
    reveal(w, 0, g.aimX, 0, g.aimZ, 44, false);
    for (const e of w.squads) if (!e.dead && e.side !== 0 && Math.hypot(e.x - g.aimX, e.z - g.aimZ) < 48) e.seen[0] = T;
  }
}
