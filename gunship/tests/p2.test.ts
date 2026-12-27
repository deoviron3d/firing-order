import { describe, expect, it } from 'vitest';
import { generate } from '../src/sim/mapgen';
import { setupMatch } from '../src/sim/mission';
import { World } from '../src/sim/world';

export function match(seed: number, style: 'town' | 'farmland' | 'ridge', max = 1500): World {
  const w = new World(generate(seed, style), seed, { gunship: false, auto: [true, true], economy: true, fog: true });
  w.mission = { id: 'skirmish', objective: '', detail: '', t: 0, limit: max, wave: 0, convoy: [], arrived: 0, patrol: [], goal: 300, armed: false };
  setupMatch(w, 1); return w;
}
const bare = (): World => { const w = match(5, 'farmland'); w.mission = null; w.squads.length = 0; w.sides[0].auto = w.sides[1].auto = false; return w; };
const run = (w: World, s: number): void => { for (let i = 0; i < s * 30; i++) w.step(); };
export function hash(w: World): number { let h = 7; for (const s of w.squads) for (const m of s.m) h = Math.imul(h ^ Math.round(m.x * 100) ^ (Math.round(m.z * 100) << 8) ^ Math.round(m.hp), 16777619); return h ^ Math.round(w.sides[0].score * 100); }

describe('phase 2: ground war', () => {
  it('AI vs AI finishes unattended on each map style', () => {
    for (const [seed, st] of [[3, 'town'], [4, 'farmland'], [6, 'ridge']] as const) {
      const w = match(seed, st); let t = 0, peak = 0;
      while (!w.over && w.tick < 1600 * 30) { const a = performance.now(); w.step(); const d = performance.now() - a; t += d; peak = Math.max(peak, d); }
      console.log(st, w.over, w.reason, `t=${w.time | 0}s score ${w.sides.map((s) => s.score | 0)} kills ${w.sides.map((s) => s.kills)} squads ${w.squads.filter((s) => !s.dead).length} avg ${(t / w.tick).toFixed(2)}ms peak ${peak.toFixed(1)}ms`);
      expect(w.over).not.toBe(''); expect(w.sides[0].kills + w.sides[1].kills).toBeGreaterThan(30);
      expect(t / w.tick).toBeLessThan(3);
    }
  });
  it('is deterministic', () => {
    const a = match(9, 'town'), b = match(9, 'town'); run(a, 120); run(b, 120); expect(hash(a)).toBe(hash(b));
  });
  it('move, retreat and suppress orders are carried out', () => {
    const w = bare(), h = w.map.hq[0]!, s = w.spawn(0, 'rifle', h[0], h[1]), p = w.map.points[3]!;
    w.cmds.push({ t: 'order', side: 0, ids: [s.id], k: 'move', x: p[0], z: p[1], manual: true }); run(w, 130);
    expect(Math.hypot(s.x - p[0], s.z - p[1])).toBeLessThan(16);
    const e = w.spawn(1, 'rifle', p[0] + 45, p[1] - 45); s.seen = [0, -999, -999]; e.order = 'hold';
    w.cmds.push({ t: 'order', side: 0, ids: [s.id], k: 'suppress', x: e.x, z: e.z, manual: true }); let mx = 0; for (let i = 0; i < 300; i++) { w.step(); mx = Math.max(mx, e.supp); }
    expect(mx).toBeGreaterThan(12);
    w.cmds.push({ t: 'order', side: 0, ids: [s.id], k: 'retreat', x: 0, z: 0, manual: true }); w.step(); expect(s.order).toBe('retreat');
  });
  it('fog hides unseen enemies and captures pay', () => {
    const w = bare(), h = w.map.hq, e = w.spawn(1, 'rifle', h[1]![0], h[1]![1]); w.spawn(0, 'rifle', w.points[0]!.x, w.points[0]!.z); run(w, 14);
    expect(w.knows(0, e)).toBe(false); expect(w.points[0]!.owner).toBe(0); expect(w.sides[0].income).toBeGreaterThan(w.sides[1].income);
  });
  it('heavy losses and shelling break a squad', () => {
    const w = bare(), s = w.spawn(1, 'rifle', 250, 250); s.morale = 15; run(w, 1); expect(s.rout).toBe(true);
  });
  it('engineers build what is ordered', () => {
    const w = bare(), h = w.map.hq[0]!; w.sides[0].supply = 500; w.spawn(0, 'eng', h[0], h[1]);
    w.cmds.push({ t: 'build', side: 0, kind: 'motor', x: h[0] + 34, z: h[1] - 4 }); run(w, 60);
    expect(w.sites.some((q) => q.kind === 'motor' && q.done)).toBe(true);
    w.cmds.push({ t: 'buy', side: 0, kind: 'tank' }); run(w, 25); expect(w.squads.some((q) => q.kind === 'tank')).toBe(true);
  });
});
