import { generate } from '../src/sim/mapgen';
import { setupMatch } from '../src/sim/mission';
import { World } from '../src/sim/world';
declare const process: { argv: string[] };
const [a, b] = [Number(process.argv[2]), Number(process.argv[3])];
for (let s = a; s < b; s++) {
  const st = (['town', 'farmland', 'ridge'] as const)[s % 3]!, w = new World(generate(s, st), s, { gunship: false, auto: [true, true], economy: true, fog: true });
  w.mission = { id: 'skirmish', objective: '', detail: '', t: 0, limit: 1500, wave: 0, convoy: [], arrived: 0, patrol: [], goal: 300, armed: false };
  setupMatch(w, 1); while (!w.over) w.step();
  console.log(s, st, w.over, w.time | 0, w.sides.map((q) => `${q.score | 0}/${q.kills}k/${q.supply | 0}s`).join(' '), w.squads.filter((q) => !q.dead).map((q) => (q.side ? 'e' : 'f') + q.kind).sort().join(' '));
}
