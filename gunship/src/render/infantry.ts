import type * as THREE from 'three';
import { CIV, DT, PLAYER } from '../sim/data';
import { angDiff, clamp, hash2, lerp } from '../sim/rng';
import { type Member, type Squad, type World } from '../sim/world';
import { BODY } from './models';
import { Batch } from './shared';

const L1 = 0.44, L2 = 0.44, A1 = 0.28, A2 = 0.3, SC = 1.3;
interface Foot { x: number; y: number; z: number; fx: number; fz: number; tx: number; tz: number; t: number; d: number }
interface Anim { l: Foot; r: Foot; cr: number; pr: number; vx: number; vz: number; lx: number; lz: number; aim: number; seed: number; roll: number; dead: boolean; dx: number; dy: number; dz: number; vy: number; dvx: number; dvz: number; fall: number; dir: number; style: number; dt: number; last: number }
const foot = (x: number, y: number, z: number): Foot => ({ x, y, z, fx: x, fz: z, tx: x, tz: z, t: 1, d: 0.3 });
const K = { x: 0, y: 0, z: 0 };

/** Two-bone IK: joint position between a and b, bent toward the pole. */
function joint(ax: number, ay: number, az: number, bx: number, by: number, bz: number, l1: number, l2: number, px: number, py: number, pz: number): void {
  let dx = bx - ax, dy = by - ay, dz = bz - az; const d0 = Math.hypot(dx, dy, dz) + 1e-5, d = Math.min(d0, (l1 + l2) * 0.999); dx /= d0; dy /= d0; dz /= d0;
  const a = (l1 * l1 - l2 * l2 + d * d) / (2 * d), h = Math.sqrt(Math.max(0, l1 * l1 - a * a)), k = px * dx + py * dy + pz * dz;
  px -= dx * k; py -= dy * k; pz -= dz * k; const n = Math.hypot(px, py, pz) + 1e-5;
  K.x = ax + dx * a + (px / n) * h; K.y = ay + dy * a + (py / n) * h; K.z = az + dz * a + (pz / n) * h;
}

/** Procedural soldiers: planted feet, IK limbs, aim offset, recoil, flinch and physical falls. */
export class Infantry {
  private b: Record<'torso' | 'head' | 'thigh' | 'shin' | 'arm' | 'fore' | 'rifle' | 'mg' | 'tube', Batch>;
  private anim = new WeakMap<Member, Anim>();
  constructor(scene: THREE.Scene, private w: World) {
    const m = (g: THREE.BufferGeometry, n: number): Batch => new Batch(g, n, scene);
    this.b = { torso: m(BODY.torso(), 280), head: m(BODY.head(), 280), thigh: m(BODY.thigh(), 560), shin: m(BODY.shin(), 560), arm: m(BODY.arm(), 560), fore: m(BODY.fore(), 560), rifle: m(BODY.rifle(), 280), mg: m(BODY.mg(), 60), tube: m(BODY.tube(), 60) };
  }
  begin(): void { for (const k in this.b) this.b[k as 'torso'].begin(); }
  end(): void { for (const k in this.b) this.b[k as 'torso'].end(); }

  /** Bone from A to B with Z near f. */
  private bone(b: Batch, ax: number, ay: number, az: number, bx: number, by: number, bz: number, fx: number, fy: number, fz: number, r: number, g: number, bl: number, h: number): void {
    let yx = ax - bx, yy = ay - by, yz = az - bz; const n = Math.hypot(yx, yy, yz) + 1e-6; yx /= n; yy /= n; yz /= n;
    const k = fx * yx + fy * yy + fz * yz; let zx = fx - yx * k, zy = fy - yy * k, zz = fz - yz * k; const m = Math.hypot(zx, zy, zz) + 1e-6; zx /= m; zy /= m; zz /= m;
    const s = SC; b.tint(b.basis((yy * zz - yz * zy) * s, (yz * zx - yx * zz) * s, (yx * zy - yy * zx) * s, yx * s, yy * s, yz * s, zx * s, zy * s, zz * s, ax, ay, az), r, g, bl, h);
  }

  squad(s: Squad, alpha: number, dt: number): void {
    const w = this.w, T = w.time - DT + alpha * DT;
    for (let i = 0; i < s.m.length; i++) {
      const m = s.m[i]!;
      if (!m.alive && T - m.deadT > 26) continue;
      this.one(s, m, i, alpha, dt, T);
    }
  }
  private one(s: Squad, m: Member, i: number, al: number, dt: number, T: number): void {
    const w = this.w, civ = s.side === CIV, x = lerp(m.px, m.x, al), y0 = lerp(m.py, m.y, al), z = lerp(m.pz, m.z, al);
    let a = this.anim.get(m);
    if (!a || Math.hypot(a.lx - x, a.lz - z) > 6) {
      const sd = hash2(s.id, i, 3); a = { l: foot(x, y0, z), r: foot(x, y0, z), cr: 0, pr: 0, vx: 0, vz: 0, lx: x, lz: z, aim: m.aim, seed: sd, roll: 0, dead: false, dx: 0, dy: 0, dz: 0, vy: 0, dvx: 0, dvz: 0, fall: 0, dir: 0, style: 0, dt: 0, last: T }; this.anim.set(m, a);
    }
    const S = SC, h = m.ph + angDiff(m.ph, m.h) * al, aim = m.paim + angDiff(m.paim, m.aim) * al;
    const k8 = 1 - Math.exp(-dt * 8), k5 = 1 - Math.exp(-dt * 5);
    if (dt > 0) { a.vx += ((x - a.lx) / dt - a.vx) * k8; a.vz += ((z - a.lz) / dt - a.vz) * k8; }
    a.lx = x; a.lz = z; a.aim += angDiff(a.aim, aim) * k8;
    const v = Math.min(6, Math.hypot(a.vx, a.vz)), sn = Math.sin(h), cs = Math.cos(h);
    a.cr += ((m.alive && m.pose === 1 ? (v > 1 ? 0.45 : 1) : 0) - a.cr) * k5; a.pr += ((m.alive && m.pose === 2 ? 1 : 0) - a.pr) * k5 * 0.8;
    // Palette: friendly cool olive, hostile warm brown, civilians mixed and light.
    const q = 0.88 + a.seed * 0.24; let cr = 0.31 * q, cg = 0.36 * q, cb = 0.31 * q;
    if (s.side === PLAYER) { cr = 0.125 * q; cg = 0.18 * q; cb = 0.19 * q; } else if (!civ) { cr = 0.24 * q; cg = 0.125 * q; cb = 0.07 * q; } else { const c = a.seed * 3; cr = c < 1 ? 0.62 : c < 2 ? 0.3 : 0.55; cg = c < 1 ? 0.56 : c < 2 ? 0.36 : 0.35; cb = c < 1 ? 0.46 : c < 2 ? 0.48 : 0.3; }
    let heat = 1.3;
    // Pelvis, spine direction and foot goals.
    let hx = x, hy: number, hz = z, ux: number, uy: number, uz: number, lie = 0;
    const flinch = Math.max(0, 1 - (T - m.hitT) * 4);
    if (!m.alive) {
      if (!a.dead) { a.dead = true; a.dt = 0; a.dx = a.dy = a.dz = 0; a.dvx = m.kx * 0.8 + a.vx * 0.6; a.dvz = m.kz * 0.8 + a.vz * 0.6; a.vy = m.ky; a.dir = Math.hypot(m.kx, m.kz) > 0.6 ? Math.atan2(m.kx, m.kz) + (a.seed - 0.5) * 1.4 : h + a.seed * 6.28; a.style = m.ky > 1.5 ? 2 : a.seed > 0.5 ? 1 : 0; }
      a.dt += dt; heat = Math.exp(-(T - m.deadT) / 16) * 0.9 + 0.1;
      a.dx += a.dvx * dt; a.dz += a.dvz * dt; a.dy += a.vy * dt; a.vy -= 9.8 * dt;
      if (a.dy <= 0) { a.dy = 0; a.vy = a.vy < -3 ? -a.vy * 0.22 : 0; const f = Math.exp(-dt * 6); a.dvx *= f; a.dvz *= f; }
      hx += a.dx; hz += a.dz;
      const t0 = a.style === 2 ? 0.35 : a.style === 1 ? 0.75 : 0.55, t = clamp(a.dt / t0, 0, 1);
      // Style 1 drops to the knees first, then topples.
      const kn = a.style === 1 ? clamp(t * 2.2, 0, 1) : t; lie = a.style === 1 ? clamp(t * 1.8 - 0.8, 0, 1) ** 2 : t * t;
      const bounce = t >= 1 ? Math.exp(-(a.dt - t0) * 9) * Math.sin((a.dt - t0) * 22) * 0.05 : 0;
      hy = w.t.height(hx, hz) + a.dy + S * (lerp(lerp(0.9, 0.48, kn), 0.14, lie) + bounce);
      const an = lie * 1.53; ux = Math.sin(a.dir) * Math.sin(an); uz = Math.cos(a.dir) * Math.sin(an); uy = Math.cos(an);
      const sink = clamp((T - m.deadT - 22) / 4, 0, 1); hy -= sink * 0.6;
    } else {
      const lean = 0.05 + clamp(v * 0.055, 0, 0.3) + a.cr * 0.26 + (s.supp > 45 ? 0.16 : 0), side = Math.sin(T * 1.3 + a.seed * 9) * 0.02 + flinch * 0.28 * (a.seed - 0.5);
      const ln = lerp(lean, 1.42, a.pr);
      ux = sn * Math.sin(ln) + cs * side; uz = cs * Math.sin(ln) - sn * side; uy = Math.cos(ln);
      const sp = Math.min(0.12, Math.hypot(a.l.x - a.r.x, a.l.z - a.r.z) * 0.11);
      hy = y0 + S * (lerp(0.9 - a.cr * 0.36, 0.17, a.pr)) - sp + Math.sin(T * 2.1 + a.seed * 20) * 0.006;
    }
    const mm = a.pr, rx = cs, rz = -sn;
    // Feet stay planted until the hip leaves them behind, then swing to a predicted landing spot.
    for (let q2 = 0; q2 < 2; q2++) {
      const f = q2 ? a.r : a.l, o = q2 ? a.l : a.r, sd = (q2 ? 1 : -1) * 0.11 * S, nx = x + rx * sd + (a.cr > 0.5 && q2 ? -sn * 0.42 : 0) * S * a.cr, nz = z + rz * sd + (a.cr > 0.5 && q2 ? -cs * 0.42 : 0) * S * a.cr;
      if (!m.alive || mm > 0.4) { f.x = f.tx = nx; f.z = f.tz = nz; f.t = 1; continue; }
      if (f.t >= 1) {
        const off = Math.hypot(f.x - nx, f.z - nz), stride = 0.2 + v * 0.105;
        if (off > stride * S && (o.t >= 1 || (v > 2.6 && o.t > 0.55)) || off > 1.6) { f.t = 0; f.fx = f.x; f.fz = f.z; f.d = clamp(0.4 - v * 0.045, 0.2, 0.36); }
      }
      if (f.t < 1) {
        f.t = Math.min(1, f.t + dt / f.d); const rem = (1 - f.t) * f.d, ahead = rem + (0.16 + v * 0.008); f.tx = nx + a.vx * ahead; f.tz = nz + a.vz * ahead;
        const e = f.t * f.t * (3 - 2 * f.t); f.x = lerp(f.fx, f.tx, e); f.z = lerp(f.fz, f.tz, e); f.y = w.t.height(f.x, f.z) + Math.sin(f.t * Math.PI) * (0.1 + v * 0.05) * S;
      } else f.y = s.garrison >= 0 ? y0 : w.t.height(f.x, f.z);
    }
    const swing = ((a.r.x - a.l.x) * sn + (a.r.z - a.l.z) * cs) * 0.4;
    // Shoulders: counter-rotate against the hips and turn toward the aim.
    const armed = !civ && m.alive, eng = armed && (T - s.contactT < 3 || T - m.fireT < 2 || m.pose > 0), tw = m.alive ? clamp(angDiff(h, a.aim), -1.1, 1.1) * (eng ? 0.8 : 0.3) - swing * 0.6 : a.seed;
    const th = h + tw, tsx = Math.sin(th), tcx = Math.cos(th), trx = tcx, trz = -tsx;
    // Torso front direction must stay square to the spine.
    this.boneUp(hx, hy, hz, ux, uy, uz, tsx, 0, tcx, cr, cg, cb, heat);
    const cx = hx + ux * 0.46 * S, cy = hy + uy * 0.46 * S, cz = hz + uz * 0.46 * S;
    const ha = m.alive ? h + clamp(angDiff(h, a.aim), -1.4, 1.4) * (eng ? 1 : 0.6 + Math.sin(T * 0.7 + a.seed * 30) * 0.35) : th, hu = m.alive ? lerp(1, 0.35, mm) : 0.05;
    this.head(cx + ux * 0.06 * S, cy + uy * 0.06 * S, cz + uz * 0.06 * S, ux * (1 - hu), lerp(uy, 1, hu), uz * (1 - hu), Math.sin(ha), Math.cos(ha), cr, cg, cb, heat);
    // Legs.
    for (let q2 = 0; q2 < 2; q2++) {
      const sd = (q2 ? 1 : -1) * 0.1 * S, f = q2 ? a.r : a.l, ax = hx + rx * sd, az = hz + rz * sd; let bx = f.x, by = f.y + 0.1 * S, bz = f.z, px = sn, py = 0.15, pz = cs;
      if (!m.alive || mm > 0.4) {
        const k = m.alive ? mm : lie, sp = (q2 ? 1 : -1) * (0.12 + a.seed * 0.22), len = (0.8 - a.seed * 0.2 * q2) * S, ex = hx - ux / (Math.hypot(ux, uz) + 0.01) * len + rx * sp * S, ez = hz - uz / (Math.hypot(ux, uz) + 0.01) * len + rz * sp * S;
        const gx = lerp(ax, ex, k), gz = lerp(az, ez, k); bx = gx; bz = gz; by = Math.max(w.t.height(gx, gz) + 0.08 * S, lerp(hy - 0.8 * S, hy - 0.05, k)) + (m.alive ? 0 : a.dy * 0.3); py = 0.6; if (!m.alive) { px = Math.sin(a.dir + sp * 6); pz = Math.cos(a.dir + sp * 6); }
      }
      joint(ax, hy, az, bx, by, bz, L1 * S, L2 * S, px, py, pz); const kx = K.x, ky = K.y, kz = K.z;
      const tr = civ ? 0.25 : cr * 0.92, tg = civ ? 0.24 : cg * 0.92, tb = civ ? 0.24 : cb * 0.92;
      this.bone(this.b.thigh, ax, hy, az, kx, ky, kz, sn, 0, cs, tr, tg, tb, heat); this.bone(this.b.shin, kx, ky, kz, bx, by, bz, sn, 0.2, cs, tr, tg, tb, heat);
    }
    // Weapon and arms.
    const shy = cy - uy * 0.02 * S, slx = cx - trx * 0.2 * S, slz = cz - trz * 0.2 * S, srx = cx + trx * 0.2 * S, srz = cz + trz * 0.2 * S;
    let rhx: number, rhy: number, rhz: number, lhx: number, lhy: number, lhz: number;
    if (armed) {
      const rc = Math.max(0, 1 - (T - m.fireT) * 9), up = eng ? 1 : 0.0, ay = lerp(h - 0.75, a.aim, up), pit = lerp(-0.55, 0.0, up) + rc * 0.05, dx = Math.sin(ay) * Math.cos(pit), dy = Math.sin(pit), dz = Math.cos(ay) * Math.cos(pit);
      const bk = -rc * 0.06, wx = cx + trx * 0.1 * S * (1 - up * 0.2) + dx * (0.24 + bk) * S, wy = cy + lerp(-0.18, 0.09, up) * S + dy * 0.2 * S + (mm > 0.4 ? 0.06 : 0), wz = cz + trz * 0.1 * S * (1 - up * 0.2) + dz * (0.24 + bk) * S;
      const bt = s.kind === 'mg' && i === 0 ? this.b.mg : (s.kind === 'at' || s.kind === 'manpads') && i === 0 ? this.b.tube : this.b.rifle, rx2 = dz, rz2 = -dx, rn = Math.hypot(rx2, rz2) + 1e-5, X = rx2 / rn, Z = rz2 / rn;
      bt.tint(bt.basis(X * S, 0, Z * S, (dy * Z - dz * 0) * S, (dz * X - dx * Z) * S, (dx * 0 - dy * X) * S, dx * S, dy * S, dz * S, wx, wy, wz), 1, 1, 1, 0.6 + rc);
      rhx = wx - dx * 0.02; rhy = wy - 0.1 * S; rhz = wz - dz * 0.02; lhx = wx + dx * 0.32 * S; lhy = wy + dy * 0.32 * S - 0.05 * S; lhz = wz + dz * 0.32 * S;
    } else if (m.alive) {
      const sw = swing * 1.2 + (s.supp > 30 ? 0.4 : 0); rhx = srx + sn * -sw * S + rx * 0.05; rhz = srz + cs * -sw * S; rhy = shy - 0.5 * S + Math.abs(sw) * 0.2; lhx = slx + sn * sw * S - rx * 0.05; lhz = slz + cs * sw * S; lhy = shy - 0.5 * S + Math.abs(sw) * 0.2;
    } else {
      const g = a.seed * 5; rhx = srx + Math.sin(a.dir + 1 + g) * 0.45 * S; rhz = srz + Math.cos(a.dir + 1 + g) * 0.45 * S; lhx = slx + Math.sin(a.dir - 1.4 - g) * 0.45 * S; lhz = slz + Math.cos(a.dir - 1.4 - g) * 0.45 * S;
      rhy = Math.max(w.t.height(rhx, rhz) + 0.08, shy - 0.45 * S); lhy = Math.max(w.t.height(lhx, lhz) + 0.08, shy - 0.4 * S);
    }
    joint(srx, shy, srz, rhx, rhy, rhz, A1 * S, A2 * S, trx * 0.5, -1, trz * 0.5); this.bone(this.b.arm, srx, shy, srz, K.x, K.y, K.z, tsx, 0, tcx, cr, cg, cb, heat); this.bone(this.b.fore, K.x, K.y, K.z, rhx, rhy, rhz, tsx, 0.3, tcx, cr, cg, cb, heat);
    joint(slx, shy, slz, lhx, lhy, lhz, A1 * S, A2 * S, -trx * 0.5, -1, -trz * 0.5); this.bone(this.b.arm, slx, shy, slz, K.x, K.y, K.z, tsx, 0, tcx, cr, cg, cb, heat); this.bone(this.b.fore, K.x, K.y, K.z, lhx, lhy, lhz, tsx, 0.3, tcx, cr, cg, cb, heat);
  }
  private boneUp(x: number, y: number, z: number, ux: number, uy: number, uz: number, fx: number, fy: number, fz: number, r: number, g: number, b: number, h: number): void {
    const n = Math.hypot(ux, uy, uz) + 1e-6; this.bone(this.b.torso, x, y, z, x - ux / n, y - uy / n, z - uz / n, fx, fy + 0.001, fz, r, g, b, h);
  }
  private head(x: number, y: number, z: number, ux: number, uy: number, uz: number, fx: number, fz: number, r: number, g: number, b: number, h: number): void {
    const n = Math.hypot(ux, uy, uz) + 1e-6; this.bone(this.b.head, x, y, z, x - ux / n, y - uy / n, z - uz / n, fx, 0.001, fz, r * 0.72, g * 0.72, b * 0.72, h);
  }
}
