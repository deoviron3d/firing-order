import { CIV, DT, ENEMY, G, PLAYER, SHELLS, type Side, UNITS } from './data';
import { angDiff, clamp } from './rng';
import { fire } from './ballistics';
import { los } from './vision';
import { type Member, type Squad, type World } from './world';

/** 0..0.75 damage and hit reduction against a threat direction, read from the ground itself. */
export function coverAt(w: World, x: number, z: number, tx: number, tz: number): number {
  const dx = tx - x, dz = tz - z, l = Math.hypot(dx, dz) + 0.01, h = w.t.height(x, z);
  let c = w.t.obstacle(x, z) >= 0.4 ? 0.25 : 0;
  for (const d of [1.3, 2.6]) {
    const px = x + (dx / l) * d, pz = z + (dz / l) * d, b = w.t.buildingAt(px, pz);
    const top = b && !b.dead ? 3 : w.t.height(px, pz) + w.t.obstacle(px, pz) - h;
    c = Math.max(c, top >= 0.85 ? 0.72 : top >= 0.4 ? 0.45 : 0);
  }
  return c;
}

const hostile = (a: Squad, b: Squad): boolean => b.side !== CIV && a.side !== b.side;

/** Multiplier for small arms against armour. */
function pierce(a: Squad, b: Squad): number {
  if (b.def.armor === 'inf') return 1;
  if (a.kind === 'apc') return b.def.armor === 'light' ? 0.6 : 0.1;
  if (b.def.armor === 'heavy') return 0;
  return a.kind === 'mg' || a.kind === 'truck' || a.kind === 'zu' || a.kind === 'tank' ? 0.25 : 0.1;
}

function pickTarget(w: World, s: Squad): Squad | null {
  let best: Squad | null = null, bs = -1e9;
  for (const e of w.squads) {
    if (e.dead || !hostile(s, e) || !w.knows(s.side, e)) continue;
    const d = Math.hypot(e.x - s.x, e.z - s.z), r = s.def.range * (s.garrison >= 0 ? 1.1 : 1);
    if (d > r || (s.def.shell === 'mortar' && d < 45)) continue;
    let q = 60 - d * 0.5 - e.supp * 0.1;
    if (s.def.shell === 'rocket' || s.def.shell === 'tank') q += e.def.armor === 'heavy' ? 45 : e.def.armor === 'light' ? 32 : 0;
    else if (pierce(s, e) < 0.05 && s.def.shell !== 'mortar') q -= 60;
    if (e.id === s.otgt) q += 50;
    if (e.id === s.target) q += 8;
    if (q <= bs) continue;
    if (s.def.shell !== 'mortar' && !los(w, s.x, s.y + 1.8 + (s.garrison >= 0 ? 3 : 0), s.z, e.x, e.y + 1.4, e.z, 5)) continue;
    bs = q; best = e;
  }
  return best;
}

function think(w: World, s: Squad): void {
  const T = w.time;
  if (s.side === CIV) { civThink(w, s); return; }
  const t = pickTarget(w, s);
  s.target = t ? t.id : 0;
  if (t) { if (T - s.contactT > 12 && s.side === PLAYER) w.radio(w.rng.pick(['Contact!', 'Taking fire, engaging.', 'Contact front!']), 0); s.contactT = T; t.contactT = Math.max(t.contactT, T - 1); }
  // Morale and rout.
  if (!s.def.vehicle) {
    if (!s.rout && s.morale < 20 && s.garrison < 0) {
      s.rout = true; const h = w.map.hq[s.side]!; w.order(s, 'retreat', h[0] + w.rng.range(-12, 12), h[1] + w.rng.range(-12, 12));
      if (s.side === PLAYER) w.radio(`${s.def.name} ${s.id} is breaking!`, 1);
    } else if (s.rout && s.morale > 48) { s.rout = false; if (s.order === 'retreat') { s.order = 'hold'; s.path.length = 0; s.ox = s.ax; s.oz = s.az; } }
  }
  const moving = s.pi < s.path.length;
  if (s.def.vehicle) return;
  if (s.garrison >= 0) {
    const b = w.building(s.garrison);
    if (!b || b.dead) w.leave(s);
    return;
  }
  if (s.wantBld >= 0 && !moving && s.order !== 'suppress') {
    const b = w.building(s.wantBld);
    const taken = w.squads.some((q) => q !== s && !q.dead && q.garrison === s.wantBld && q.side !== s.side);
    if (b && !b.dead && !taken && Math.hypot(clamp(s.x, b.x, b.x + b.nx * 4) - s.x, clamp(s.z, b.z, b.z + b.nz * 4) - s.z) < 12) { enter(w, s); return; }
    s.wantBld = -1;
  }
  const fighting = T - s.contactT < 3 && !s.rout;
  if (fighting) {
    const e = w.squad(s.target);
    if (s.order === 'attack' && moving && T > s.boundT) {
      // Fire and movement: half the squad goes forward while the rest shoot.
      s.boundT = T + 3.5; s.bound ^= 1;
      if (e && s.supp < 45 && Math.hypot(e.x - s.x, e.z - s.z) > 32) advance(s, 11);
      s.coverT = 0;
    }
    if (T > s.coverT) {
      s.coverT = T + 6;
      const tx = e ? e.x : s.ox, tz = e ? e.z : s.oz;
      for (let i = 0; i < s.m.length; i++) if (s.m[i]!.alive && (s.order !== 'attack' || !moving || (i & 1) === s.bound)) takeCover(w, s, s.m[i]!, tx, tz);
    }
  } else if (!moving && s.order !== 'idle' && T > s.coverT) {
    s.coverT = T + 20;
    const o = w.map.hq[1 - s.side]!;
    for (const m of s.m) if (m.alive) takeCover(w, s, m, o[0], o[1]);
  }
}

function advance(s: Squad, d: number): void {
  while (d > 0 && s.pi < s.path.length) {
    const dx = s.path[s.pi]! - s.ax, dz = s.path[s.pi + 1]! - s.az, l = Math.hypot(dx, dz);
    if (l <= d) { s.ax += dx; s.az += dz; s.pi += 2; d -= l; } else { s.ax += (dx / l) * d; s.az += (dz / l) * d; d = 0; }
  }
}

function takeCover(w: World, s: Squad, m: Member, tx: number, tz: number): void {
  let best = -1e9;
  for (let i = 0; i < 11; i++) {
    const a = w.rng.range(0, 6.283), r = i === 0 ? 0 : w.rng.range(1.5, 10), x = i === 0 ? m.x : s.ax + Math.cos(a) * r, z = i === 0 ? m.z : s.az + Math.sin(a) * r;
    if (!w.t.inside(x, z, 4) || w.t.obstacle(x, z) > 0.7) continue;
    const b = w.t.buildingAt(x, z); if (b && !b.dead) continue;
    let q = coverAt(w, x, z, tx, tz) * 12 - Math.hypot(x - m.x, z - m.z) * 0.25 - Math.hypot(x - s.ax, z - s.az) * 0.15;
    for (const o of s.m) if (o !== m && o.alive && Math.hypot(o.gx - x, o.gz - z) < 1.6) q -= 4;
    if (q > best) { best = q; m.gx = x; m.gz = z; }
  }
}

export function enter(w: World, s: Squad): void {
  const b = w.building(s.wantBld)!; s.garrison = b.id; s.path.length = 0; s.pi = 0;
  let i = 0;
  for (const m of s.m) {
    if (!m.alive) continue;
    const e = i % 4, f = w.rng.range(0.15, 0.85), lv = Math.floor(i / 4) % b.ny;
    m.x = m.px = b.x + (e === 0 ? 0.5 : e === 1 ? b.nx * 4 - 0.5 : f * b.nx * 4);
    m.z = m.pz = b.z + (e === 2 ? 0.5 : e === 3 ? b.nz * 4 - 0.5 : f * b.nz * 4);
    m.y = m.py = b.y + lv * 3.2 + 0.2; m.gx = m.x; m.gz = m.z; m.cover = 0.75; i++;
  }
  s.x = s.ax = b.x + b.nx * 2; s.z = s.az = b.z + b.nz * 2;
  if (s.side === PLAYER) w.radio('Building secured.', 0);
}

function civThink(w: World, s: Squad): void {
  if (s.garrison >= 0) return;
  const flee = w.time - s.fleeT < 12, moving = s.pi < s.path.length;
  if ((!moving && w.rng.next() < (flee ? 0.6 : 0.06)) || (flee && w.time - s.repathT > 6)) {
    const a = w.rng.range(0, 6.28), r = flee ? w.rng.range(35, 70) : w.rng.range(10, 30);
    const x = clamp(s.x + Math.cos(a) * r, 20, 490), z = clamp(s.z + Math.sin(a) * r, 20, 490);
    s.order = 'move'; s.ox = x; s.oz = z; w.repath(s);
  }
}

function speedOf(w: World, s: Squad): number {
  if (s.def.vehicle) return s.def.speed;
  const p = s.supp > 80 && !s.rout ? 0 : s.supp > 50 ? 0.55 : 1;
  return s.def.speed * p * (s.order === 'retreat' || s.rout || w.time - s.fleeT < 8 ? 1.35 : 1);
}

function stepInfantry(w: World, s: Squad): void {
  const T = w.time;
  if (s.garrison >= 0) { for (const m of s.m) { m.px = m.x; m.py = m.y; m.pz = m.z; m.ph = m.h; m.paim = m.aim; m.spd = 0; } shoot(w, s); return; }
  const fighting = T - s.contactT < 3 && !s.rout && s.side !== CIV;
  const push = s.order === 'move' || s.order === 'retreat' || s.order === 'build' || s.side === CIV;
  const spd = speedOf(w, s), moving = s.pi < s.path.length;
  const halt = fighting && (!push || s.supp > 55);
  let lag = 0, n = 0;
  for (const m of s.m) if (m.alive) { lag += Math.hypot(m.x - s.ax, m.z - s.az); n++; }
  lag /= Math.max(1, n);
  if (moving && !halt && lag < 8) advance(s, spd * DT);
  const dir = moving ? Math.atan2(s.path[s.pi]! - s.ax, s.path[s.pi + 1]! - s.az) : s.m[0]!.h;
  const cs = Math.cos(dir), sn = Math.sin(dir), tgt = s.target ? w.squad(s.target) : null;
  let i = 0;
  for (const m of s.m) {
    m.px = m.x; m.py = m.y; m.pz = m.z; m.ph = m.h; m.paim = m.aim;
    if (!m.alive) { if (T - m.deadT > 1) m.y = Math.min(m.y, w.t.height(m.x, m.z)); continue; }
    const idx = i++;
    if (moving && !halt) { const fx = ((idx % 3) - 1) * 3.1 + Math.sin(s.id + idx * 2.3) * 0.7, fz = -Math.floor(idx / 3) * 3.4 + Math.cos(s.id * 2 + idx) * 0.9; m.gx = s.ax + cs * fx + sn * fz; m.gz = s.az - sn * fx + cs * fz; }
    const dx = m.gx - m.x, dz = m.gz - m.z, d = Math.hypot(dx, dz);
    const want = d > 0.5 ? Math.min(spd * (d > 6 ? 1.25 : 1), d * 2.2) : 0;
    m.spd += (want - m.spd) * 0.16; if (m.spd < 0.05) m.spd = 0;
    let face = m.h;
    if (m.spd > 0 && d > 0.05) {
      const base = Math.atan2(dx, dz); let go = false;
      for (const o of [0, 0.6, -0.6, 1.2, -1.2, 1.9, -1.9]) {
        const a = base + (idx & 1 ? o : -o), nx = m.x + Math.sin(a) * (m.spd * DT + 0.4), nz = m.z + Math.cos(a) * (m.spd * DT + 0.4), b = w.t.buildingAt(nx, nz);
        if (m.stuck < 2.5 && ((b && !b.dead) || w.t.obstacle(nx, nz) > 1.5 || !w.t.inside(nx, nz))) continue;
        const vault = w.t.obstacle(nx, nz) > 0.7 ? 0.5 : 1;
        m.x += Math.sin(a) * m.spd * DT * vault; m.z += Math.cos(a) * m.spd * DT * vault; face = a; go = true; break;
      }
      m.stuck = go && Math.hypot(m.x - m.px, m.z - m.pz) > m.spd * DT * 0.3 ? Math.max(0, m.stuck - DT) : m.stuck + DT;
      if (m.stuck > 4) m.stuck = 0;
    }
    m.y = w.t.height(m.x, m.z);
    const still = m.spd < 0.4;
    if (tgt) { const a = Math.atan2(tgt.x - m.x, tgt.z - m.z); m.aim += angDiff(m.aim, a) * 0.18; if (still) face = m.aim; }
    else m.aim += angDiff(m.aim, face) * 0.12;
    m.h += clamp(angDiff(m.h, face), -7 * DT, 7 * DT);
    m.pose = s.side === CIV ? (T - s.fleeT < 4 && still ? 2 : 0) : s.supp > 80 ? 2 : still && (fighting || s.order === 'hold') ? (m.cover > 0.6 ? 1 : fighting && (idx + s.id) % 3 === 0 ? 2 : 1) : s.supp > 40 ? 1 : 0;
    if ((w.tick + idx) % 15 === 0) { const q = tgt ?? null; m.cover = coverAt(w, m.x, m.z, q ? q.x : w.map.hq[s.side === ENEMY ? 0 : 1]![0], q ? q.z : w.map.hq[s.side === ENEMY ? 0 : 1]![1]); }
  }
  if (s.side !== CIV) shoot(w, s);
}

/** High-angle solution for a fixed muzzle speed, or 0 when out of reach. */
export function lob(v: number, d: number, dy: number): number {
  const v2 = v * v, q = v2 * v2 - G * (G * d * d + 2 * dy * v2);
  return q < 0 ? 0 : Math.atan((v2 + Math.sqrt(q)) / (G * d));
}

function shoot(w: World, s: Squad): void {
  const T = w.time, def = s.def, sup = s.order === 'suppress' && !s.target;
  if (s.supp > 80 && !def.vehicle && w.rng.next() < 0.85) return;
  const e = s.target ? w.squad(s.target) : null;
  if ((!e || e.dead) && !sup) return;
  const tx = e ? e.x : s.ox, tz = e ? e.z : s.oz, dist = Math.hypot(tx - s.x, tz - s.z);
  if (dist > def.range * 1.15) return;
  const q = 1 - clamp((s.supp - 15) / 120, 0, 0.75);
  for (let i = 0; i < s.m.length; i++) {
    const m = s.m[i]!;
    if (!m.alive) continue;
    m.cd -= DT; m.shellCd -= DT;
    const run = m.spd > 1.2 && !def.vehicle;
    if (def.shell && m.shellCd <= 0 && !run && (i === 0 || def.shell === 'mortar' && i === s.m.findIndex((k) => k.alive))) {
      const useful = def.shell === 'mortar' || sup || (e !== null && (e.def.vehicle || e.garrison >= 0 || def.shell === 'tank'));
      if (useful && Math.abs(angDiff(m.aim, Math.atan2(tx - m.x, tz - m.z))) < 0.2 && launch(w, s, m, e, tx, tz)) { m.shellCd = def.shellCd * w.rng.range(0.85, 1.25); m.fireT = T; continue; }
    }
    if (def.rof <= 0 || m.cd > 0) continue;
    m.cd = (1 / def.rof) * w.rng.range(0.6, 1.4);
    if (def.vehicle || s.kind === 'mg') { s.burst++; if (s.burst > 14) { s.burst = 0; m.cd = w.rng.range(0.9, 1.9); } }
    const my = m.y + (def.vehicle ? 2.3 : m.pose === 2 ? 0.4 : m.pose === 1 ? 1 : 1.5);
    const p = e ? pierce(s, e) : 0;
    if (e && p === 0) continue;
    m.fireT = T;
    let bx = tx + w.rng.gauss() * 2.4, bz = tz + w.rng.gauss() * 2.4, by = w.t.height(bx, bz) + 0.3;
    if (e) {
      let k = e.m[w.rng.int(e.m.length)]!; if (!k.alive) k = e.m.find((v) => v.alive) ?? k;
      const cover = e.garrison >= 0 ? 0.8 : k.cover;
      const chance = def.acc * q * (1.35 - clamp(dist / def.range, 0, 1)) * (run ? 0.35 : 1) * (e.def.vehicle ? 2.4 : (1 - cover) * (k.pose === 2 ? 0.6 : k.pose === 1 ? 0.85 : 1) * (k.spd > 2 ? 0.8 : 1));
      if (w.rng.next() < chance) { bx = k.x; bz = k.z; by = k.y + 1; const l = dist + 0.1; w.hurt(e, k, def.dmg * p * w.rng.range(0.7, 1.4), false, s.side, ((k.x - m.x) / l) * 1.4, 0.4, ((k.z - m.z) / l) * 1.4); e.morale -= 0.25; }
      e.supp = Math.min(100, e.supp + def.supp * (e.def.vehicle ? 0.05 : e.garrison >= 0 ? 0.45 : 1 - cover * 0.4));
    } else for (const c of w.squads) if (!c.dead && hostile(s, c) && !c.def.vehicle && Math.hypot(c.x - tx, c.z - tz) < 11) c.supp = Math.min(100, c.supp + def.supp * 0.8);
    w.emit('small', s.kind, m.x, my, m.z, s.side, 0, bx, by, bz);
  }
}

function launch(w: World, s: Squad, m: Member, e: Squad | null, tx: number, tz: number): boolean {
  const kind = s.def.shell!, v = SHELLS[kind].speed, y0 = m.y + (s.def.vehicle ? 2.4 : 1.5);
  const k = e ? (e.m.find((o) => o.alive) ?? e.m[0]!) : null;
  let x = k ? k.x : tx, z = k ? k.z : tz; const y = (k ? k.y : w.t.height(tx, tz)) + (e?.def.vehicle ? 1.1 : 0.2);
  if (kind === 'mortar') {
    x += w.rng.gauss() * 5; z += w.rng.gauss() * 5;
    const d = Math.hypot(x - m.x, z - m.z), a = lob(v, d, y - y0); if (!a || d < 40) return false;
    for (const f of w.squads) if (!f.dead && f.side === s.side && Math.hypot(f.x - x, f.z - z) < 16) return false;
    const c = Math.cos(a) * v; fire(w, kind, s.side, false, m.x, y0, m.z, ((x - m.x) / d) * c, Math.sin(a) * v, ((z - m.z) / d) * c);
  } else {
    const d = Math.hypot(x - m.x, z - m.z), tt = d / v;
    if (k) { x += ((k.x - k.px) / DT) * tt; z += ((k.z - k.pz) / DT) * tt; }
    const er = 0.012 + s.supp * 0.0002, dx = x - m.x, dz = z - m.z, dy = y - y0 + 0.5 * G * tt * tt;
    fire(w, kind, s.side, false, m.x + (dx / d) * 2.6, y0 + (dy / d) * 2.6, m.z + (dz / d) * 2.6, (dx / d + w.rng.gauss() * er) * v, (dy / d + w.rng.gauss() * er * 0.5) * v, (dz / d + w.rng.gauss() * er) * v);
  }
  w.emit('shell', kind, m.x, y0, m.z, s.side, 0, x, y, z);
  return true;
}

function stepVehicle(w: World, s: Squad): void {
  const m = s.m[0]!, d = s.def;
  m.px = m.x; m.py = m.y; m.pz = m.z; m.ph = m.h; m.paim = m.aim;
  if (!m.alive) return;
  const tgt = s.target ? w.squad(s.target) : null;
  let want = 0;
  if (s.pi < s.path.length) {
    const dx = s.path[s.pi]! - m.x, dz = s.path[s.pi + 1]! - m.z, l = Math.hypot(dx, dz);
    if (l < (s.pi + 2 >= s.path.length ? 2 : 4.5)) s.pi += 2;
    else {
      const a = Math.atan2(dx, dz), da = angDiff(m.h, a);
      m.h += clamp(da, -1.5 * DT, 1.5 * DT); want = d.speed * clamp(1.15 - Math.abs(da) * 1.1, 0.08, 1);
      if (tgt && s.order === 'attack' && Math.hypot(tgt.x - m.x, tgt.z - m.z) < d.range * 0.72 && pierce(s, tgt) + (d.shell ? 1 : 0) > 0) want = 0;
      for (const o of w.squads) {
        if (o === s || o.dead || !o.def.vehicle || o.id > s.id && o.side === s.side) continue;
        const ox = o.m[0]!.x - m.x, oz = o.m[0]!.z - m.z, od = Math.hypot(ox, oz);
        if (od < 9 && (ox * Math.sin(m.h) + oz * Math.cos(m.h)) / od > 0.6) want = 0;
      }
    }
  }
  m.spd += clamp(want - m.spd, -9 * DT, 3.5 * DT);
  if (want > 1 && m.spd < 0.4) m.stuck += DT; else m.stuck = 0;
  const nx = m.x + Math.sin(m.h) * m.spd * DT, nz = m.z + Math.cos(m.h) * m.spd * DT, b = w.t.buildingAt(nx + Math.sin(m.h) * 2, nz + Math.cos(m.h) * 2);
  if (b && !b.dead) { m.spd *= 0.8; m.stuck += DT * 2; if (m.stuck > 2) { m.x -= Math.sin(m.h) * 0.12; m.z -= Math.cos(m.h) * 0.12; if (m.stuck > 4) { m.stuck = 0; s.ax = m.x; s.az = m.z; w.repath(s); } } }
  else if (w.t.inside(nx, nz, 4)) { m.x = nx; m.z = nz; }
  if (m.spd > 1) crush(w, m.x, m.z);
  m.y = w.t.height(m.x, m.z); s.ax = m.x; s.az = m.z;
  const a = tgt ? Math.atan2(tgt.x - m.x, tgt.z - m.z) : s.order === 'suppress' ? Math.atan2(s.ox - m.x, s.oz - m.z) : m.h;
  m.aim += clamp(angDiff(m.aim, a), -1.4 * DT, 1.4 * DT);
  if (tgt === null || Math.abs(angDiff(m.aim, a)) < 0.25) shoot(w, s);
}
/** Vehicles knock over low walls. */
function crush(w: World, x: number, z: number): void {
  const c = w.t.cell(x, z);
  if (c >= 0 && w.t.obst[c]! > 1) { w.t.obst[c] = 0.2; for (const q of w.t.walls) if (q.alive && Math.abs(q.x - x) < 1.6 && Math.abs(q.z - z) < 1.6) { q.alive = false; w.t.tRev++; } w.renav(x, z, 2); }
}

export function stepSquads(w: World): void {
  for (const s of w.squads) {
    if (s.dead) { for (const m of s.m) { m.px = m.x; m.py = m.y; m.pz = m.z; m.ph = m.h; m.paim = m.aim; } continue; }
    s.supp = Math.max(0, s.supp - DT * (s.garrison >= 0 ? 11 : 7));
    const h = s.side === CIV ? null : w.map.hq[s.side]!, home = h !== null && Math.hypot(h[0] - s.x, h[1] - s.z) < 50;
    s.morale = clamp(s.morale + DT * (home ? 5 : w.time - s.contactT > 6 ? 1.6 : 0.3), 0, 100);
    if ((w.tick + s.id * 7) % 10 === 0) think(w, s);
    if (s.def.vehicle) stepVehicle(w, s); else stepInfantry(w, s);
    let x = 0, y = 0, z = 0, n = 0;
    for (const m of s.m) if (m.alive) { x += m.x; y += m.y; z += m.z; n++; }
    if (n) { s.x = x / n; s.y = y / n; s.z = z / n; }
    if (s.pi >= s.path.length && s.path.length) { s.path.length = 0; s.pi = 0; if (s.order === 'move' || s.order === 'attack' || s.order === 'retreat') { s.order = 'hold'; s.coverT = 0; } }
    if (home && w.time - s.contactT > 8 && s.side !== CIV) heal(w, s);
  }
}
/** Squads near their HQ replace losses for supply. */
function heal(w: World, s: Squad): void {
  s.healT += DT; if (s.healT < 4) return; s.healT = 0;
  const sd = w.sides[s.side as Side & (0 | 1)];
  for (const m of s.m) if (m.alive && m.hp < s.def.hp) m.hp = Math.min(s.def.hp, m.hp + s.def.hp * 0.2);
  if (s.def.vehicle || s.n >= UNITS[s.kind].n || sd.supply < 8 || !w.opts.economy) return;
  const m = s.m.find((q) => !q.alive); if (!m) return;
  sd.supply -= 8; m.alive = true; m.hp = s.def.hp; m.x = m.px = m.gx = s.ax; m.z = m.pz = m.gz = s.az; m.y = m.py = w.t.height(m.x, m.z); m.stuck = 0; s.n++;
}
