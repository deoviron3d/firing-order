import { CIV, ECON, type UnitKind } from './data';
import { canBuy, canPlace, has, UNIT_CAP } from './economy';
import { type Point, type Squad, type World } from './world';

const SUPPORT: readonly UnitKind[] = ['eng', 'mortar', 'manpads', 'sam', 'convoy', 'civ', 'zu'];

/** Strategic AI for one side. Uses the same commands and the same fog as a player. */
export function stepCommander(w: World, side: 0 | 1): void {
  const s = w.sides[side];
  if (!s.auto || w.over || w.time < s.thinkT) return;
  s.thinkT = w.time + 3;
  const foe = (1 - side) as 0 | 1, home = w.map.hq[side]!;
  const mine = w.squads.filter((q) => q.side === side && !q.dead);
  const seen = w.squads.filter((q) => !q.dead && q.side === foe && w.knows(side, q));
  const load = new Map<Point, number>();
  for (const q of mine) if (!SUPPORT.includes(q.kind)) for (const p of w.points) if (Math.hypot(q.ox - p.x, q.oz - p.z) < 24) load.set(p, (load.get(p) ?? 0) + (q.def.vehicle ? 1.5 : 1));
  const threat = (p: Point): number => seen.filter((e) => Math.hypot(e.x - p.x, e.z - p.z) < 70).reduce((a, e) => a + (e.def.armor === 'heavy' ? 2.5 : e.def.vehicle ? 1.5 : 1), 0);

  for (const q of mine) {
    if (w.time < q.manualT || q.rout) continue;
    if (!q.def.vehicle && q.n / q.def.n < 0.4 && q.order !== 'retreat' && Math.hypot(q.x - home[0], q.z - home[1]) > 45 && s.supply > 25) { w.cmds.push({ t: 'order', side, ids: [q.id], k: 'retreat', x: 0, z: 0, manual: false }); continue; }
    const healing = q.n < q.def.n * 0.8 && s.supply > 16 && Math.hypot(q.x - home[0], q.z - home[1]) < 50;
    if (q.order === 'retreat' || healing || q.pi < q.path.length) continue;
    if (SUPPORT.includes(q.kind)) { if (q.kind !== 'eng' && q.kind !== 'sam' && q.kind !== 'convoy') support(w, side, q); continue; }
    const here = w.points.find((p) => Math.hypot(p.x - q.x, p.z - q.z) < ECON.cap);
    if (here && (here.owner !== side || here.contested)) continue;
    let best: Point | null = null, bs = -1e9;
    for (const p of w.points) {
      const d = Math.hypot(p.x - q.x, p.z - q.z), th = threat(p), l = load.get(p) ?? 0;
      let v = p.owner === side ? (p.contested || th > 0 ? 12 + th * 2 : 1) : p.owner === foe ? 11 : 13;
      v -= d / 38 + Math.max(0, l - th) * 3.2;
      if (p === here) v += 1.5;
      if (v > bs) { bs = v; best = p; }
    }
    if (!best || best === here) continue;
    load.set(best, (load.get(best) ?? 0) + 1);
    const a = w.rng.range(0, 6.28), r = w.rng.range(4, 15);
    w.cmds.push({ t: 'order', side, ids: [q.id], k: 'attack', x: best.x + Math.cos(a) * r, z: best.z + Math.sin(a) * r, manual: false });
  }
  if (s.cp >= ECON.artyCost + 10 && w.time > s.artyT) {
    for (const e of seen) {
      if (e.def.vehicle && e.m[0]!.spd > 1) continue;
      const near = seen.filter((o) => Math.hypot(o.x - e.x, o.z - e.z) < 16).length;
      if (near < 2 && e.garrison < 0) continue;
      if (w.squads.some((o) => !o.dead && (o.side === side || o.side === CIV) && Math.hypot(o.x - e.x, o.z - e.z) < 34)) continue;
      w.cmds.push({ t: 'arty', side, x: e.x, z: e.z }); s.artyT = w.time + 40; break;
    }
  }
  buy(w, side, mine, seen);
}

function support(w: World, side: 0 | 1, q: Squad): void {
  let best = w.map.hq[side]!, bd = 1e9; const f = w.map.hq[1 - side]!;
  for (const p of w.points) if (p.owner === side && !p.contested) { const d = Math.hypot(p.x - f[0], p.z - f[1]); if (d < bd) { bd = d; best = [p.x, p.z]; } }
  if (Math.hypot(q.ox - best[0], q.oz - best[1]) > 32) w.cmds.push({ t: 'order', side, ids: [q.id], k: 'hold', x: best[0] + w.rng.range(-14, 14), z: best[1] + w.rng.range(-14, 14), manual: false });
}

function buy(w: World, side: 0 | 1, mine: Squad[], seen: Squad[]): void {
  const s = w.sides[side]; if (s.queue.length > 1) return;
  const n = (k: UnitKind): number => mine.filter((q) => q.kind === k).length + s.queue.filter((q) => q.kind === k).length;
  const pending = w.sites.some((q) => q.side === side && !q.done), h = w.map.hq[side]!, dir = side ? 1 : -1;
  const build = (k: 'barracks' | 'motor' | 'mortarpit' | 'sandbag', cost: number): boolean => {
    if (pending || s.supply < cost) return false;
    for (let i = 0; i < 8; i++) {
      let x = h[0] + w.rng.range(-34, 34), z = h[1] + w.rng.range(-34, 34);
      if (k === 'sandbag') { const p = w.points.filter((q) => q.owner === side); if (!p.length) return false; const q = w.rng.pick(p); x = q.x + dir * -9 + w.rng.range(-5, 5); z = q.z + dir * 9 + w.rng.range(-5, 5); }
      if (!canPlace(w, side, k, x, z)) { w.cmds.push({ t: 'build', side, kind: k, x, z, dir: w.rng.int(2) }); return true; }
    }
    return false;
  };
  const eng = n('eng');
  if (eng < 1 && !canBuy(w, side, 'eng')) { w.cmds.push({ t: 'buy', side, kind: 'eng' }); return; }
  if (eng && !has(w, side, 'barracks')) { build('barracks', 100); return; }
  if (eng && mine.length >= 5 && !has(w, side, 'motor')) { build('motor', 170); if (s.supply < 260) return; }
  if (eng && mine.length >= 8 && !has(w, side, 'mortarpit') && build('mortarpit', 230)) return;
  if (mine.length + s.queue.length >= UNIT_CAP) { if (s.supply > 400 && w.sites.length < 40) build('sandbag', 300); return; }
  const armor = seen.filter((e) => e.def.vehicle).length;
  const want: [UnitKind, number][] = [['rifle', 5 - n('rifle')], ['mg', 2.4 - n('mg')], ['at', 0.8 + armor * 0.8 - n('at')], ['truck', 0.9 - n('truck')], ['apc', 1.6 - n('apc')], ['tank', 1.9 - n('tank')], ['mortar', 0.9 - n('mortar')]];
  if (side === 1 && w.opts.gunship) want.push(['manpads', (w.time > 100 ? 1.5 : 0) - n('manpads')], ['zu', (w.time > 60 ? 1.7 : 0) - n('zu')]);
  want.sort((a, b) => b[1] - a[1]);
  for (const [k, v] of want) { if (v <= 0) break; if (!canBuy(w, side, k)) { w.cmds.push({ t: 'buy', side, kind: k }); return; } if (canBuy(w, side, k) === 'Not enough supply' && v > 1) return; }
}
