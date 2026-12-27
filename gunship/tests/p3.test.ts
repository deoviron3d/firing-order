import { describe, expect, it } from 'vitest';
import { explode } from '../src/sim/ballistics';
import { addSmoke, dig } from '../src/sim/destruct';
import { coverAt } from '../src/sim/units';
import { los } from '../src/sim/vision';
import { createWorld } from '../src/sim/mission';

const fresh = () => { const { w } = createWorld('overwatch'); w.squads.length = 0; w.mission = null; return w; };
describe('phase 3: destruction', () => {
  it('a crater changes height, path cost and cover', () => {
    const w = fresh(); let x = 0, z = 0;
    for (let a = 60; a < 450 && !x; a += 6) for (let b = 60; b < 450; b += 6) if (w.t.slope(a, b) < 0.05 && !w.t.trees.some((t) => Math.hypot(t.x - a, t.z - b) < 14) && !w.t.walls.some((t) => Math.hypot(t.x - a, t.z - b) < 14) && !w.t.buildings.some((t) => Math.hypot(t.x + 8 - a, t.z + 8 - b) < 30)) { x = a; z = b; break; }
    const h = w.t.height(x, z), sum = (): number => { let s = 0; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) s += w.nav.cost[1][w.nav.idx(x + i * 4, z + j * 4)]!; return s; };
    const c0 = sum(), k0 = coverAt(w, x, z, x + 50, z);
    for (let i = 0; i < 3; i++) explode(w, '105', x, w.t.height(x, z), z, 0, false);
    expect(w.t.height(x, z)).toBeLessThan(h - 1.5); expect(sum()).toBeGreaterThan(c0); expect(coverAt(w, x + 2, z, x + 50, z)).toBeGreaterThan(k0);
  });
  it('buildings lose chunks, then collapse into passable rubble', () => {
    const w = fresh(), b = w.t.buildings.find((q) => q.ny >= 3)!, cx = b.x + b.nx * 2, cz = b.z + b.nz * 2; let n = 0;
    expect(w.nav.cost[0][w.nav.idx(cx, cz)]).toBe(255);
    explode(w, '40', b.x + 1, b.y + 1, b.z + 1, 0, false); explode(w, '40', b.x + 1, b.y + 1, b.z + 1, 0, false); explode(w, '40', b.x + 1, b.y + 1, b.z + 1, 0, false);
    expect(b.alive).toBeLessThan(b.total); expect(b.dead).toBe(false);
    while (!b.dead && n++ < 12) explode(w, '105', cx, b.y + 1, cz, 0, false);
    console.log('105s to collapse', n, 'floors', b.ny);
    expect(b.dead).toBe(true); expect(w.nav.cost[0][w.nav.idx(cx, cz)]).toBeLessThan(255);
  });
  it('smoke blocks sight, then clears', () => {
    const w = fresh(); const y = w.t.maxH + 5; expect(los(w, 200, y, 200, 260, y, 200)).toBe(true);
    w.wind = [0, 0]; addSmoke(w, 230, w.t.height(230, 200) + 3, 200, 9, 8); for (let i = 0; i < 24; i++) w.step(); expect(los(w, 200, y, 200, 260, y, 200)).toBe(false);
    for (let i = 0; i < 300; i++) w.step(); expect(los(w, 200, y, 200, 260, y, 200)).toBe(true);
  });
  it('a trench gives cover from its side', () => { const w = fresh(), p = w.map.points[1]!; dig(w, p[0], p[1], 0); expect(coverAt(w, Math.round(p[0] / 2) * 2, Math.round(p[1] / 2) * 2, p[0], p[1] + 60)).toBeGreaterThan(0.4); });
  it('pools stay bounded under a 1000-shell barrage', () => {
    const w = fresh(); for (let i = 0; i < 1000; i++) { explode(w, i % 2 ? '105' : 'arty', w.rng.range(20, 490), 10, w.rng.range(20, 490), 0, false); if (i % 4 === 0) w.step(); }
    expect(w.smokes.length).toBeLessThanOrEqual(70); expect(w.fires.length).toBeLessThanOrEqual(36); expect(w.ev.length).toBeLessThanOrEqual(1502);
    for (const h of w.t.h) if (!Number.isFinite(h)) throw new Error('bad height');
  });
});
