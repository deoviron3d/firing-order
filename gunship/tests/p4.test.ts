import { describe, expect, it } from 'vitest';
import { generate, valid } from '../src/sim/mapgen';
import { createWorld, MISSIONS } from '../src/sim/mission';
import { botGunner } from '../src/sim/bot';
import { type World } from '../src/sim/world';

function play(id: string, guns: boolean, seed?: number): World {
  const { w } = createWorld(id, seed === undefined ? undefined : { seed }), st = { t: 0, id: 0 }; if (!guns) { w.cmds.push({ t: 'aim', x: 5, z: 5 }); if (id !== 'light') w.sides[0].auto = false; }
  for (let i = 0; i < 1600 * 30 && !w.over; i++) { if (guns) botGunner(w, st); w.step(); }
  console.log(id, guns ? 'bot' : 'idle', w.over, w.reason, `t=${w.time | 0} hull ${w.gs.hull | 0} kills ${w.gs.kills} ff ${w.gs.ffKills} civ ${w.gs.civKills} score ${w.sides.map((s) => s.score | 0)}`);
  return w;
}
describe('phase 4: missions', () => {
  for (const m of MISSIONS) {
    it(`${m.name} can be won`, () => { expect(play(m.id, true).over).toBe('win'); });
    it(`${m.name} can be lost`, () => { expect(play(m.id, false).over).toBe('lose'); });
  }
  it('100 seeds are all valid', () => {
    let worst = 0; const st = ['town', 'farmland', 'ridge'] as const;
    for (let i = 0; i < 100; i++) { const m = generate(1000 + i * 37, st[i % 3]!); expect(valid(m)).toBe(true); worst = Math.max(worst, m.tries); }
    console.log('most rerolls', worst); expect(worst).toBeLessThan(20);
  });
  it('flares beat a missile when timed, not when wasted', () => {
    for (const good of [true, false]) {
      const { w } = createWorld('light'), g = w.gs; w.squads.length = 0; w.mission = null; w.step();
      const s = w.spawn(1, 'manpads', 256, 256); s.order = 'hold'; let popped = false;
      if (!good) w.cmds.push({ t: 'flare' });
      for (let i = 0; i < 900; i++) { const q = w.missiles.find((k) => k.on); if (good && q && !popped && Math.hypot(q.x - g.x, q.y - g.y, q.z - g.z) < 300) { popped = true; w.cmds.push({ t: 'flare' }); } w.step(); if (w.time > 25) break; }
      expect(g.hull < 100).toBe(!good);
    }
  });
  it('fuel sends the aircraft away and back', () => { const { w } = createWorld('light'); w.mission = null; w.gs.fuel = 1; for (let i = 0; i < 60; i++) w.step(); expect(w.gs.away).toBeGreaterThan(50); for (let i = 0; i < 1810; i++) w.step(); expect(w.gs.away).toBe(0); expect(w.gs.fuel).toBeGreaterThan(400); });
});
