import { CHH, CHW, CIV, DT, G, SHELLS, type ShellKind, type Side } from './data';
import { clamp } from './rng';
import { type Shell, type World } from './world';
import { hitBuildings, crater } from './destruct';

export const HIT = { x: 0, y: 0, z: 0, t: 0 };
let shellId = 1;

export function fire(w: World, kind: ShellKind, side: Side, byPlayer: boolean, x: number, y: number, z: number, vx: number, vy: number, vz: number): Shell | null {
  for (const s of w.shells) if (!s.on) {
    s.on = true; s.kind = kind; s.side = side; s.byPlayer = byPlayer; s.id = shellId++; s.t = 0;
    s.x = s.px = x; s.y = s.py = y; s.z = s.pz = z; s.vx = vx; s.vy = vy; s.vz = vz;
    return s;
  }
  return null;
}

/** Sweep a segment against ground and buildings. On a hit, fills HIT. */
export function sweep(w: World, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): boolean {
  const t = w.t;
  if (y0 > t.maxH + 24 && y1 > t.maxH + 24) return false;
  const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0, n = Math.max(1, Math.ceil(Math.hypot(dx, dy, dz) / 1.4));
  for (let i = 1; i <= n; i++) {
    let b = i / n;
    if (!t.solid(x0 + dx * b, y0 + dy * b, z0 + dz * b)) continue;
    let a = (i - 1) / n;
    for (let k = 0; k < 7; k++) { const m = (a + b) / 2; if (t.solid(x0 + dx * m, y0 + dy * m, z0 + dz * m)) b = m; else a = m; }
    HIT.x = x0 + dx * a; HIT.y = y0 + dy * a; HIT.z = z0 + dz * a; HIT.t = a;
    return true;
  }
  return false;
}

/** Same integrator as live shells, so the pip and the impact agree. */
export function predict(w: World, x: number, y: number, z: number, vx: number, vy: number, vz: number): boolean {
  for (let t = 0; t < 8; t += DT) {
    const nx = x + vx * DT, ny = y + vy * DT - 0.5 * G * DT * DT, nz = z + vz * DT;
    if (sweep(w, x, y, z, nx, ny, nz)) { HIT.t = t + HIT.t * DT; return true; }
    vy -= G * DT; x = nx; y = ny; z = nz;
    if (y < -50) return false;
  }
  return false;
}

export function stepShells(w: World): void {
  for (const s of w.shells) {
    if (!s.on) continue;
    s.px = s.x; s.py = s.y; s.pz = s.z; s.t += DT;
    const nx = s.x + s.vx * DT, ny = s.y + s.vy * DT - 0.5 * G * DT * DT, nz = s.z + s.vz * DT;
    if (s.kind === 'aa') { s.x = nx; s.y = ny; s.z = nz; s.vy -= G * DT; if (s.t > 1.6) s.on = false; continue; }
    let hit = sweep(w, s.x, s.y, s.z, nx, ny, nz);
    if (SHELLS[s.kind].direct && s.t > 0.05) {
      for (const q of w.squads) {
        if (q.dead || !q.def.vehicle || q.side === s.side) continue;
        const m = q.m[0]!, dx = nx - s.x, dy = ny - s.y, dz = nz - s.z;
        const k = clamp(((m.x - s.x) * dx + (m.y + 1.2 - s.y) * dy + (m.z - s.z) * dz) / (dx * dx + dy * dy + dz * dz), 0, 1);
        const cx = s.x + dx * k, cy = s.y + dy * k, cz = s.z + dz * k;
        if (Math.hypot(cx - m.x, cy - m.y - 1.2, cz - m.z) < 2.3) { HIT.x = cx; HIT.y = cy; HIT.z = cz; hit = true; break; }
      }
    }
    if (hit) { s.on = false; s.x = HIT.x; s.y = HIT.y; s.z = HIT.z; explode(w, s.kind, s.x, s.y, s.z, s.side, s.byPlayer); continue; }
    s.vy -= G * DT; s.x = nx; s.y = ny; s.z = nz;
    if (s.t > 14 || s.y < -60) s.on = false;
  }
}

/** Buildings between a blast and a person soak up most of it. */
function sheltered(w: World, x: number, y: number, z: number, mx: number, my: number, mz: number): boolean {
  const d = Math.hypot(mx - x, mz - z), n = Math.ceil(d / 1.5);
  for (let i = 1; i < n; i++) {
    const k = i / n, px = x + (mx - x) * k, pz = z + (mz - z) * k, b = w.t.buildingAt(px, pz);
    if (b && !b.dead) { const c = w.t.chunkAt(b, px, Math.max(b.y + 0.5, y + (my + 1 - y) * k), pz); if (c >= 0 && b.hp[c]! > 0) return true; }
  }
  return false;
}

export function explode(w: World, kind: ShellKind, x: number, y: number, z: number, side: Side, byPlayer: boolean): void {
  const d = SHELLS[kind];
  w.emit('boom', kind, x, y, z, d.splash, side);
  if (byPlayer) w.gs.shots++;
  let hits = 0;
  for (const s of w.squads) {
    if (s.dead) continue;
    const far = Math.hypot(s.x - x, s.z - z);
    if (far > d.splash * 3.5 + 25) continue;
    const inBld = s.garrison >= 0;
    for (const m of s.m) {
      if (!m.alive) continue;
      const mx = m.x - x, mz = m.z - z, dist = Math.max(0, Math.hypot(mx, (m.y + 0.9 - y) * 0.7, mz) - (s.def.vehicle ? 1.6 : 0.4));
      if (dist >= d.splash) continue;
      let dmg = (s.def.armor === 'inf' ? d.inf : s.def.armor === 'light' ? d.light : d.heavy) * (1 - dist / d.splash);
      if (!s.def.vehicle) {
        if (inBld) dmg *= 0.35;
        else if (sheltered(w, x, y, z, m.x, m.y, m.z)) dmg *= 0.2;
        else dmg *= 1 - m.cover * 0.6 * clamp(dist / 3, 0, 1);
        if (m.pose === 2 && dist > 2) dmg *= 0.7;
      } else if (s.def.armor === 'heavy') dmg *= dist < 1.5 ? 1 : 0.45;
      const f = d.splash * 0.7 / (1 + dist), l = Math.hypot(mx, mz) + 0.01;
      w.hurt(s, m, dmg, byPlayer, side, (mx / l) * f, f * 0.9, (mz / l) * f);
      hits++;
    }
    if (far < d.splash * 3.5) {
      const q = 1 - far / (d.splash * 3.5);
      s.supp = Math.min(100, s.supp + d.supp * q * (s.def.vehicle ? 0.35 : 1));
      if (!s.def.vehicle) s.morale -= d.supp * 0.16 * q;
      if (s.side === CIV) s.fleeT = w.time;
    }
  }
  if (byPlayer && hits) w.gs.hits++;
  hitBuildings(w, kind, x, y, z);
  if (d.crater > 0 && y - w.t.height(x, z) < 1.5) crater(w, x, z, d.crater);
}
export const chunkCentre = (bx: number, i: number): number => bx + (i + 0.5) * CHW;
export const chunkMidY = (by: number, j: number): number => by + (j + 0.5) * CHH;
