import * as THREE from 'three';
import { type TimeOfDay, type Weather } from '../sim/mission';
import { AU } from './shared';

/** Everything the atmosphere editor can change. Plain numbers, so a preset is plain JSON. */
export interface Atmos {
  hour: number; clock: number; north: number; sun: number; sky: number; clouds: number; haze: number;
  fog: number; height: number; patchy: number; dust: number; rays: number; linger: number;
  windDir: number; wind: number; rain: number; wet: number; motes: number;
  fire: number; flash: number; bounce: number; shadows: number;
  exposure: number; adapt: number; bloom: number; saturation: number; contrast: number; warmth: number; grain: number; vignette: number; thermal: number; night: number;
}
type Row = [keyof Atmos, string, number, number, number];
/** Group, then key, label, min, max, usual value. */
export const CONTROLS: Record<string, Row[]> = {
  'Sky and time': [['hour', 'Hour', 0, 24, 14], ['clock', 'Hours a minute', 0, 6, 0.03], ['north', 'Sun direction', 0, 360, 0], ['sun', 'Sun power', 0, 2.5, 1], ['sky', 'Sky light', 0, 2.5, 1], ['clouds', 'Clouds', 0, 1, 0.3], ['haze', 'Haze', 0, 1, 0.25]],
  'Fog and dust': [['fog', 'Fog', 0, 5, 1], ['height', 'Fog height', 3, 60, 13], ['patchy', 'Patchiness', 0, 1, 0.6], ['dust', 'Dust', 0, 3, 0.15], ['rays', 'God rays', 0, 3, 1], ['linger', 'Smoke lingers', 0, 4, 1]],
  'Wind and weather': [['windDir', 'Wind direction', 0, 360, 40], ['wind', 'Wind speed', 0, 14, 2], ['rain', 'Rain', 0, 1, 0], ['wet', 'Wet ground', 0, 1, 0], ['motes', 'Dust and ash', 0, 1, 0.25]],
  'Fire and bounce': [['fire', 'Fire light', 0, 3, 1], ['flash', 'Blast light', 0, 3, 1], ['bounce', 'Bounced light', 0, 3, 1], ['shadows', 'Blast shadows', 0, 1, 1]],
  Camera: [['exposure', 'Exposure', 0.3, 3, 1], ['adapt', 'Auto exposure', 0, 1, 0.3], ['bloom', 'Bloom', 0, 2.5, 1], ['saturation', 'Saturation', 0, 1.5, 0.7], ['contrast', 'Contrast', 0, 1, 0.42], ['warmth', 'Warmth', -1, 1, 0], ['grain', 'Film grain', 0, 2.5, 1], ['vignette', 'Vignette', 0, 1.6, 0.85], ['thermal', 'Thermal contrast', 0.4, 2, 1], ['night', 'Night vision gain', 0.3, 3, 1]],
};
const ROWS = Object.values(CONTROLS).flat();
export const DEFAULT = Object.fromEntries(ROWS.map((r) => [r[0], r[4]])) as unknown as Atmos;
const P = (o: Partial<Atmos>): Atmos => ({ ...DEFAULT, ...o });
const TIME: Record<TimeOfDay, Partial<Atmos>> = {
  dawn: { hour: 7.1, fog: 1.7, rays: 1.4, clouds: 0.35, haze: 0.4, north: 20 }, day: { hour: 14.2, north: 250, dust: 0.2 },
  dusk: { hour: 17.3, fog: 1.8, rays: 1.5, clouds: 0.4, haze: 0.5, dust: 0.3, north: 60 }, night: { hour: 23.2, fog: 1.7, clouds: 0.3, north: 160, grain: 1.3 },
};
const WX: Record<Weather, Partial<Atmos>> = {
  clear: {}, haze: { dust: 0.8, haze: 0.7, motes: 0.7, wind: 4.5, saturation: 0.62 },
  rain: { rain: 0.65, wet: 0.85, clouds: 0.92, haze: 0.5, dust: 0, motes: 0, saturation: 0.6, wind: 4, exposure: 1.2 },
};
/** A mission's own look, blowing the way the battle's smoke does. */
export function missionLook(t: TimeOfDay, w: Weather, wind: readonly number[]): Atmos {
  const v = Math.hypot(wind[0]!, wind[1]!), a = P({ ...TIME[t], ...WX[w] }); a.windDir = ((Math.atan2(wind[1]!, wind[0]!) * 180) / Math.PI + 360) % 360; a.wind = Math.min(14, Math.max(v, WX[w].wind ?? 0)); if (w === 'haze') a.fog *= 1.1; if (w === 'rain') a.fog *= 1.5; return a;
}
export const PRESETS: Record<string, Atmos> = {
  'First light': P({ hour: 6.3, fog: 2.6, height: 9, rays: 2, clouds: 0.35, haze: 0.45, north: 20 }),
  'Hard noon': P({ hour: 12.6, fog: 0.4, dust: 0.35, clouds: 0.2, haze: 0.1, contrast: 0.6, motes: 0.35, saturation: 0.7, warmth: 0.3 }),
  'Dust storm': P({ hour: 15.5, fog: 1.6, height: 34, dust: 2.6, haze: 1, wind: 11, motes: 1, rays: 1.2, clouds: 0.5, saturation: 0.75, north: 250 }),
  'Golden dusk': P({ hour: 17.6, fog: 1, dust: 0.3, rays: 2.2, clouds: 0.45, haze: 0.55, north: 60, warmth: 0.15 }),
  Downpour: P({ hour: 15, rain: 1, wet: 1, clouds: 1, fog: 2.2, exposure: 1.35, dust: 0, motes: 0, haze: 0.6, wind: 7, saturation: 0.55 }),
  'Fog bank': P({ hour: 8, fog: 4.4, height: 11, patchy: 1, clouds: 0.7, rays: 1.2, haze: 0.5, wind: 1, saturation: 0.55, north: 20 }),
  'Moonlit raid': P({ hour: 23.4, fog: 1.6, clouds: 0.25, north: 160, grain: 1.4, fire: 1.3 }),
  'Night rain': P({ hour: 22.5, rain: 0.8, wet: 1, clouds: 0.85, fog: 2, wind: 5, dust: 0, motes: 0, north: 160, grain: 1.4, fire: 1.4, bloom: 1.3 }),
  'Burning city': P({ hour: 18.3, fog: 1.3, height: 24, dust: 0.9, haze: 0.8, linger: 2.6, motes: 1, fire: 1.8, bounce: 1.6, clouds: 0.7, warmth: 0.25, north: 60 }),
};
/** Read a preset file: unknown keys dropped, numbers held in range. */
export function parseAtmos(text: string): Atmos {
  const o = JSON.parse(text) as Record<string, unknown> | null; if (!o || typeof o !== 'object' || Array.isArray(o) || !ROWS.some((r) => typeof o[r[0]] === 'number')) throw new Error('Not an atmosphere file');
  const a = { ...DEFAULT }; for (const [k, , lo, hi] of ROWS) { const v = o[k]; if (typeof v === 'number' && Number.isFinite(v)) a[k] = Math.min(hi, Math.max(lo, v)); } return a;
}

const ss = (a: number, b: number, x: number): number => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); }, mix = (a: number, b: number, t: number): number => a + (b - a) * t, D = Math.PI / 180;

export interface Look { exposure: number; night: number; glow: number; el: number }

/** Work out sun, moon, sky and fog from the settings. Writes the shared uniforms and returns the rest. */
export function derive(a: Atmos, look: Look, sunC: THREE.Color, amb: THREE.Color, gnd: THREE.Color): Look {
  const place = (hour: number, dec: number, v: THREE.Vector3): number => { const h = ((hour - 12) / 12) * Math.PI, f = 38 * D, y = Math.sin(f) * Math.sin(dec) + Math.cos(f) * Math.cos(dec) * Math.cos(h), e = -Math.cos(dec) * Math.sin(h), n = Math.cos(f) * Math.sin(dec) - Math.sin(f) * Math.cos(dec) * Math.cos(h), r = a.north * D, c = Math.cos(r), s = Math.sin(r); v.set(e * c - n * s, y, e * s + n * c).normalize(); return Math.asin(v.y) / D; };
  const el = place(a.hour, 10 * D, AU.uSunV.value), mel = place((a.hour + 11.2) % 24, 14 * D, AU.uMoonV.value), day = ss(-7, 26, el), sunUp = ss(-0.5, 5.5, el), moonUp = ss(4, 12, mel) * ss(-2, -7, el), cov = ss(0.35, 1, a.clouds), night = 1 - ss(-7, 1, el), dir = AU.uSunD.value;
  if (sunUp > 0) {
    const e = Math.max(el, 0.5), m = 1 / (Math.sin(e * D) + 0.15 * (e + 3.885) ** -1.253), t = 0.05 + a.haze * 0.16, k = 4.7 * a.sun * sunUp * (1 - cov * 0.72);
    sunC.setRGB(Math.exp(-(0.036 + t * 0.6) * m) * k, Math.exp(-(0.085 + t * 0.85) * m) * k, Math.exp(-(0.19 + t * 1.1) * m) * k); dir.copy(AU.uSunV.value);
  } else { const k = 0.8 * a.sun * moonUp * (1 - cov * 0.7); sunC.setRGB(0.34 * k, 0.49 * k, 0.8 * k); dir.copy(moonUp > 0 ? AU.uMoonV.value : AU.uSunV.value); }
  // A light on the horizon would stretch shadows forever.
  if (dir.y < 0.14) { dir.y = 0.14; dir.normalize(); }
  const tw = ss(-9, 0, el) * (1 - ss(4, 30, el)), q = a.sky, g = cov * 0.5;
  amb.setRGB((0.42 * day + 0.15 * tw + 0.036) * q, (0.55 * day + 0.125 * tw + 0.055) * q, (0.7 * day + 0.2 * tw + 0.105) * q); const l = amb.r * 0.3 + amb.g * 0.5 + amb.b * 0.2; amb.setRGB(mix(amb.r, l, g), mix(amb.g, l, g), mix(amb.b, l, g));
  gnd.setRGB(amb.r * 0.3 + sunC.r * 0.014, amb.g * 0.25 + sunC.g * 0.011, amb.b * 0.17 + sunC.b * 0.008);
  const du = Math.min(1, a.dust * 0.5), fk = 0.25 * mix(1, 0.32, night); AU.uFogC.value.setRGB(amb.r * fk * mix(1, 1.25, du), amb.g * fk * mix(1, 0.98, du), amb.b * fk * mix(1, 0.62, du));
  const sf = a.rays * mix(0.115, 0.04, ss(8, 55, el)); AU.uSunF.value.setRGB(sunC.r * sf, sunC.g * sf * mix(1, 0.86, du), sunC.b * sf * mix(1, 0.62, du));
  AU.uSunC.value.copy(sunC); AU.uAmb.value.copy(amb).multiplyScalar(0.42);
  AU.uCl.value.z = a.clouds; AU.uCl.value.w = 0.78 * ss(0.05, 0.4, a.clouds) * (1 - cov * 0.75);
  const w = a.windDir * D; AU.uWx.value.set(Math.max(a.wet, a.rain * 0.5), a.rain, Math.cos(w) * a.wind, Math.sin(w) * a.wind);
  AU.uFog.value.set(0.0034 * a.fog, 1 / a.height, a.patchy, a.dust * 0.0042); AU.uSkyP.value.set(day, a.haze, a.sky, a.sun);
  look.exposure = mix(mix(1.72, 1.22, ss(8, 45, el)), 5, 1 - ss(-6, 5, el)) * a.exposure; look.night = night > 0.5 ? 1 : 0; look.glow = mix(0.1, 1.6, 1 - ss(-6, 18, el)); look.el = el; return look;
}
/** Drift moves clouds, fog and rain without jumping when the wind changes. */
export function drift(a: Atmos, dt: number): void { const c = AU.uCl.value, w = AU.uWx.value; c.x += w.z * dt; c.y += w.w * dt; if (a.clock > 0) a.hour = (a.hour + (a.clock * dt) / 60) % 24; }

/** Single-scattering sky with sun, moon, stars and one lit cloud layer. */
export const SKY = `uniform vec3 uSunV,uMoonV,uSunC,uAmb;uniform vec4 uSkyP;
vec3 scat(vec3 d){float mu=dot(d,uSunV),t=uSkyP.y,h=max(d.y,.015);vec3 bR=vec3(.036,.085,.19),bM=vec3(.02+t*.1);float g=.78,pR=.75*(1.+mu*mu),pM=(1.-g*g)/pow(1.+g*g-2.*g*mu,1.5)*.6;
 float m=1./(h+.06),ms=1./(max(uSunV.y,-.04)+.075);vec3 S=exp(-(bR+bM)*ms)*smoothstep(-.14,.06,uSunV.y),T=exp(-(bR+bM)*m);
 vec3 c=(bR*pR+bM*pM)/(bR+bM)*(1.-T)*S*1.5*uSkyP.w;return c+(1.-T)*vec3(.06,.1,.18)*uSkyP.x*uSkyP.z+uAmb*.35*(1.-.5*h);}
vec3 sky(vec3 d){vec3 c=scat(d);float up=smoothstep(-.02,.05,d.y),n=1.-uSkyP.x;
 vec2 s=d.xz/(d.y+.4)*190.;vec2 i=floor(s);float r=fract(sin(dot(i,vec2(12.98,78.23)))*43758.5);c+=step(.986,r)*smoothstep(.35,.0,length(fract(s)-.5))*(r-.98)*30.*n*n*n*up*(1.-uSkyP.y*.7)*vec3(.8,.9,1.)*.12;
 c+=vec3(1.,.9,.75)*uSunC*smoothstep(.99985,.99993,dot(d,uSunV))*20.*step(0.,uSunV.y);
 float md=dot(d,uMoonV);c+=vec3(.75,.85,1.)*(smoothstep(.99988,.99994,md)*.7+pow(max(md,0.),900.)*.05)*n;
 if(d.y>.004){vec2 p=d.xz/(d.y+.05)*420.-uCl.xy*2.2;float k=cloudAt(p)*smoothstep(.0,.14,d.y);if(k>0.){float e=cloudAt(p+uSunV.xz*70.);vec3 q=scat(normalize(vec3(uSunV.x,.2,uSunV.z)))*.16+uAmb*(1.1-.45*k)+uSunC*(.1+.32*(1.-e))*mix(.3,1.,uSkyP.x)*(.35+.65*pow(max(dot(d,uSunV),0.),4.));c=mix(c,q,k*.92);}}
 return c;}`;
