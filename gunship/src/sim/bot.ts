import { CIV, GUNS, PLAYER, SHELLS } from './data';
import { type World } from './world';

/** Scripted gunner for tests, soak runs and the title screen. Uses only player commands. */
export function botGunner(w: World, state: { t: number; id: number }): void {
  const g = w.gs;
  if (w.missiles.some((m) => m.on && !m.decoy && m.kind === 'manpads' && Math.hypot(m.x - g.x, m.y - g.y, m.z - g.z) < 330)) w.cmds.push({ t: 'flare' });
  let e = w.squad(state.id);
  if (!e || e.dead || w.time > state.t) {
    let bs = -1e9; e = null; state.t = w.time + 6;
    for (const s of w.squads) {
      if (s.dead || s.side !== 1 || !w.knows(PLAYER, s)) continue;
      let q = -Math.hypot(s.x - g.aimX, s.z - g.aimZ) * 0.1 + (s.kind === 'sam' ? 90 : s.kind === 'manpads' || s.kind === 'zu' ? 50 : 0) + (w.time - s.contactT < 4 ? 15 : 0);
      if (w.squads.some((o) => !o.dead && o.side !== 1 && Math.hypot(o.x - s.x, o.z - s.z) < 14)) q -= 120;
      if (q > bs) { bs = q; e = s; }
    }
    state.id = e ? e.id : 0;
  }
  if (!e) {
    // Sweep the map for contacts.
    const p = w.map.points[Math.floor(w.time / 4) % 5]!, a = w.time * 0.9; w.cmds.push({ t: 'aim', x: p[0] + Math.cos(a) * 45, z: p[1] + Math.sin(a) * 45 }, { t: 'trigger', on: false }); return;
  }
  const m = e.m.find((q) => q.alive)!, gun = e.def.armor !== 'inf' || e.garrison >= 0 ? (g.guns[2]!.ammo > 0 ? 2 : 1) : g.guns[1]!.ammo > 0 && e.n > 2 ? 1 : 0;
  if (gun !== g.gun) w.cmds.push({ t: 'gun', i: gun });
  const t = Math.hypot(g.x - m.x, g.y, g.z - m.z) / SHELLS[GUNS[gun]!.kind].speed, k = 30;
  const tx = m.x + (m.x - m.px) * k * t, tz = m.z + (m.z - m.pz) * k * t;
  // Correct the aim by the pip error, as a player would.
  w.cmds.push({ t: 'aim', x: tx + clampErr(g.aimX - g.pipX), z: tz + clampErr(g.aimZ - g.pipZ) });
  const safe = !w.squads.some((o) => !o.dead && (o.side === PLAYER || o.side === CIV) && o.m.some((q) => q.alive && Math.hypot(q.x - g.pipX, q.z - g.pipZ) < SHELLS[GUNS[gun]!.kind].splash + 5));
  const on = safe && Math.hypot(g.pipX - tx, g.pipZ - tz) < 4;
  if (on !== g.trigger || gun === 2) w.cmds.push({ t: 'trigger', on });
}
const clampErr = (v: number): number => Math.max(-30, Math.min(30, v));
