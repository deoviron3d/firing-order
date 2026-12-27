import type * as THREE from 'three';
import { CHH, CHW, PLAYER } from '../sim/data';
import { angDiff, clamp, hash2, lerp } from '../sim/rng';
import { type Squad, type World } from '../sim/world';
import { CHUNKS, CLUTTER, FLAG, MORTAR, PARAPET, POLE, RUBBLE, TREES, TUFT, VEH, WALLS } from './models';
import { Batch, type Box, voxels } from './shared';

const TONES: [number, number, number][] = [[0.62, 0.55, 0.45], [0.56, 0.53, 0.48], [0.66, 0.6, 0.52], [0.5, 0.44, 0.37], [0.58, 0.49, 0.4], [0.33, 0.4, 0.38], [0.44, 0.33, 0.25]];

/** Buildings, trees, walls and base props. Rebuilt only when the sim says something changed. */
export class Props {
  private ch: Batch[]; private rub: Batch; private par: Batch; private cl: Batch[]; private tr: Batch[]; private wl: Batch[]; private pole: Batch; private flag: Batch; readonly tuft: Batch;
  private bRev = -1; private tRev = -1; private hRev = -1;
  constructor(scene: THREE.Scene, private w: World) {
    const B = (g: Parameters<typeof voxels>[0], n: number, cast = true, h = 0.14): Batch => new Batch(voxels(g, h, false), n, scene, cast);
    this.ch = CHUNKS.map((c) => B(c, 1000)); this.rub = B(RUBBLE, 420, true, 0.2); this.par = B(PARAPET, 900); this.cl = CLUTTER.map((c) => B(c, 90)); this.tr = TREES.map((c) => B(c, 640)); this.wl = WALLS.map((c) => B(c, 700)); this.pole = B(POLE, 9, true, 0.2); this.flag = B(FLAG, 9, true, 0.2);
    const box: Box[] = [[0, 1.6, 0, 4, 3.2, 4, 0]], sh = [[[0, 2.6, 0, 2.5, 1.8, 2.1, 0], [0, 4.3, 0, 1.6, 1.8, 1.6, 0], [0, 6.2, 0, 0.8, 2, 0.8, 0], [0, 0.9, 0, 0.34, 1.8, 0.34, 0]], [[0, 3.5, 0, 2.5, 2.2, 2.5, 0], [0, 1, 0, 0.36, 2.2, 0.36, 0]]] as Box[][];
    for (let i = 0; i < 3; i++) this.ch[i]!.proxy(voxels(box)); for (let i = 0; i < 2; i++) this.tr[i]!.proxy(voxels(sh[i]!)); this.par.proxy(voxels([[0, 0.3, 0, 4.24, 0.6, 0.26, 0]])); this.rub.proxy(voxels([[0, 0.45, 0, 4, 0.9, 4, 0]]));
    this.tuft = B(TUFT, 2600, false);
    for (let i = 0; i < 5200 && this.tuft.n < 2600; i++) { const x = hash2(i, 1, 5) * 504 + 4, z = hash2(i, 2, 5) * 504 + 4, c = w.t.cell(x, z); if (w.t.surf[c]! !== 0 || w.t.bld[c]! >= 0) continue; const s = 0.7 + hash2(i, 3, 5) * 1.1, v = 0.75 + hash2(i, 4, 5) * 0.5; this.tuft.tint(this.tuft.yaw(x, w.t.height(x, z) - 0.05, z, i, s), v, v, v); }
    this.tuft.end();
  }
  private cx = -999; private cz = -999; private fx = 0; private fz = 0; private D = 1; private se = 1; private ce = 0; private th = 0; private tw = 0; private sx = 0; private sz = 0;
  private inView(x: number, z: number, m: number): boolean {
    const dx = x - this.cx, dz = z - this.cz, f = dx * this.fx + dz * this.fz, d = this.D + f * this.ce;
    return Math.abs(dz * this.fx - dx * this.fz) < d * this.tw + m && Math.abs(f * this.se) < d * this.th + m;
  }
  /** Seen, or its shadow falls into view. h is the height that casts it. */
  private near(x: number, z: number, m = 16, h = 7): boolean { return this.inView(x, z, m) || this.inView(x + this.sx * h, z + this.sz * h, m); }
  /** Only props in the camera's ground footprint are submitted; refilled when the view moves. */
  update(time: number, x: number, z: number, cam: THREE.PerspectiveCamera, dist: number, sun: THREE.Vector3): void {
    const t = this.w.t, e = cam.matrixWorld.elements, c = Math.max(0.01, Math.hypot(e[8]!, e[10]!)), fx = -e[8]! / c, fz = -e[10]! / c, th = Math.tan((cam.fov * Math.PI) / 360);
    if (Math.hypot(x - this.cx, z - this.cz) > 6 || fx * this.fx + fz * this.fz < 0.9994 || Math.abs(dist / this.D - 1) > 0.03 || Math.abs(th / this.th - 1) > 0.03 || Math.abs(th * cam.aspect / this.tw - 1) > 0.03) {
      this.cx = x; this.cz = z; this.fx = fx; this.fz = fz; this.D = dist; this.se = e[9]!; this.ce = c; this.th = th; this.tw = th * cam.aspect; this.sx = -sun.x / sun.y; this.sz = -sun.z / sun.y; this.hRev = -1;
    }
    if (t.bRev !== this.bRev || t.hRev !== this.hRev) { this.bRev = t.bRev; this.buildings(); }
    if (t.tRev !== this.tRev || t.hRev !== this.hRev) { this.tRev = t.tRev; this.plants(); }
    this.hRev = t.hRev;
    this.pole.begin(); this.flag.begin();
    for (const p of this.w.points) {
      const y = t.height(p.x, p.z), up = 1.4 + 5 * (p.owner === 2 ? Math.abs(p.prog) * 0.9 : Math.abs(p.prog)); this.pole.tint(this.pole.yaw(p.x, y, p.z, 0), 1, 1, 1);
      const c = p.prog < 0 ? [0.12, 0.42, 0.62] : p.prog > 0 ? [0.62, 0.16, 0.08] : [0.5, 0.5, 0.48], a = 0.6 + Math.sin(time * 2.4 + p.x) * 0.22;
      this.flag.tint(this.flag.yaw(p.x, y + up, p.z, a, 1.5), c[0]!, c[1]!, c[2]!);
    }
    this.pole.end(); this.flag.end();
  }
  private buildings(): void {
    for (const b of this.ch) b.begin(); this.rub.begin(); this.par.begin(); for (const b of this.cl) b.begin();
    const t = this.w.t;
    for (const b of t.buildings) {
      if (!this.near(b.x + b.nx * 2, b.z + b.nz * 2, 16 + 2 * Math.max(b.nx, b.nz), b.ny * CHH)) continue;
      const T = TONES[b.style]!, g = b.progress, lift = (g - 1) * b.ny * CHH;
      if (b.dead) { for (let k = 0; k < b.nz; k++) for (let i = 0; i < b.nx; i++) { const x = b.x + (i + 0.5) * CHW, z = b.z + (k + 0.5) * CHW, s = 0.85 + hash2(i, k, b.id) * 0.4; this.rub.tint(this.rub.yaw(x, t.height(x, z) - 0.15, z, hash2(i, k, b.id + 5) * 6.28, s, s * (0.7 + b.ny * 0.16), s), T[0] * 0.5, T[1] * 0.5, T[2] * 0.5); } continue; }
      const on = (i: number, j: number, k: number): boolean => i >= 0 && k >= 0 && i < b.nx && k < b.nz && j < b.ny && b.hp[(j * b.nz + k) * b.nx + i]! > 0;
      const full = b.kind === 'house' ? 100 : b.kind === 'hq' ? 700 : 200;
      for (let j = 0, c = 0; j < b.ny; j++) for (let k = 0; k < b.nz; k++) for (let i = 0; i < b.nx; i++, c++) {
        const x = b.x + (i + 0.5) * CHW, z = b.z + (k + 0.5) * CHW, y = b.y + j * CHH + lift, r = hash2(i + j * 7, k, b.id), hp = b.hp[c]! / full;
        if (hp <= 0) { if (j === 0) this.rub.tint(this.rub.yaw(x, b.y - 0.2, z, r * 6, 0.8), T[0] * 0.48, T[1] * 0.48, T[2] * 0.48); continue; }
        // A chunk shows damage when it, or the one it leaned on, has gone.
        const torn = hp < 0.55 || (j + 1 < b.ny && !on(i, j + 1, k)), v = torn ? 3 : j === 0 && r < 0.34 ? 2 : r > 0.72 ? 1 : 0, d = (0.86 + r * 0.16) * (0.55 + 0.45 * Math.min(1, hp));
        const B = this.ch[v]!; B.tint(B.yaw(x, y, z, 0), T[0] * d, T[1] * d, T[2] * d);
        if (torn || on(i, j + 1, k)) continue;
        const top = y + CHH;
        for (const [a, e, yaw] of [[1, 0, Math.PI / 2], [-1, 0, Math.PI / 2], [0, 1, 0], [0, -1, 0]] as const) if (!on(i + a, j, k + e)) this.par.tint(this.par.yaw(x + a * 1.9, top, z + e * 1.9, yaw), T[0] * 0.92, T[1] * 0.92, T[2] * 0.92);
        if (r > 0.42 && r < 0.66) { const C = this.cl[Math.floor(r * 100) % 3]!; C.tint(C.yaw(x + (r - 0.5) * 4, top, z - (r - 0.5) * 3, Math.floor(r * 40) * 1.57), 1, 1, 1); }
      }
    }
    for (const b of this.ch) b.end(); this.rub.end(); this.par.end(); for (const b of this.cl) b.end();
  }
  private plants(): void {
    const t = this.w.t; for (const b of this.tr) b.begin(); for (const b of this.wl) b.begin();
    for (const q of t.trees) if (this.near(q.x, q.z)) { const B = this.tr[q.alive ? q.kind : 2]!, v = 0.78 + (q.x * 7.3 % 1) * 0.42; B.tint(B.yaw(q.x, t.height(q.x, q.z) - 0.1, q.z, q.x * 5, q.s), v, v * 0.98, v * 0.92); }
    for (const q of t.walls) if (q.alive && this.near(q.x, q.z)) { const B = this.wl[q.kind]!; B.tint(B.yaw(q.x, t.height(q.x, q.z) - 0.1, q.z, q.dir ? Math.PI / 2 : 0), 1, 1, 1); }
    for (const b of this.tr) b.end(); for (const b of this.wl) b.end();
  }
}

/** Vehicle hulls follow the ground, pitch under power and carry a separate turret. */
export class Vehicles {
  private hull: Record<string, Batch> = {}; private tur: Record<string, Batch> = {}; private mort: Batch;
  private st = new WeakMap<Squad, { p: number; r: number; v: number; a: number; tl: number }>();
  constructor(scene: THREE.Scene, private w: World) {
    for (const k in VEH) { const v = VEH[k]!; this.hull[k] = new Batch(voxels(v.hull, 0.45), 20, scene); if (v.tur) this.tur[k] = new Batch(voxels(v.tur, 0.55), 20, scene); }
    this.mort = new Batch(voxels(MORTAR), 12, scene);
  }
  begin(): void { for (const k in this.hull) this.hull[k]!.begin(); for (const k in this.tur) this.tur[k]!.begin(); this.mort.begin(); }
  end(): void { for (const k in this.hull) this.hull[k]!.end(); for (const k in this.tur) this.tur[k]!.end(); this.mort.end(); }
  mortar(s: Squad): void { const m = s.m.find((q) => q.alive); if (!m || m.spd > 0.6) return; this.mort.tint(this.mort.yaw(m.x + Math.sin(m.aim) * 0.9, m.y, m.z + Math.cos(m.aim) * 0.9, m.aim, 1.3), 1, 1, 1); }
  squad(s: Squad, al: number, dt: number): void {
    const m = s.m[0]!, d = VEH[s.kind]!, t = this.w.t, S = 1.12, x = lerp(m.px, m.x, al), z = lerp(m.pz, m.z, al), h = m.ph + angDiff(m.ph, m.h) * al, sn = Math.sin(h), cs = Math.cos(h);
    let a = this.st.get(s); if (!a) { a = { p: 0, r: 0, v: 0, a: 0, tl: 0 }; this.st.set(s, a); }
    const L = d.len, f = t.height(x + sn * L, z + cs * L), b = t.height(x - sn * L, z - cs * L), l = t.height(x - cs * 1.3, z + sn * 1.3), r = t.height(x + cs * 1.3, z - sn * 1.3), k = 1 - Math.exp(-dt * 7);
    if (dt > 0) { a.a += (clamp((m.spd - a.v) / dt, -9, 9) - a.a) * k; a.v = m.spd; }
    const T = this.w.time, rc = m.alive ? Math.max(0, 1 - (T - m.fireT) * 3.5) * (s.kind === 'tank' && m.shellCd > s.def.shellCd * 0.8 ? 0.05 : 0.004) : 0;
    a.p += ((f - b) / (2 * L) + a.a * 0.008 + rc - a.p) * k; a.r += ((r - l) / 2.6 - a.r) * k;
    // Axes from heading, then pitch and roll.
    let zx = sn, zy = a.p, zz = cs; let n = Math.hypot(zx, zy, zz); zx /= n; zy /= n; zz /= n;
    let X = cs, Xy = a.r + (m.alive ? 0 : 0.09), Xz = -sn; const q = X * zx + Xy * zy + Xz * zz; X -= zx * q; Xy -= zy * q; Xz -= zz * q; n = Math.hypot(X, Xy, Xz); X /= n; Xy /= n; Xz /= n;
    const Yx = zy * Xz - zz * Xy, Yy = zz * X - zx * Xz, Yz = zx * Xy - zy * X, y = Math.max(t.height(x, z), (f + b) / 2) - (m.alive ? 0 : 0.15) + Math.sin(T * 31) * 0.008 * clamp(m.spd, 0, 2);
    const C = s.side === PLAYER ? [0.16, 0.215, 0.22] : [0.27, 0.17, 0.095], age = T - m.deadT, dm = m.alive ? 1 : 0.16, he = m.alive ? 0.8 + clamp(m.spd * 0.05, 0, 0.4) : 0.25 + 1.6 * Math.exp(-age / 14);
    const H = this.hull[s.kind]!; H.tint(H.basis(X * S, Xy * S, Xz * S, Yx * S, Yy * S, Yz * S, zx * S, zy * S, zz * S, x, y, z), C[0]! * dm, C[1]! * dm, C[2]! * dm, he);
    if (!d.tur) return;
    let ta = angDiff(h, m.paim + angDiff(m.paim, m.aim) * al), ox = 0, oy = 0; if (!m.alive) { const j = clamp(age * 1.6, 0, 1); ta += j * 1.4; oy = s.kind === 'tank' ? Math.sin(j * Math.PI) * 5 - j * 1.1 : 0; ox = s.kind === 'tank' ? j * 2.3 : 0; }
    const c = Math.cos(ta), q2 = Math.sin(ta), ux = X * c - zx * q2, uy = Xy * c - zy * q2, uz = Xz * c - zz * q2, vx = zx * c + X * q2, vy = zy * c + Xy * q2, vz = zz * c + Xz * q2, tl = !m.alive && s.kind === 'tank' ? 0.3 : 0;
    const el = s.kind === 'zu' && m.alive && T - m.fireT < 4 ? 0.55 : 0, ce = Math.cos(el), se = Math.sin(el), wx = vx * ce + Yx * se, wy = vy * ce + Yy * se, wz = vz * ce + Yz * se, nx = Yx * ce - vx * se + ux * tl, ny = Yy * ce - vy * se, nz = Yz * ce - vz * se + uz * tl;
    const ty = d.ty! * S + oy, tz = (d.tz ?? 0) * S, B = this.tur[s.kind]!;
    B.tint(B.basis(ux * S, uy * S, uz * S, nx * S, ny * S, nz * S, wx * S, wy * S, wz * S, x + Yx * ty + zx * tz + X * ox, y + Yy * ty + zy * tz + Xy * ox, z + Yz * ty + zz * tz + Xz * ox), C[0]! * dm, C[1]! * dm, C[2]! * dm, he);
  }
}
