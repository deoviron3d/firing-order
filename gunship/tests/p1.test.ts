import { describe, expect, it } from 'vitest';
import { DT, G, GUNS, PLAYER, SHELLS } from '../src/sim/data';
import { fire, HIT, predict } from '../src/sim/ballistics';
import { createWorld } from '../src/sim/mission';
import { botGunner } from '../src/sim/bot';

describe('phase 1: guns', () => {
  it('impacts within 1 m of the pip for every gun, all around the orbit', () => {
    for (const gun of [0, 1, 2]) for (let a = 0; a < 8; a++) {
      const { w } = createWorld('light'), g = w.gs; w.squads.length = 0; w.mission = null; g.a = a * 0.785;
      const p = w.map.points[a % 5]!; w.cmds.push({ t: 'gun', i: gun }, { t: 'aim', x: p[0] + 7, z: p[1] - 4 }); w.step();
      const s = SHELLS[GUNS[gun]!.kind], dx = g.aimX - g.x, dy = w.t.height(g.aimX, g.aimZ) - g.y, dz = g.aimZ - g.z, l = Math.hypot(dx, dy, dz);
      const px = g.pipX, py = g.pipY, pz = g.pipZ;
      fire(w, GUNS[gun]!.kind, PLAYER, true, g.x, g.y, g.z, dx / l * s.speed, dy / l * s.speed, dz / l * s.speed);
      let hit = 1e9;
      for (let i = 0; i < 200 && hit > 1e8; i++) { w.step(); for (let k = 0; k < w.evN; k++) { const e = w.ev[k]!; if (e.k === 'boom') hit = Math.hypot(e.x - px, e.y - py, e.z - pz); } }
      expect(hit).toBeLessThan(1);
    }
  });
  it('drops by the closed-form amount', () => {
    const { w } = createWorld('light'), y = w.t.height(200, 200);
    expect(predict(w, 200, y + 100, 200, 0, 0, 0)).toBe(true);
    expect(HIT.t).toBeCloseTo(Math.sqrt(200 / G), 1); expect(DT).toBeCloseTo(1 / 30);
  });
  it('holds the first 105 shot when friendlies are close', () => {
    const { w } = createWorld('light'), f = w.squads.find((s) => s.side === 0)!, g = w.gs;
    w.cmds.push({ t: 'gun', i: 2 }, { t: 'aim', x: f.x + 15, z: f.z }); w.step(); w.step();
    expect(g.danger).toBe(true);
    w.cmds.push({ t: 'trigger', on: true }); w.step(); w.cmds.push({ t: 'trigger', on: false }); w.step();
    expect(g.guns[2]!.ammo).toBe(1);
    w.cmds.push({ t: 'trigger', on: true }); w.step(); expect(g.guns[2]!.ammo).toBe(0);
  });
  it('First Light can be cleared with the guns', () => {
    const { w } = createWorld('light'), st = { t: 0, id: 0 };
    for (let i = 0; i < 480 * 30 && !w.over; i++) { botGunner(w, st); w.step(); }
    console.log(w.over, w.reason, 't', w.time.toFixed(0), 'kills', w.gs.kills, 'ff', w.gs.ffKills);
    expect(w.over).toBe('win');
  });
});
