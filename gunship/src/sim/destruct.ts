import { CELL, CHH, CHW, CN, DT, GN, SHELLS, type ShellKind, VIS, VISC } from './data';
import { type Building, Surf } from './terrain';
import { clamp } from './rng';
import { type World } from './world';

const MAX_SMOKE = 70, MAX_FIRE = 36;

export function addSmoke(w: World, x: number, y: number, z: number, r: number, life: number): void {
  if (w.smokes.length >= MAX_SMOKE) w.smokes.shift();
  w.smokes.push({ x, y, z, r, t: 0, life });
}
export function addFire(w: World, x: number, y: number, z: number, r: number, life: number): void {
  for (const f of w.fires) if (Math.hypot(f.x - x, f.z - z) < 3) { f.life = Math.max(f.life, f.t + life * 0.5); return; }
  if (w.fires.length >= MAX_FIRE) return;
  w.fires.push({ x, y, z, r, t: 0, life, spreadT: 6 });
}

export function hitBuildings(w: World, kind: ShellKind, x: number, y: number, z: number): void {
  const d = SHELLS[kind], t = w.t, r = d.splash;
  for (const b of t.buildings) {
    if (b.dead || x < b.x - r || z < b.z - r || x > b.x + b.nx * CHW + r || z > b.z + b.nz * CHW + r) continue;
    let broke = false;
    for (let j = 0, c = 0; j < b.ny; j++) for (let k = 0; k < b.nz; k++) for (let i = 0; i < b.nx; i++, c++) {
      if (b.hp[c]! <= 0) continue;
      const x0 = b.x + i * CHW, y0 = b.y + j * CHH, z0 = b.z + k * CHW;
      const q = Math.hypot(clamp(x, x0, x0 + CHW) - x, clamp(y, y0, y0 + CHH) - y, clamp(z, z0, z0 + CHW) - z);
      if (q >= r) continue;
      const f = 1 - q / r; b.hp[c] = b.hp[c]! - d.bld * f * f; t.bRev++;
      if (b.hp[c]! <= 0) { drop(w, b, c, i, j, k); broke = true; }
    }
    if (broke) settle(w, b);
  }
  if (kind === '25' || kind === 'aa') return;
  for (const q of t.trees) if (q.alive && Math.abs(q.x - x) < r && Math.abs(q.z - z) < r && Math.hypot(q.x - x, q.z - z) < r * 0.6) {
    q.alive = false; const c = t.cell(q.x, q.z); t.obst[c] = 0.2; t.tRev++; w.renav(q.x, q.z, 1);
    w.emit('tree', '', q.x, t.height(q.x, q.z), q.z, q.s, 0, x, y, z);
    if (w.rng.next() < 0.22) addFire(w, q.x, t.height(q.x, q.z), q.z, 1.6, 22);
  }
  if (r > 5) for (const q of t.walls) if (q.alive && Math.hypot(q.x - x, q.z - z) < r * 0.45) {
    q.alive = false; const c = t.cell(q.x, q.z); t.obst[c] = 0.3; t.tRev++; w.renav(q.x, q.z, 1); w.emit('chunk', 'wall', q.x, t.height(q.x, q.z) + 0.6, q.z);
  }
  if (r > 7) addSmoke(w, x, y + 3, z, r * 0.55, kind === '105' ? 17 : 11);
}

function drop(w: World, b: Building, c: number, i: number, j: number, k: number): void {
  b.hp[c] = 0; b.alive--; w.t.bRev++;
  w.emit('chunk', b.kind, b.x + (i + 0.5) * CHW, b.y + (j + 0.5) * CHH, b.z + (k + 0.5) * CHW, b.style, b.id);
}

/** Chunks need one below, or a neighbour that has one below. */
export function settle(w: World, b: Building): void {
  for (let again = true; again;) {
    again = false;
    const on = (i: number, j: number, k: number): boolean => i >= 0 && k >= 0 && i < b.nx && k < b.nz && j >= 0 && b.hp[(j * b.nz + k) * b.nx + i]! > 0;
    for (let j = 1; j < b.ny; j++) for (let k = 0; k < b.nz; k++) for (let i = 0; i < b.nx; i++) {
      if (!on(i, j, k) || on(i, j - 1, k)) continue;
      const held = (a: number, c: number): boolean => on(a, j, c) && on(a, j - 1, c);
      if (held(i - 1, k) || held(i + 1, k) || held(i, k - 1) || held(i, k + 1)) continue;
      drop(w, b, (j * b.nz + k) * b.nx + i, i, j, k); again = true;
    }
  }
  let ground = 0; for (let c = 0; c < b.nx * b.nz; c++) if (b.hp[c]! > 0) ground++;
  if (b.alive < b.total * 0.4 || ground < b.nx * b.nz * 0.4) collapse(w, b);
}

export function collapse(w: World, b: Building): void {
  if (b.dead) return;
  const t = w.t;
  for (let j = 0, c = 0; j < b.ny; j++) for (let k = 0; k < b.nz; k++) for (let i = 0; i < b.nx; i++, c++) if (b.hp[c]! > 0) drop(w, b, c, i, j, k);
  b.dead = true;
  const cx = b.x + b.nx * CHW / 2, cz = b.z + b.nz * CHW / 2, i0 = b.x / CELL, j0 = b.z / CELL, i1 = i0 + b.nx * 2, j1 = j0 + b.nz * 2;
  for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) { const c = j * CN + i; t.bld[c] = -1; t.surf[c] = Surf.Rubble; t.obst[c] = w.rng.next() < 0.45 ? 0.9 : 0.3; }
  for (let j = j0 + 1; j < j1; j++) for (let i = i0 + 1; i < i1; i++) t.h[j * GN + i] = t.h[j * GN + i]! + w.rng.range(0.2, 0.7) * Math.min(2, b.ny);
  t.touch(i0 - 1, j0 - 1, i1 + 1, j1 + 1); t.bRev++;
  w.renav(cx, cz, Math.max(b.nx, b.nz) * 2 + 2);
  w.emit('collapse', b.kind, cx, b.y, cz, Math.max(b.nx, b.nz) * CHW, b.ny, b.id);
  addSmoke(w, cx, b.y + 3, cz, 6 + b.nx * 1.4, 22);
  if (w.rng.next() < 0.6) addFire(w, cx + w.rng.range(-3, 3), t.height(cx, cz), cz + w.rng.range(-3, 3), 2.6, 50);
  for (const s of w.squads) if (!s.dead && s.garrison === b.id) {
    for (const m of s.m) if (m.alive && w.rng.next() < 0.85) w.hurt(s, m, 999, false, 2, w.rng.range(-1, 1), 1, w.rng.range(-1, 1));
    if (!s.dead) w.leave(s);
  }
}

export function crater(w: World, x: number, z: number, r: number): void {
  const t = w.t, R = r * 1.7, i0 = Math.floor((x - R) / CELL), i1 = Math.ceil((x + R) / CELL), j0 = Math.floor((z - R) / CELL), j1 = Math.ceil((z + R) / CELL);
  w.emit('crater', '', x, t.height(x, z), z, r);
  if (r < 1.9) return;
  for (let j = Math.max(0, j0); j <= Math.min(CN, j1); j++) for (let i = Math.max(0, i0); i <= Math.min(CN, i1); i++) {
    const d = Math.hypot(i * CELL - x, j * CELL - z) / r, k = j * GN + i;
    if (d > 1.7) continue;
    const b = t.buildingAt(Math.min(i * CELL, 511), Math.min(j * CELL, 511)); if (b && !b.dead) continue;
    const base = t.h[k]!, dip = d < 1 ? -(1 - d * d) * r * 0.46 : Math.sin((d - 1) / 0.7 * Math.PI) * r * 0.13;
    t.h[k] = Math.max(t.floor(k) - 3.2, base + dip);
  }
  for (let j = Math.max(0, j0); j < Math.min(CN, j1); j++) for (let i = Math.max(0, i0); i < Math.min(CN, i1); i++) if (Math.hypot((i + 0.5) * CELL - x, (j + 0.5) * CELL - z) < r * 0.8 && t.bld[j * CN + i]! < 0) t.surf[j * CN + i] = Surf.Dirt;
  t.touch(i0, j0, i1, j1); w.renav(x, z, R);
}

/** Dig a trench: a 1.5 m cut with a low parapet each side. */
export function dig(w: World, x: number, z: number, dir: number, len = 18): void {
  const t = w.t, ux = dir ? 0 : 1, uz = dir ? 1 : 0, r = Math.ceil((len / 2 + 4) / CELL), ci = Math.round(x / CELL), cj = Math.round(z / CELL);
  for (let j = cj - r; j <= cj + r; j++) for (let i = ci - r; i <= ci + r; i++) {
    if (i < 1 || j < 1 || i >= CN || j >= CN) continue;
    const dx = (i - ci) * CELL, dz = (j - cj) * CELL, a = Math.abs(dx * ux + dz * uz), s = Math.abs(dx * uz + dz * ux);
    if (a > len / 2) continue;
    if (s < 1) t.h[j * GN + i] = t.h[j * GN + i]! - 1.5; else if (s < 3) t.h[j * GN + i] = t.h[j * GN + i]! + 0.35;
    if (s < 3 && t.bld[j * CN + i]! < 0) t.surf[j * CN + i] = Surf.Dirt;
  }
  t.touch(ci - r, cj - r, ci + r, cj + r); w.renav(x, z, len / 2 + 2);
}

export function stepDestruct(w: World): void {
  for (let i = w.smokes.length - 1; i >= 0; i--) {
    const s = w.smokes[i]!; s.t += DT; s.x += w.wind[0] * DT; s.z += w.wind[1] * DT; s.y += 0.5 * DT; s.r += DT * 0.35;
    if (s.t > s.life) { w.smokes[i] = w.smokes[w.smokes.length - 1]!; w.smokes.pop(); }
  }
  for (let i = w.fires.length - 1; i >= 0; i--) {
    const f = w.fires[i]!; f.t += DT; f.spreadT -= DT;
    if (f.t > f.life) { w.fires[i] = w.fires[w.fires.length - 1]!; w.fires.pop(); continue; }
    if (f.spreadT <= 0) {
      f.spreadT = 7;
      for (const q of w.t.trees) if (q.alive && Math.hypot(q.x - f.x, q.z - f.z) < 6.5 && w.rng.next() < 0.3) {
        q.alive = false; w.t.obst[w.t.cell(q.x, q.z)] = 0.1; w.t.tRev++; addFire(w, q.x, w.t.height(q.x, q.z), q.z, 1.6, 20); break;
      }
      addSmoke(w, f.x, f.y + 5, f.z, f.r * 1.5, 9);
      for (const s of w.squads) if (!s.dead && !s.def.vehicle) for (const m of s.m) if (m.alive && Math.hypot(m.x - f.x, m.z - f.z) < f.r) w.hurt(s, m, 25, false, 2);
    }
  }
  if (w.tick % 12 === 0) {
    const g = w.smokeG; g.fill(0);
    for (const s of w.smokes) {
      if (s.y - w.t.height(clamp(s.x, 0, 511), clamp(s.z, 0, 511)) > 16) continue;
      const den = clamp((s.life - s.t) / 5, 0, 1), r = s.r + 3;
      for (let j = Math.max(0, Math.floor((s.z - r) / VISC)); j <= Math.min(VIS - 1, Math.floor((s.z + r) / VISC)); j++)
        for (let i = Math.max(0, Math.floor((s.x - r) / VISC)); i <= Math.min(VIS - 1, Math.floor((s.x + r) / VISC)); i++) {
          const d = Math.hypot((i + 0.5) * VISC - s.x, (j + 0.5) * VISC - s.z); if (d < r + 2) g[j * VIS + i] = Math.min(2, g[j * VIS + i]! + den * clamp(1.4 - d / (r + 2), 0, 1));
        }
    }
  }
}
