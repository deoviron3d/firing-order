import { CELL, CHUNK_HP, CHW, CN, GN, MAP } from './data';
import { Nav } from './path';
import { clamp, fbm, noise2, Rng, smooth } from './rng';
import { Surf, Terrain } from './terrain';

export type MapStyle = 'town' | 'farmland' | 'ridge';
export interface MapData { t: Terrain; nav: Nav; hq: [number, number][]; points: [number, number][]; roads: [number, number][][]; style: MapStyle; seed: number; tries: number }

function segDist(px: number, pz: number, r: [number, number][]): number {
  let b = 1e9;
  for (let i = 0; i + 1 < r.length; i++) {
    const [ax, az] = r[i]!, [bx, bz] = r[i + 1]!, dx = bx - ax, dz = bz - az;
    const t = clamp(((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz), 0, 1);
    b = Math.min(b, Math.hypot(px - ax - dx * t, pz - az - dz * t));
  }
  return b;
}
function bend(rng: Rng, a: [number, number], b: [number, number], amp: number): [number, number][] {
  const n = 7, out: [number, number][] = [], dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz);
  const p = rng.range(0, 6), q = rng.range(1.5, 3);
  for (let i = 0; i <= n; i++) {
    const t = i / n, o = Math.sin(t * q * Math.PI + p) * amp * Math.sin(t * Math.PI);
    out.push([a[0] + dx * t - (dz / l) * o, a[1] + dz * t + (dx / l) * o]);
  }
  return out;
}

export function generate(seed: number, style: MapStyle): MapData {
  for (let tries = 0; ; tries++) {
    const m = attempt(seed + tries * 7919, style);
    if (valid(m) || tries > 20) { m.seed = seed; m.tries = tries; return m; }
  }
}
/** Both HQs must reach every point, on foot and by vehicle. */
export function valid(m: MapData): boolean {
  for (const h of m.hq) for (const p of m.points) for (const v of [0, 1]) if (!m.nav.find(h[0], h[1], p[0], p[1], v)) return false;
  return true;
}

function attempt(seed: number, style: MapStyle): MapData {
  const rng = new Rng(seed), t = new Terrain();
  const hq: [number, number][] = [[64, 448], [448, 64]];
  const mid: [number, number] = [256 + rng.range(-20, 20), 256 + rng.range(-20, 20)];
  const points: [number, number][] = [
    [mid[0], mid[1]],
    [rng.range(100, 150), rng.range(110, 190)], [rng.range(362, 412), rng.range(322, 402)],
    [rng.range(200, 260), rng.range(385, 440)], [rng.range(252, 312), rng.range(72, 127)],
  ];
  const roads = [
    bend(rng, hq[0]!, mid, 24), bend(rng, mid, hq[1]!, 24),
    bend(rng, points[1]!, mid, 18), bend(rng, mid, points[2]!, 18),
    bend(rng, points[1]!, points[4]!, 14), bend(rng, points[3]!, points[2]!, 14),
    bend(rng, hq[0]!, points[3]!, 10), bend(rng, points[4]!, hq[1]!, 10),
  ];
  const amp = style === 'ridge' ? 30 : style === 'town' ? 9 : 14, townR = style === 'town' ? 92 : style === 'farmland' ? 40 : 24;
  const roadD = new Float32Array(GN * GN);
  for (let j = 0; j < GN; j++) for (let i = 0; i < GN; i++) {
    const x = i * CELL, z = j * CELL, k = j * GN + i;
    let d = 1e9; for (const r of roads) d = Math.min(d, segDist(x, z, r));
    roadD[k] = d;
    const low = fbm(x / 210, z / 210, seed, 2);
    let h = fbm(x / 120, z / 120, seed, 5);
    if (style === 'ridge') { const r = 1 - Math.abs(noise2(x / 150, z / 150, seed + 5) * 2 - 1); h = h * 0.55 + r * r * 0.5; }
    const pr = smooth(2, 30, d) * 0.85 + 0.15;
    h = low + (h - low) * pr;
    const td = Math.hypot(x - mid[0], z - mid[1]);
    h = h * amp + 6;
    const flat = 1 - smooth(townR, townR + 55, td);
    h += (low * amp * 0.35 + 6 + amp * 0.2 - h) * flat;
    for (const q of hq) { const f = 1 - smooth(34, 70, Math.hypot(x - q[0], z - q[1])); h += (6 + amp * 0.4 - h) * f; }
    t.h[k] = h;
  }
  for (let j = 0; j < CN; j++) for (let i = 0; i < CN; i++) {
    const x = (i + 0.5) * CELL, z = (j + 0.5) * CELL, c = j * CN + i, d = roadD[j * GN + i]!;
    const n = fbm(x / 34, z / 34, seed + 40, 3);
    let s = n > 0.58 ? Surf.Dirt : Surf.Grass;
    if (style !== 'ridge' && noise2(x / 70, z / 70, seed + 60) > 0.56 && Math.hypot(x - mid[0], z - mid[1]) > townR + 20) s = Surf.Field;
    if (Math.hypot(x - mid[0], z - mid[1]) < townR * 0.9) s = Surf.Dirt;
    if (d < 3.4) s = Surf.Road;
    for (const q of hq) if (Math.hypot(x - q[0], z - q[1]) < 30) s = Surf.Concrete;
    t.surf[c] = s;
  }
  const free = (x: number, z: number, w: number, dz: number, road: number): boolean => {
    for (let b = z - 5; b <= z + dz + 5; b += 2) for (let a = x - 5; a <= x + w + 5; a += 2) {
      if (!t.inside(a, b, 10)) return false;
      if (t.buildingAt(a, b)) return false;
      if (roadD[Math.round(b / CELL) * GN + Math.round(a / CELL)]! < road) return false;
      for (const p of points) if (Math.hypot(a - p[0], b - p[1]) < 11) return false;
      for (const q of hq) if (Math.hypot(a - q[0], b - q[1]) < 46) return false;
    }
    return true;
  };
  const wall = (x: number, z: number, dir: number, kind: number): void => {
    const c = t.cell(x, z); if (c < 0 || t.bld[c]! >= 0 || t.obst[c]! > 0 || t.surf[c] === Surf.Road || !t.inside(x, z, 8)) return;
    for (const p of points) if (Math.hypot(x - p[0], z - p[1]) < 6) return;
    t.obst[c] = 1.2; t.walls.push({ x: (Math.floor(x / CELL) + 0.5) * CELL, z: (Math.floor(z / CELL) + 0.5) * CELL, dir, kind, alive: true });
  };
  const house = (x: number, z: number, big: boolean): boolean => {
    const nx = 2 + rng.int(big ? 3 : 2), nz = 2 + rng.int(2), ny = 1 + rng.int(big ? 4 : 2);
    if (!free(x, z, nx * CHW, nz * CHW, 6)) return false;
    t.addBuilding(x, z, nx, ny, nz, 'house', 2, rng.int(5), CHUNK_HP);
    if (rng.next() < 0.55) {
      const m = 5, x1 = x + nx * CHW + m, z1 = z + nz * CHW + m, gap = rng.int(4);
      for (let a = x - m; a < x1; a += CELL) { if (gap !== 0 || Math.abs(a - x - nx * 2) > 4) wall(a, z - m, 0, 0); if (gap !== 1 && rng.next() < 0.75) wall(a, z1, 0, 0); }
      for (let a = z - m; a < z1; a += CELL) { if (gap !== 2 && rng.next() < 0.75) wall(x - m, a, 1, 0); if (gap !== 3 || Math.abs(a - z - nz * 2) > 4) wall(x1, a, 1, 0); }
    }
    return true;
  };
  const rows = style === 'town' ? 12 : 5;
  for (let j = 0; j < rows; j++) for (let i = 0; i < rows; i++) {
    const x = mid[0] + (i - rows / 2) * 24 + rng.range(-3, 3), z = mid[1] + (j - rows / 2) * 24 + rng.range(-3, 3);
    if (Math.hypot(x + 6 - mid[0], z + 6 - mid[1]) < townR && rng.next() < 0.88) house(x, z, style === 'town');
  }
  const lone = style === 'farmland' ? 22 : 12;
  for (let i = 0; i < lone; i++) for (let a = 0; a < 8; a++) if (house(rng.range(40, 470), rng.range(40, 470), false)) break;
  const dens = style === 'ridge' ? 0.5 : style === 'farmland' ? 0.55 : 0.58;
  for (let i = 0; i < 9000 && t.trees.length < 620; i++) {
    const x = rng.range(8, MAP - 8), z = rng.range(8, MAP - 8), c = t.cell(x, z);
    const near = i % 9 === 0;
    if (!near && fbm(x / 46, z / 46, seed + 90, 3) < dens) continue;
    if (t.obst[c]! > 0 || t.bld[c]! >= 0 || t.surf[c]! >= Surf.Road || roadD[Math.round(z / CELL) * GN + Math.round(x / CELL)]! < 6 || t.slope(x, z) > 0.7) continue;
    let ok = true;
    for (const p of points) if (Math.hypot(x - p[0], z - p[1]) < 14) ok = false;
    for (const q of hq) if (Math.hypot(x - q[0], z - q[1]) < 44) ok = false;
    if (!ok) continue;
    t.obst[c] = 0.5;
    t.trees.push({ x, z, s: rng.range(0.75, 1.3), kind: style === 'ridge' ? 0 : rng.int(5) < 2 ? 0 : 1, alive: true });
  }
  for (const p of points) for (let a = 0; a < 5; a++) {
    const an = rng.range(0, 6.28); wall(p[0] + Math.cos(an) * 9, p[1] + Math.sin(an) * 9, rng.int(2), 1);
  }
  t.finish(); t.dirty.length = 0;
  return { t, nav: new Nav(t), hq, points, roads, style, seed, tries: 0 };
}
