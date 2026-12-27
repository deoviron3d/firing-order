import { CHUNK_HP, CIV, DT, ECON, type Side, STRUCTS, type StructKind, UNITS, type UnitKind } from './data';
import { fire } from './ballistics';
import { dig } from './destruct';
import { type Command, type Site, type World } from './world';

export const UNIT_CAP = 14;
const NEED: Partial<Record<UnitKind, StructKind>> = { rifle: 'barracks', mg: 'barracks', at: 'barracks', manpads: 'barracks', truck: 'motor', apc: 'motor', tank: 'motor', zu: 'motor', mortar: 'mortarpit' };

export function has(w: World, side: Side, kind: StructKind): boolean {
  return w.sites.some((s) => s.side === side && s.kind === kind && s.done && (s.b < 0 || !w.t.buildings[s.b]!.dead));
}
export function canBuy(w: World, side: 0 | 1, kind: UnitKind): string {
  const n = NEED[kind];
  if (n && !has(w, side, n)) return `Needs ${STRUCTS[n].name.toLowerCase()}`;
  if (w.sides[side].supply < UNITS[kind].cost) return 'Not enough supply';
  if (w.squads.filter((s) => s.side === side && !s.dead).length + w.sides[side].queue.length >= UNIT_CAP) return 'Unit cap reached';
  return '';
}
/** Buildings must stand near friendly ground and off other things. */
export function canPlace(w: World, side: 0 | 1, kind: StructKind, x: number, z: number): string {
  const d = STRUCTS[kind], h = w.map.hq[side]!;
  let near = Math.hypot(h[0] - x, h[1] - z) < 75;
  for (const p of w.points) if (p.owner === side && Math.hypot(p.x - x, p.z - z) < 45) near = true;
  if (!near) return 'Too far from friendly ground';
  if (w.sides[side].supply < d.cost) return 'Not enough supply';
  const hx = Math.max(4, d.nx * 2 + 2), hz = Math.max(4, d.nz * 2 + 2);
  for (let b = -hz; b <= hz; b += 2) for (let a = -hx; a <= hx; a += 2) { if (!w.t.inside(x + a, z + b, 8)) return 'Off the map'; const q = w.t.buildingAt(x + a, z + b); if (q && !q.dead) return 'Blocked'; }
  if (Math.hypot(h[0] - x, h[1] - z) < 14) return 'Keep the HQ clear';
  if (d.nx) for (const p of w.points) if (Math.hypot(p.x - x, p.z - z) < 14) return 'Keep the point clear';
  for (const s of w.sites) if (!s.done && Math.hypot(s.x - x, s.z - z) < 10) return 'Blocked';
  return '';
}

export function place(w: World, side: Side, kind: StructKind, x: number, z: number, dir: number, done: boolean): Site {
  const d = STRUCTS[kind], s: Site = { kind, x, z, side, prog: done ? 1 : 0, done: false, b: -1, dir, id: w.nextId++ };
  if (d.nx) {
    const b = w.t.addBuilding(x - d.nx * 2, z - d.nz * 2, d.nx, d.ny, d.nz, kind as 'hq', side, 5 + side, CHUNK_HP * (kind === 'hq' ? 7 : 2));
    b.progress = done ? 1 : 0.05; s.b = b.id; w.renav(x, z, 12);
    // Shove people out of the footprint.
    for (const q of w.squads) if (!q.dead) for (const m of q.m) if (w.t.buildingAt(m.x, m.z) === b) { m.x = x + (m.x < x ? -1 : 1) * (d.nx * 2 + 2); m.gx = m.x; }
  }
  w.sites.push(s); if (done) finish(w, s);
  return s;
}
function finish(w: World, s: Site): void {
  s.done = true; s.prog = 1;
  if (s.b >= 0) { w.t.buildings[s.b]!.progress = 1; w.t.bRev++; if (s.kind === 'hq') w.sides[s.side as 0 | 1].hq = s.b; }
  else if (s.kind === 'trench') dig(w, s.x, s.z, s.dir);
  else {
    const line = (x: number, z: number, dir: number): void => { const c = w.t.cell(x, z); if (c < 0 || w.t.obst[c]! > 1 || w.t.bld[c]! >= 0) return; w.t.obst[c] = 1.1; w.t.walls.push({ x: Math.floor(x / 2) * 2 + 1, z: Math.floor(z / 2) * 2 + 1, dir, kind: 2, alive: true }); };
    if (s.kind === 'sandbag') for (let a = -4; a <= 4; a += 2) line(s.x + (s.dir ? 0 : a), s.z + (s.dir ? a : 0), s.dir);
    else for (let a = -4; a <= 4; a += 2) { line(s.x + a, s.z - 5, 0); line(s.x + a, s.z + 5, 0); line(s.x - 5, s.z + a, 1); if (Math.abs(a) > 1) line(s.x + 5, s.z + a, 1); }
    w.t.tRev++; w.renav(s.x, s.z, 8);
  }
  w.emit('built', s.kind, s.x, w.t.height(s.x, s.z), s.z, s.side);
}

export function economyExec(w: World, c: Command): void {
  if (c.t === 'buy') {
    const s = w.sides[c.side as 0 | 1]; if (canBuy(w, c.side as 0 | 1, c.kind)) return;
    s.supply -= UNITS[c.kind].cost; s.queue.push({ kind: c.kind, t: UNITS[c.kind].build });
  } else if (c.t === 'build') {
    if (canPlace(w, c.side as 0 | 1, c.kind, c.x, c.z)) return;
    w.sides[c.side as 0 | 1].supply -= STRUCTS[c.kind].cost; place(w, c.side, c.kind, c.x, c.z, c.dir ?? 0, false);
    if (c.side === 0) w.radio('Engineers, new work order.', 0);
  } else if (c.t === 'arty') {
    const s = w.sides[c.side as 0 | 1]; if (s.cp < ECON.artyCost) return;
    s.cp -= ECON.artyCost; w.barrages.push({ x: c.x, z: c.z, side: c.side, t: 5, n: 8 });
    w.emit('arty', '', c.x, w.t.height(c.x, c.z), c.z, c.side);
    w.radio(c.side === 0 ? 'Battery firing. Splash in five.' : 'Incoming artillery! Get to cover!', 2);
  } else if (c.t === 'drop') {
    const s = w.sides[c.side as 0 | 1]; if (s.cp < ECON.dropCost) return;
    s.cp -= ECON.dropCost; const q = w.spawn(c.side, 'rifle', c.x, c.z); q.order = 'hold'; w.emit('spawn', 'drop', c.x, w.t.height(c.x, c.z), c.z, c.side);
    if (c.side === 0) w.radio('Reinforcements on the ground.', 1);
  }
}

export function stepEconomy(w: World): void {
  for (const i of [0, 1] as const) {
    const s = w.sides[i], own = w.points.filter((p) => p.owner === i && !p.contested).length;
    s.income = ECON.base + own * ECON.perPoint; s.supply = Math.min(900, s.supply + s.income * DT); s.cp = Math.min(100, s.cp + (ECON.cpRate + own * 0.08) * DT);
    s.score += own * DT * 0.35;
    const q = s.queue[0];
    if (q) { q.t -= DT; if (q.t <= 0) {
      s.queue.shift(); const h = w.map.hq[i]!;
      const n = w.spawn(i, q.kind, h[0] + w.rng.range(-12, 12), h[1] + (i ? 22 : -22) + w.rng.range(-4, 4)); n.order = 'hold'; n.ox = n.x; n.oz = n.z;
      w.emit('spawn', q.kind, n.x, n.y, n.z, i); if (i === 0) w.radio(`${UNITS[q.kind].name} ready.`, 0);
    } }
  }
  for (const p of w.points) {
    let a = 0, b = 0;
    for (const s of w.squads) if (!s.dead && s.side !== CIV && s.kind !== 'sam' && !s.rout && Math.hypot(s.x - p.x, s.z - p.z) < ECON.cap) { if (s.side === 0) a++; else b++; }
    p.contested = a > 0 && b > 0;
    if (p.contested || a + b === 0) continue;
    const dir = a > 0 ? -1 : 1, was = p.owner;
    p.prog = Math.max(-1, Math.min(1, p.prog + (dir * DT * Math.min(3, a + b)) / ECON.capTime));
    p.owner = p.prog <= -1 ? 0 : p.prog >= 1 ? 1 : (was === 0 && p.prog >= 0) || (was === 1 && p.prog <= 0) ? 2 : was;
    if (p.owner !== was) { w.emit('point', p.name, p.x, w.t.height(p.x, p.z), p.z, p.owner, was); if (p.owner === 0) w.radio(`${p.name} secured.`, 1); else if (was === 0) w.radio(`We lost ${p.name}!`, 1); }
  }
  for (const s of w.squads) {
    if (s.dead || s.kind !== 'eng') continue;
    if ((w.tick + s.id) % 15 === 0 && w.time > s.manualT && s.order !== 'retreat') {
      let best: Site | null = null, bd = 1e9;
      for (const q of w.sites) if (q.side === s.side && !q.done && (q.b < 0 || !w.t.buildings[q.b]!.dead)) { const d = Math.hypot(q.x - s.x, q.z - s.z); if (d < bd) { bd = d; best = q; } }
      if (best && bd > 17 && s.pi >= s.path.length) w.order(s, 'build', best.x, best.z);
    }
    for (const q of w.sites) if (q.side === s.side && Math.hypot(q.x - s.x, q.z - s.z) < 18) {
      if (q.done) {
        const b = q.b >= 0 ? w.t.buildings[q.b]! : null;
        if (b && !b.dead && w.tick % 30 === 0) for (let c = 0; c < b.total; c++) if (b.hp[c]! > 0) b.hp[c] = Math.min(CHUNK_HP * (q.kind === 'hq' ? 7 : 2), b.hp[c]! + 3 * s.n);
        continue;
      }
      if (q.b >= 0 && w.t.buildings[q.b]!.dead) continue;
      q.prog += (DT * s.n) / 4 / STRUCTS[q.kind].time;
      if (q.b >= 0) { w.t.buildings[q.b]!.progress = Math.max(0.05, q.prog); if (w.tick % 10 === 0) w.t.bRev++; }
      if (q.prog >= 1) { finish(w, q); if (q.side === 0) w.radio(`${STRUCTS[q.kind].name} finished.`, 0); }
      break;
    }
    if (w.tick % 30 === 0) for (const v of w.squads) if (!v.dead && v.side === s.side && v.def.vehicle && Math.hypot(v.x - s.x, v.z - s.z) < 14) v.m[0]!.hp = Math.min(v.def.hp, v.m[0]!.hp + 6 * s.n);
  }
  for (let i = w.barrages.length - 1; i >= 0; i--) {
    const b = w.barrages[i]!; b.t -= DT; if (b.t > 0) continue;
    const T = 3, x = b.x + w.rng.gauss() * 9, z = b.z + w.rng.gauss() * 9, y = w.t.height(Math.max(0, Math.min(511, x)), Math.max(0, Math.min(511, z)));
    const h = w.map.hq[b.side]!, dx = h[0] - x, dz = h[1] - z, l = Math.hypot(dx, dz) + 1, back = 110;
    // Starts high on the way down, timed to land at the mark.
    const vy = -(300 - 0.5 * 9.81 * T * T) / T;
    fire(w, 'arty', b.side, false, x + (dx / l) * back, y + 300, z + (dz / l) * back, (-dx / l) * back / T, vy, (-dz / l) * back / T);
    b.t = 0.55; if (--b.n <= 0) w.barrages.splice(i, 1);
  }
}
