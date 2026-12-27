import { AA, DT, ENEMY, SHELLS } from './data';
import { fire } from './ballistics';
import { type Squad, type World } from './world';

function damage(w: World, d: number, big: boolean): void {
  const g = w.gs; if (g.away > 0 || w.over) return;
  g.hull -= d; w.emit('hull', big ? 'big' : '', g.x, g.y, g.z, d);
  if (big) { const q = g.guns[w.rng.int(3)]!; q.off = 15; w.radio('We are hit! Gun is down!', 3); }
  if (g.hull <= 0) { g.hull = 0; w.end('lose', 'The gunship was shot down'); }
}

export function stepAA(w: World): void {
  const g = w.gs; g.lock = 0; g.lockKind = '';
  for (const s of w.squads) {
    if (s.dead || s.side !== ENEMY || (s.kind !== 'zu' && s.kind !== 'manpads' && s.kind !== 'sam')) continue;
    const a = AA[s.kind], d = Math.hypot(g.x - s.x, g.z - s.z);
    if (g.away > 0 || d > a.reach || s.supp > 65 || s.rout) { s.warnT = Math.max(s.warnT < 0 ? s.warnT : 0, s.warnT - DT); if (s.warnT < 0) s.warnT = Math.min(0, s.warnT + DT); continue; }
    s.warnT += DT;
    const m = s.m.find((q) => q.alive); if (!m) continue;
    if (s.warnT > 0) { const ang = Math.atan2(g.x - m.x, g.z - m.z); if (s.kind !== 'manpads') m.aim = ang; }
    if (s.warnT > 0 && s.kind !== 'zu') { const k = s.warnT / a.warn; if (k > g.lock) { g.lock = Math.min(1, k); g.lockKind = s.kind; } if (s.warnT < DT * 1.5) { w.emit('warn', s.kind, m.x, m.y, m.z); w.radio(s.kind === 'sam' ? 'Radar lock! Kill that SAM or break range!' : 'Missile team tracking us!', 2); s.seen[0] = w.tick + 60; } }
    if (s.kind === 'zu') { zu(w, s, m.x, m.y + 2, m.z, d); continue; }
    if (s.warnT < a.warn) continue;
    s.warnT = -AA[s.kind].rest; s.seen[0] = w.tick + 240; m.fireT = w.time;
    for (const q of w.missiles) if (!q.on) {
      q.on = true; q.kind = s.kind; q.src = s.id; q.x = q.px = m.x; q.y = q.py = m.y + 2; q.z = q.pz = m.z; q.vx = 0; q.vy = 60; q.vz = 0; q.t = 0; q.decoy = false;
      w.emit('missile', s.kind, m.x, m.y + 2, m.z); w.radio(s.kind === 'sam' ? 'SAM launch! SAM launch!' : 'Missile, missile! Flares!', 3); break;
    }
  }
  for (const q of w.missiles) {
    if (!q.on) continue;
    q.t += DT; q.px = q.x; q.py = q.y; q.pz = q.z;
    const spd = Math.min(q.t * 260, AA[q.kind].speed), dx = g.x - q.x, dy = g.y - q.y, dz = g.z - q.z, d = Math.hypot(dx, dy, dz);
    if (!q.decoy) {
      if (q.kind === 'manpads' && w.time - g.flareT < 1.4 && d > 90 && d < 420) { q.decoy = true; w.radio('Missile defeated.', 2); }
      if (q.kind === 'sam') { const s = w.squad(q.src); if (!s || s.dead || Math.hypot(g.x - s.x, g.z - s.z) > AA.sam.reach * 1.1) { q.decoy = true; w.radio('SAM lost guidance.', 2); } }
      if (g.away > 0) q.decoy = true;
    }
    const k = q.decoy ? 0 : 0.12, l = Math.hypot(q.vx, q.vy, q.vz) + 0.01;
    let ux = q.vx / l + (dx / d) * k, uy = q.vy / l + (dy / d) * k - (q.decoy ? 0.012 : 0), uz = q.vz / l + (dz / d) * k;
    const n = Math.hypot(ux, uy, uz); ux /= n; uy /= n; uz /= n;
    q.vx = ux * spd; q.vy = uy * spd; q.vz = uz * spd; q.x += q.vx * DT; q.y += q.vy * DT; q.z += q.vz * DT;
    if (!q.decoy && d < spd * DT + 6) { q.on = false; w.emit('boom', 'aa', q.x, q.y, q.z, 8, 1); damage(w, AA[q.kind].dmg, true); }
    else if (q.t > 9 || q.y < 0) { q.on = false; w.emit('boom', 'aa', q.x, q.y, q.z, 8, 1); }
  }
}

function zu(w: World, s: Squad, x: number, y: number, z: number, d: number): void {
  const a = AA.zu, g = w.gs;
  if (s.warnT < a.warn) return;
  if (s.warnT > a.warn + a.burst) { s.warnT = -a.rest; return; }
  s.seen[0] = w.tick;
  if (w.tick % 4) return;
  const v = SHELLS.aa.speed, l = Math.hypot(d, g.y - y), t = l / v, r = w.rng;
  const dx = g.x + g.vx * t - x + r.gauss() * 16, dy = g.y - y + 0.5 * 9.81 * t * t + r.gauss() * 12, dz = g.z + g.vz * t - z + r.gauss() * 16, n = Math.hypot(dx, dy, dz);
  fire(w, 'aa', ENEMY, false, x, y, z, (dx / n) * v, (dy / n) * v, (dz / n) * v); s.m[0]!.fireT = w.time;
  w.emit('shell', 'aa', x, y, z, 1);
  if (r.next() < 0.055) damage(w, a.dmg * r.range(1, 2.4), false);
}
