/** An effect is data: medium settings plus a stack of timed layers. */
export type Kind = 'burst' | 'jet' | 'ring' | 'sparks' | 'debris' | 'streamers' | 'embers' | 'shock';
export interface Layer { kind: Kind; on: boolean; t: number; dur: number; [k: string]: number | boolean | string }
export interface Medium { size: number; buoyancy: number; weight: number; turbulence: number; swirl: number; cooling: number; burn: number; soot: number; fade: number; expand: number; drag: number; density: number; detail: number; glow: number; windX: number; windZ: number }
export interface Effect { name: string; group: string; life: number; m: Medium; smoke: string; dust: string; flame: string; layers: Layer[] }

const M: Medium = { size: 26, buoyancy: 14, weight: 0.6, turbulence: 6, swirl: 0.5, cooling: 1.6, burn: 6, soot: 0.8, fade: 0.1, expand: 5, drag: 0.4, density: 1, detail: 0.7, glow: 1, windX: 0.6, windZ: 0.2 };
/** Fields every layer kind has, with its usual value. The editor builds its sliders from these. */
export const FIELDS: Record<Kind, Record<string, number>> = {
  burst: { n: 12, r: 0.95, scatter: 1.7, y: 0.9, speed: 24, up: 13, temp: 1.3, fuel: 1.5, smoke: 0.3, dust: 0 },
  jet: { r: 0.6, y: 0.3, speed: 10, pitch: 90, yaw: 0, temp: 0.8, fuel: 0.5, smoke: 0.4, dust: 0, pulse: 0.3 },
  ring: { n: 12, r: 0.9, radius: 1.6, speed: 18, up: 2, temp: 0, fuel: 0, smoke: 0, dust: 1.2 },
  sparks: { n: 400, speed: 30, cone: 80, size: 0.03, life: 1.2, heat: 1, bounce: 0.35, pitch: 90, yaw: 0 },
  debris: { n: 80, speed: 18, cone: 60, size: 0.14, life: 5, bounce: 0.3 },
  streamers: { n: 8, speed: 22, cone: 65, r: 0.35, temp: 0.7, smoke: 1.1, dust: 0, life: 1.1 },
  embers: { n: 200, speed: 3, spread: 1.5, size: 0.025, life: 3.5, rise: 3 },
  shock: { speed: 90, strength: 1 },
};
const L = (kind: Kind, t = 0, dur = 0.08, o: Record<string, number> = {}): Layer => ({ kind, on: true, t, dur, ...FIELDS[kind], ...o });
export const newLayer = (k: Kind): Layer => L(k);
const E = (group: string, name: string, life: number, m: Partial<Medium>, layers: Layer[], c: [string, string, string] = ['#4a4641', '#a08a6c', '#ffffff']): Effect => ({ name, group, life, m: { ...M, ...m }, smoke: c[0], dust: c[1], flame: c[2], layers });

export const PRESETS: Effect[] = [
  E('Explosions', 'Artillery shell', 7, {}, [L('burst'), L('ring', 0.02, 0.12), L('jet', 0, 0.16, { r: 1.2, speed: 26, temp: 0, fuel: 0, smoke: 0.2, dust: 2 }), L('streamers'), L('streamers', 0, 0.05, { n: 9, cone: 38, speed: 25, r: 0.55, dust: 1.6, temp: 0, life: 1 }), L('sparks', 0, 0.05, { n: 500 }), L('debris', 0, 0.05), L('shock')]),
  E('Explosions', 'Fuel fireball', 8, { size: 34, buoyancy: 22, burn: 2.2, cooling: 0.6, soot: 1.3, expand: 6 }, [L('burst', 0, 0.16, { n: 12, r: 1.7, scatter: 2.4, y: 1.6, speed: 15, up: 9, fuel: 3 }), L('burst', 0.22, 0.12, { n: 5, r: 1.3, scatter: 2.8, y: 2, speed: 12, up: 8, fuel: 2.4 }), L('ring', 0, 0.15, { dust: 0.5, radius: 2 }), L('embers', 0.2, 1, { n: 500, spread: 3 }), L('debris', 0, 0.05, { n: 40 }), L('shock', 0, 0.1, { speed: 60, strength: 0.7 })], ['#262320', '#a08a6c', '#ffffff']),
  E('Explosions', 'Air burst', 6, { buoyancy: 8 }, [L('burst', 0, 0.06, { y: 9, up: 0, speed: 30, n: 12, scatter: 1.2 }), L('streamers', 0, 0.05, { n: 14, y: 9, cone: 180, speed: 24 }), L('sparks', 0, 0.05, { n: 900, y: 9, cone: 180, speed: 36 }), L('shock', 0, 0.1, { y: 9 })]),
  E('Explosions', 'Demolition charge', 9, { size: 40, soot: 0.5, buoyancy: 9 }, [L('burst', 0, 0.06, { n: 6, r: 1.6, speed: 30 }), L('burst', 0.18, 0.06, { n: 6, r: 1.6, speed: 30, scatter: 5 }), L('ring', 0.05, 0.3, { n: 16, r: 1.6, radius: 3, speed: 24, dust: 1.6 }), L('debris', 0, 0.2, { n: 220, speed: 22, size: 0.24 }), L('streamers', 0, 0.05, { n: 10, speed: 28, r: 0.5 }), L('shock')], ['#5c564d', '#b0a48f', '#ffffff']),
  E('Explosions', 'Heavy blast', 14, { size: 150, buoyancy: 75, burn: 1.6, cooling: 0.5, soot: 0.6, expand: 2, turbulence: 12, fade: 0.03, drag: 0.2 }, [L('burst', 0, 0.35, { n: 8, r: 6, scatter: 3, y: 10, speed: 7, up: 34, fuel: 2.2 }), L('ring', 0.05, 0.6, { n: 16, r: 5, radius: 9, speed: 40, dust: 1.1 }), L('jet', 0.5, 4, { r: 4.5, y: 2, speed: 34, temp: 0.8, fuel: 0, smoke: 0.7, dust: 1.4 }), L('shock', 0, 0.1, { speed: 160 })], ['#57504a', '#a8937a', '#ffffff']),
  E('Impacts', 'Dirt hit', 4, { size: 9, buoyancy: 0, weight: 5, expand: 0, fade: 0.35 }, [L('streamers', 0, 0.05, { n: 16, cone: 34, speed: 10.5, r: 0.2, dust: 1.6, temp: 0, life: 0.75 }), L('jet', 0, 0.09, { r: 0.35, speed: 14, temp: 0, fuel: 0, smoke: 0, dust: 3 }), L('ring', 0, 0.08, { r: 0.3, radius: 0.4, speed: 6, dust: 1 }), L('debris', 0, 0.03, { n: 90, speed: 8, size: 0.05, cone: 40 })]),
  E('Impacts', 'Concrete hit', 4, { size: 8, buoyancy: 0, weight: 2, expand: 0, fade: 0.3 }, [L('burst', 0, 0.05, { n: 6, r: 0.35, scatter: 0.3, y: 0.3, speed: 9, up: 3, temp: 0, fuel: 0, smoke: 0, dust: 2.4 }), L('streamers', 0, 0.05, { n: 14, cone: 50, speed: 8, r: 0.16, dust: 1.5, temp: 0, life: 0.6 }), L('debris', 0, 0.03, { n: 150, speed: 9, size: 0.05, cone: 70 }), L('sparks', 0, 0.02, { n: 60, speed: 12, size: 0.012, life: 0.4 })], ['#8a8782', '#b9b4aa', '#ffffff']),
  E('Impacts', 'Metal ricochet', 2.5, { size: 7, buoyancy: 1, fade: 0.8, expand: 0 }, [L('sparks', 0, 0.03, { n: 700, speed: 17, size: 0.012, cone: 42, pitch: 55, life: 0.9, bounce: 0.55 }), L('burst', 0, 0.03, { n: 2, r: 0.2, scatter: 0.1, y: 0.2, speed: 5, up: 1, temp: 1.4, fuel: 0, smoke: 0.7 })], ['#8c8c90', '#a08a6c', '#ffffff']),
  E('Impacts', 'Water splash', 4, { size: 14, buoyancy: 0, weight: 9, expand: 0, fade: 0.5, detail: 0.9 }, [L('streamers', 0, 0.05, { n: 18, cone: 30, speed: 14, r: 0.28, dust: 1.7, temp: 0, life: 1 }), L('jet', 0, 0.16, { r: 0.7, speed: 20, temp: 0, fuel: 0, smoke: 0, dust: 3 }), L('ring', 0, 0.12, { r: 0.45, radius: 0.9, speed: 9, up: 7, dust: 1.6 })], ['#e8eef2', '#dfe9ee', '#ffffff']),
  E('Fire', 'Bonfire', 10, { size: 9, buoyancy: 13, burn: 2.4, cooling: 1.3, soot: 0.12, expand: 1, turbulence: 5, fade: 0.25, swirl: 0.7 }, [L('jet', 0, 99, { r: 0.75, y: 0.35, speed: 1.6, temp: 9, fuel: 7, smoke: 0.3, pulse: 0.6 }), L('embers', 0, 99, { n: 45, spread: 0.6, size: 0.012 })]),
  E('Fire', 'Flamethrower', 6, { size: 22, buoyancy: 5, burn: 1.8, cooling: 0.8, soot: 0.4, expand: 1.5, drag: 0.05 }, [L('jet', 0, 2.4, { r: 0.7, x: -9, y: 1.5, speed: 42, pitch: 8, temp: 18, fuel: 26, smoke: 1 }), L('embers', 0, 2.4, { n: 60, x: -2, spread: 3 })]),
  E('Fire', 'Muzzle blast', 2.5, { size: 12, buoyancy: 3, burn: 9, cooling: 2.4, soot: 0.5, fade: 0.5 }, [L('jet', 0, 0.05, { r: 0.4, x: -4, y: 2.2, speed: 55, pitch: 2, temp: 1.6, fuel: 2, smoke: 0.7 }), L('burst', 0, 0.04, { n: 4, r: 0.4, x: -3.4, y: 2.2, scatter: 0.5, speed: 14, up: 0, temp: 1.4, fuel: 1 }), L('ring', 0.02, 0.1, { r: 0.5, radius: 1.2, x: -3, speed: 7, dust: 0.5 }), L('sparks', 0, 0.03, { n: 160, x: -4, y: 2.2, pitch: 4, cone: 16, speed: 40, size: 0.015, life: 0.4 })], ['#8b8680', '#a08a6c', '#ffffff']),
  E('Smoke', 'Oil smoke column', 14, { size: 36, buoyancy: 15, burn: 2, cooling: 0.9, soot: 1.8, turbulence: 7, fade: 0.03, windX: 2.2 }, [L('jet', 0, 99, { r: 1.5, y: 0.6, speed: 4, temp: 6, fuel: 5, smoke: 5, pulse: 0.5 }), L('embers', 0, 99, { n: 30, spread: 1.5 })], ['#1d1b1a', '#a08a6c', '#ffffff']),
  E('Smoke', 'Smoke grenade', 10, { size: 14, buoyancy: 4, turbulence: 9, swirl: 0.8, fade: 0.04, windX: 1.1, expand: 0 }, [L('jet', 0, 7, { r: 0.32, y: 0.3, speed: 11, pitch: 62, temp: 0.4, fuel: 0, smoke: 9, pulse: 0.9 })], ['#c2503a', '#a08a6c', '#ffffff']),
  E('Smoke', 'Steam vent', 8, { size: 11, buoyancy: 12, turbulence: 12, swirl: 0.8, fade: 0.9, expand: 0, detail: 0.9, density: 0.6 }, [L('jet', 0, 99, { r: 0.3, y: 0.2, speed: 13, temp: 0.2, fuel: 0, smoke: 14 })], ['#eef1f3', '#a08a6c', '#ffffff']),
  E('Energy', 'Plasma burst', 5, { size: 20, buoyancy: 2, burn: 3, cooling: 0.9, soot: 0.05, expand: 6, swirl: 1.2, turbulence: 12 }, [L('burst', 0, 0.08, { n: 10, y: 4, speed: 22, up: 0, fuel: 2.4 }), L('sparks', 0, 0.05, { n: 800, y: 4, cone: 180, speed: 22 }), L('shock', 0, 0.1, { y: 4, speed: 40, strength: 1.4 })], ['#6a7486', '#a08a6c', '#3f8cff']),
];

export const LIGHTS = {
  Afternoon: { az: 128, el: 34, sun: 5, warm: 0.22, sky: 0.55, haze: 0.22, exposure: 0.42 },
  Overcast: { az: 90, el: 62, sun: 0.9, warm: 0, sky: 1.35, haze: 0.6, exposure: 0.55 },
  Dusk: { az: 150, el: 8, sun: 2.6, warm: 1, sky: 0.3, haze: 0.5, exposure: 0.6 },
  Night: { az: 60, el: 40, sun: 0.09, warm: -0.6, sky: 0.03, haze: 0.2, exposure: 0.75 },
} satisfies Record<string, Light>;
export interface Light { az: number; el: number; sun: number; warm: number; sky: number; haze: number; exposure: number }

/** Accept only a well-formed effect from a file; numbers are kept finite. */
export function parseEffect(text: string): Effect {
  const o = JSON.parse(text) as Partial<Effect>, base = PRESETS[0]!, num = (v: unknown, d: number): number => typeof v === 'number' && Number.isFinite(v) ? v : d, hex = (v: unknown, d: string): string => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : d;
  if (!o || typeof o !== 'object' || !Array.isArray(o.layers) || !o.m) throw new Error('Not an effect file');
  const m = { ...M }; for (const k of Object.keys(M) as (keyof Medium)[]) m[k] = num(o.m[k], M[k]); m.size = Math.min(400, Math.max(1, m.size));
  const layers = o.layers.filter((l) => l && l.kind in FIELDS).slice(0, 24).map((l) => { const r = L(l.kind, num(l.t, 0), num(l.dur, 0.08)); r.on = l.on !== false; for (const k of [...Object.keys(FIELDS[l.kind]), 'x', 'y', 'z']) if (l[k] !== undefined) r[k] = num(l[k], FIELDS[l.kind][k] ?? 0); return r; });
  return { name: String(o.name ?? 'Imported').slice(0, 60), group: 'Yours', life: Math.min(60, Math.max(0.5, num(o.life, 6))), m, smoke: hex(o.smoke, base.smoke), dust: hex(o.dust, base.dust), flame: hex(o.flame, base.flame), layers };
}
