import { DT, type Side, type UnitKind } from './data';
import { generate, type MapStyle } from './mapgen';
import { place } from './economy';
import { type Squad, World } from './world';

export type TimeOfDay = 'dawn' | 'day' | 'dusk' | 'night';
export type Weather = 'clear' | 'haze' | 'rain';
export interface MissionDef { id: string; name: string; brief: string; style: MapStyle; seed: number; time: TimeOfDay; weather: Weather }
export const MISSIONS: readonly MissionDef[] = [
  { id: 'light', name: 'First Light', brief: 'Learn the guns. Destroy every hostile. Friendlies carry strobes; do not hit them.', style: 'farmland', seed: 11, time: 'dawn', weather: 'clear' },
  { id: 'overwatch', name: 'Overwatch', brief: 'Get at least two supply trucks through the town. Civilians are on the streets.', style: 'town', seed: 24, time: 'day', weather: 'haze' },
  { id: 'hill', name: 'Hill 402', brief: 'Take and hold the points. Build the base. First to 300, or destroy the enemy HQ.', style: 'ridge', seed: 37, time: 'dusk', weather: 'clear' },
  { id: 'blackout', name: 'Blackout', brief: 'Night. Heavy air defence. Destroy every AA site and take the town centre.', style: 'town', seed: 52, time: 'night', weather: 'clear' },
  { id: 'skirmish', name: 'Skirmish', brief: 'A new map every seed. First to 300, or destroy the enemy HQ.', style: 'farmland', seed: 1, time: 'day', weather: 'clear' },
];
export interface MissionState { id: string; objective: string; detail: string; t: number; limit: number; wave: number; convoy: number[]; arrived: number; patrol: { id: number; a: [number, number]; b: [number, number] }[]; goal: number; armed: boolean }
export interface SkirmishOpts { seed: number; style: MapStyle; time: TimeOfDay; weather: Weather; hard: number }
const NAMES = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo'];

export function createWorld(id: string, sk?: Partial<SkirmishOpts>): { w: World; def: MissionDef } {
  const base = MISSIONS.find((m) => m.id === id) ?? MISSIONS[0]!;
  const def: MissionDef = { ...base, seed: sk?.seed ?? base.seed, style: sk?.style ?? base.style, time: sk?.time ?? base.time, weather: sk?.weather ?? base.weather };
  const map = generate(def.seed, def.style), econ = def.id === 'hill' || def.id === 'skirmish' || def.id === 'blackout';
  const w = new World(map, def.seed, { gunship: true, auto: [true, true], economy: econ, fog: true });
  w.mission = { id: def.id, objective: '', detail: '', t: 0, limit: 0, wave: 0, convoy: [], arrived: 0, patrol: [], goal: 300, armed: false };
  setup(w, def, sk?.hard ?? 1);
  return { w, def };
}

/** Bases, points and starting forces for a full match. */
export function setupMatch(w: World, hard: number): void {
  const m = w.map;
  m.points.forEach((p, i) => w.points.push({ x: p[0], z: p[1], owner: 2, prog: 0, contested: false, name: NAMES[i]! }));
  for (const s of [0, 1] as const) {
    const h = m.hq[s]!, d = s ? 1 : -1;
    place(w, s, 'hq', h[0] + d * 22, h[1] - d * 12, 0, true);
    place(w, s, 'barracks', h[0] + d * 6, h[1] - d * 30, 0, true);
    const kinds: UnitKind[] = ['rifle', 'rifle', 'mg', 'eng', 'truck'];
    kinds.forEach((k, i) => { const q = w.spawn(s, k, h[0] + (i - 2) * 9 * -d, h[1] + d * -4 + (i % 2) * 7); q.order = 'hold'; });
    w.sides[s].supply = s ? 160 + 110 * hard : 260;
  }
}

function group(w: World, side: Side, x: number, z: number, kinds: UnitKind[], r = 16): Squad[] {
  return kinds.map((k) => { const s = w.spawn(side, k, x + w.rng.range(-r, r), z + w.rng.range(-r, r)); s.order = 'hold'; s.ox = s.x; s.oz = s.z; return s; });
}

function setup(w: World, def: MissionDef, hard: number): void {
  const p = w.map.points, m = w.mission!, h = w.map.hq;
  if (def.id === 'light') {
    group(w, 0, p[3]![0], p[3]![1], ['rifle'], 4);
    group(w, 2, p[1]![0] - 30, p[1]![1] - 20, ['civ'], 6);
    group(w, 1, p[0]![0], p[0]![1], ['rifle', 'mg', 'truck'], 14);
    group(w, 1, p[2]![0], p[2]![1], ['rifle', 'rifle', 'apc'], 14);
    group(w, 1, p[4]![0], p[4]![1], ['rifle', 'truck', 'tank'], 16);
    w.squads.filter((s) => s.side === 1).forEach((s, i) => { if (i % 3 !== 1) { const a = i * 2.1; m.patrol.push({ id: s.id, a: [s.x, s.z], b: [s.x + Math.cos(a) * 45, s.z + Math.sin(a) * 45] }); } });
    m.limit = 480; w.gs.gun = 1; w.gs.aimX = p[0]![0]; w.gs.aimZ = p[0]![1]; w.gs.tx = w.gs.cx = p[0]![0]; w.gs.tz = w.gs.cz = p[0]![1];
    w.radio('Weapons free on hostiles. Watch for strobes.', 2);
  } else if (def.id === 'overwatch') {
    const r = w.map.nav.find(h[0]![0], h[0]![1], h[1]![0], h[1]![1], 1)!;
    for (let i = 0; i < 4; i++) { const s = w.spawn(0, 'convoy', h[0]![0] - i * 7 + 10, h[0]![1] + i * 7 - 10); m.convoy.push(s.id); }
    group(w, 0, h[0]![0] + 14, h[0]![1] - 22, ['apc', 'rifle'], 5);
    for (let i = 0; i < 5; i++) group(w, 2, p[0]![0] + w.rng.range(-60, 60), p[0]![1] + w.rng.range(-60, 60), ['civ'], 4);
    for (const f of [0.38, 0.5, 0.62, 0.8]) {
      let i = Math.floor((r.length / 2) * f) * 2; i = Math.min(i, r.length - 2);
      const a = w.rng.range(0, 6.28); group(w, 1, r[i]! + Math.cos(a) * 34, r[i + 1]! + Math.sin(a) * 34, f === 0.5 ? ['rifle', 'at', 'mg'] : ['rifle', 'at'], 9);
    }
    m.limit = 420;
  } else if (def.id === 'blackout') {
    setupMatch(w, 0.5 * hard); w.sides[0].supply = 420;
    for (const [i, k] of [[0, 'sam'], [4, 'sam'], [2, 'zu'], [1, 'zu'], [0, 'manpads'], [2, 'manpads'], [0, 'zu'], [4, 'zu'], [1, 'manpads']] as [number, UnitKind][]) group(w, 1, p[i]![0], p[i]![1], [k], 24);
    // Sites wake one at a time, so the opening is a warning and not a wall of missiles.
    w.squads.filter((s) => s.kind === 'sam' || s.kind === 'zu' || s.kind === 'manpads').forEach((s, i) => { s.warnT = -14 - i * 9; });
    group(w, 1, p[0]![0], p[0]![1], ['rifle', 'rifle', 'mg', 'at'], 26); group(w, 1, p[1]![0], p[1]![1], ['rifle'], 12); group(w, 1, p[2]![0], p[2]![1], ['rifle', 'mg'], 12); group(w, 0, h[0]![0] + 25, h[0]![1] - 20, ['rifle', 'at', 'apc', 'tank'], 10);
    w.gs.cx = w.gs.tx = 190; w.gs.cz = w.gs.tz = 322; m.limit = 1080; m.goal = 1e9;
  } else { setupMatch(w, hard); m.limit = 1500; }
}

export function stepMission(w: World): void {
  const m = w.mission; if (!m || w.over) return;
  m.t += DT;
  const hq = (s: 0 | 1): boolean => w.sides[s].hq >= 0 && w.t.buildings[w.sides[s].hq]!.dead;
  const left = Math.max(0, m.limit - m.t), clock = `${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, '0')}`;
  if (w.tick % 60 === 0) for (const q of m.patrol) { const s = w.squad(q.id); if (s && !s.dead && s.pi >= s.path.length && w.time - s.contactT > 8 && s.supp < 5) { const d = Math.hypot(s.x - q.a[0], s.z - q.a[1]) < 15 ? q.b : q.a; w.order(s, 'move', d[0], d[1]); } }
  if (m.id === 'light') {
    const n = w.squads.filter((s) => s.side === 1 && !s.dead).length;
    m.objective = 'Destroy all hostiles'; m.detail = `${n} left  ${clock}`;
    if (n === 0) w.end('win', 'Area clear'); else if (left <= 0) w.end('lose', 'Out of time');
  } else if (m.id === 'overwatch') {
    const end = w.map.hq[1]!;
    if (m.wave === 0 && m.t > 12) { m.wave = 1; w.radio('Convoy rolling. Keep them off us.', 2); m.convoy.forEach((id) => { const s = w.squad(id); if (s) w.order(s, 'move', end[0], end[1]); }); w.squads.filter((s) => s.side === 0 && !m.convoy.includes(s.id)).forEach((s) => w.order(s, 'attack', end[0], end[1])); }
    if (m.wave < 4 && m.t > 40 + m.wave * 38) {
      m.wave++; const lead = m.convoy.map((i) => w.squad(i)).find((s) => s && !s.dead);
      if (lead) { const f = lead.path.length > lead.pi + 5 ? lead.pi + 4 : -1, x = f >= 0 ? lead.path[f]! : end[0], z = f >= 0 ? lead.path[f + 1]! : end[1], a = w.rng.range(0, 6.28); for (const s of group(w, 1, x + Math.cos(a) * 85, z + Math.sin(a) * 85, w.rng.next() < 0.5 ? ['rifle', 'at'] : ['truck', 'rifle'], 8)) w.order(s, 'attack', x, z); w.radio('More hostiles moving on the convoy!', 2); }
    }
    for (let i = m.convoy.length - 1; i >= 0; i--) { const s = w.squad(m.convoy[i]!); if (!s || s.dead) { m.convoy.splice(i, 1); w.radio('Truck lost!', 2); } else if (Math.hypot(s.x - end[0], s.z - end[1]) < 26) { m.convoy.splice(i, 1); m.arrived++; w.squads.splice(w.squads.indexOf(s), 1); w.radio('Truck is through.', 1); } }
    m.objective = 'Get 2 trucks through'; m.detail = `${m.arrived} through, ${m.convoy.length} rolling  ${clock}`;
    if (m.arrived + m.convoy.length < 2) w.end('lose', 'The convoy was destroyed'); else if (!m.convoy.length) w.end('win', 'Convoy delivered'); else if (left <= 0) w.end('lose', 'Out of time');
  } else if (m.id === 'blackout') {
    const n = w.squads.filter((s) => s.side === 1 && !s.dead && (s.kind === 'sam' || s.kind === 'zu' || s.kind === 'manpads')).length, c = w.points[0]!;
    m.objective = 'Destroy air defences, take Alpha'; m.detail = `${n} AA left  Alpha ${c.owner === 0 ? 'ours' : 'hostile'}  ${clock}`;
    if (hq(0)) w.end('lose', 'Our HQ was destroyed'); else if (hq(1) || (n === 0 && c.owner === 0)) w.end('win', 'The sky is ours'); else if (left <= 0) w.end('lose', 'Dawn broke before the town fell');
  } else {
    const a = w.sides[0].score, b = w.sides[1].score;
    m.objective = `First to ${m.goal}`; m.detail = `${Math.floor(a)} : ${Math.floor(b)}  ${clock}`;
    if (hq(1) || a >= m.goal) w.end('win', hq(1) ? 'Enemy HQ destroyed' : 'Ground held'); else if (hq(0) || b >= m.goal) w.end('lose', hq(0) ? 'Our HQ was destroyed' : 'The enemy held the ground');
    else if (left <= 0) w.end(a >= b ? 'win' : 'lose', 'Time');
  }
}
