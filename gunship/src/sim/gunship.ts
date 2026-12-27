import { DT, FLARES, FLARE_CD, FUEL, GUNS, ORBIT, PLAYER, SHELLS } from './data';
import { fire, HIT, predict } from './ballistics';
import { type World } from './world';

const V = { x: 0, y: 0, z: 0 };
/** Unit vector from the aircraft to the aim point. */
function aimDir(w: World): void {
  const g = w.gs, dx = g.aimX - g.x, dy = w.t.height(g.aimX, g.aimZ) - g.y, dz = g.aimZ - g.z, l = Math.hypot(dx, dy, dz);
  V.x = dx / l; V.y = dy / l; V.z = dz / l;
}

/** Left-hand orbit: counter-clockwise from above, guns facing in. */
export function place(w: World): void {
  const g = w.gs, k = (Math.PI * 2) / ORBIT.period;
  g.x = g.cx + Math.cos(g.a) * ORBIT.radius; g.z = g.cz - Math.sin(g.a) * ORBIT.radius; g.y = ORBIT.alt;
  g.vx = -Math.sin(g.a) * ORBIT.radius * k; g.vz = -Math.cos(g.a) * ORBIT.radius * k;
}

export function stepGunship(w: World): void {
  const g = w.gs;
  g.pa = g.a; g.a += (Math.PI * 2 * DT) / ORBIT.period;
  const cx = g.tx - g.cx, cz = g.tz - g.cz, cl = Math.hypot(cx, cz), mv = Math.min(cl, ORBIT.retask * DT);
  if (cl > 0.01) { g.cx += (cx / cl) * mv; g.cz += (cz / cl) * mv; }
  place(w);
  for (let i = 0; i < 3; i++) {
    const q = g.guns[i]!, d = GUNS[i]!;
    q.cd = Math.max(0, q.cd - DT); q.heat = Math.max(0, q.heat - DT * 0.16);
    if (q.off > 0) { q.off -= DT; if (q.off <= 0) w.radio(`${d.name} back up.`, 1); }
    if (q.reload > 0) { q.reload -= DT; if (q.reload <= 0) { q.reload = 0; q.ammo = d.mag; w.emit('reload', d.kind, 0, 0, 0); } }
    else if (q.ammo <= 0) { q.reload = d.reload; w.emit('empty', d.kind, 0, 0, 0); }
  }
  if (g.flares < FLARES) { g.flareCd += DT; if (g.flareCd >= FLARE_CD) { g.flareCd = 0; g.flares++; } } else g.flareCd = 0;
  if (g.away > 0) {
    g.away -= DT; g.trigger = false;
    if (g.away <= 0) { g.away = 0; g.fuel = FUEL; g.hull = Math.min(100, g.hull + 40); w.radio('Gunship back on station.', 2); }
    return;
  }
  const f = g.fuel; g.fuel -= DT;
  if (f > 60 && g.fuel <= 60) w.radio('Bingo fuel in sixty seconds.', 2);
  if (g.fuel <= 0) { g.fuel = 0; w.rtb(); return; }

  const d = GUNS[g.gun]!, sp = SHELLS[d.kind].speed, q = g.guns[g.gun]!;
  aimDir(w);
  // Fire control lays off the aircraft's own speed; drop and lead are the gunner's job.
  if (predict(w, g.x, g.y, g.z, V.x * sp, V.y * sp, V.z * sp)) { g.pipX = HIT.x; g.pipY = HIT.y; g.pipZ = HIT.z; g.pipT = HIT.t; }
  const lim = SHELLS[d.kind].splash * 2;
  const was = g.danger; g.danger = false;
  for (const s of w.squads) if (s.side === PLAYER && !s.dead && Math.hypot(s.x - g.pipX, s.z - g.pipZ) < lim + 8) {
    for (const m of s.m) if (m.alive && Math.hypot(m.x - g.pipX, m.z - g.pipZ) < lim) { g.danger = true; break; }
    if (g.danger) break;
  }
  if (g.danger && !was) w.emit('warn', 'danger', g.pipX, g.pipY, g.pipZ);
  if (!g.danger) g.held = false;
  if (!g.trigger || q.reload > 0 || q.cd > 0 || q.off > 0 || q.ammo <= 0 || q.heat >= 1) return;
  if (g.gun === 2 && g.danger && !g.armed) { if (!g.held) { g.held = true; w.emit('held', '', 0, 0, 0); w.radio('Danger close. Fire again to confirm.', 3); } return; }
  const r = w.rng, s = d.spread * (1 + q.heat), a = r.gauss() * s, b = r.gauss() * s, c = r.gauss() * s;
  fire(w, d.kind, PLAYER, true, g.x, g.y, g.z, (V.x + a) * sp, (V.y + b) * sp, (V.z + c) * sp);
  w.emit('gun', d.kind, g.x, g.y, g.z, g.gun);
  q.ammo--; q.cd = d.interval - 1e-6; q.heat = Math.min(1.05, q.heat + d.heat); g.armed = false;
  if (g.gun === 2) g.trigger = false;
}
