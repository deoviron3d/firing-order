import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { type Atmos, CONTROLS, DEFAULT, derive, drift, type Look, missionLook, parseAtmos, PRESETS } from '../src/render/atmos';
import { AU } from '../src/render/shared';

const rows = Object.values(CONTROLS).flat(), look: Look = { exposure: 1, night: 0, glow: 0, el: 0 };
const at = (a: Atmos): number[] => { const s = new THREE.Color(), m = new THREE.Color(), g = new THREE.Color(); derive(a, look, s, m, g); const f = AU.uFogC.value, d = AU.uSunD.value; return [s.r, s.g, s.b, m.r, m.g, m.b, g.r, f.r, look.exposure, look.glow, d.x, d.y, d.z]; };

describe('atmosphere', () => {
  it('presets and mission looks stay inside the sliders', () => {
    const all = { ...PRESETS, ...Object.fromEntries((['dawn', 'day', 'dusk', 'night'] as const).flatMap((t) => (['clear', 'haze', 'rain'] as const).map((w) => [`${t} ${w}`, missionLook(t, w, [1.5, -2])]))) };
    for (const [n, a] of Object.entries(all)) { expect(Object.keys(a).sort(), n).toEqual(Object.keys(DEFAULT).sort()); for (const [k, , lo, hi] of rows) { expect(a[k], `${n} ${k}`).toBeGreaterThanOrEqual(lo); expect(a[k], `${n} ${k}`).toBeLessThanOrEqual(hi); } }
  });
  it('a preset file reads back exactly', () => { for (const a of Object.values(PRESETS)) expect(parseAtmos(JSON.stringify(a))).toEqual(a); });
  it('bad files are refused and bad values held in range', () => {
    for (const t of ['', '[]', 'null', '3', '{}', '{"name":"x"}', '{"fog":"thick"}']) expect(() => parseAtmos(t), t).toThrow();
    const a = parseAtmos('{"fog":99,"rain":-4,"hour":null,"evil":1,"__proto__":{"x":1}}'); expect(a.fog).toBe(5); expect(a.rain).toBe(0); expect(a.hour).toBe(DEFAULT.hour); expect('evil' in a).toBe(false);
  });
  it('light runs smoothly through 24 hours in every preset', () => {
    for (const [n, p] of Object.entries(PRESETS)) {
      let prev = at({ ...p, hour: 0 });
      for (let m = 2; m <= 1440; m += 2) { const v = at({ ...p, hour: (m / 60) % 24 }); v.forEach((x, i) => { expect(Number.isFinite(x), `${n} ${m}`).toBe(true); if (i < 10) { expect(x).toBeGreaterThanOrEqual(0); expect(Math.abs(x - prev[i]!), `${n} minute ${m} value ${i}`).toBeLessThan(0.25); } }); expect(v[11]).toBeGreaterThan(0.1); prev = v; }
    }
  });
  it('the light only changes direction in the dark', () => {
    let d = at({ ...DEFAULT, hour: 0 });
    for (let m = 1; m <= 1440; m++) { const v = at({ ...DEFAULT, hour: (m / 60) % 24 }), turn = v[10]! * d[10]! + v[11]! * d[11]! + v[12]! * d[12]!; if (turn < 0.999) expect(Math.max(v[0]!, v[1]!, v[2]!), `minute ${m}`).toBeLessThan(0.05); d = v; }
  });
  it('noon is brighter than dusk, and dusk is warmer', () => { const n = at({ ...DEFAULT, hour: 12 }), d = at({ ...DEFAULT, hour: 18 }); expect(n[1]).toBeGreaterThan(d[1]!); expect(d[0]! / d[2]!).toBeGreaterThan(n[0]! / n[2]!); });
  it('the clock and wind move with time', () => { const a = { ...DEFAULT, hour: 23.99, clock: 6 }; derive(a, look, new THREE.Color(), new THREE.Color(), new THREE.Color()); const x = AU.uCl.value.x; drift(a, 1); expect(a.hour).toBeCloseTo(0.09, 2); expect(AU.uCl.value.x).not.toBe(x); });
});
