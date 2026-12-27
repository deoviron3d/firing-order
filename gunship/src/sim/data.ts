/** All tuning numbers. Units: metres, seconds. */
export const DT = 1 / 30;
export const MAP = 512;
export const CELL = 2;
export const CN = MAP / CELL;
export const GN = CN + 1;
export const NAV = 128;
export const NAVC = MAP / NAV;
export const VIS = 64;
export const VISC = MAP / VIS;
export const G = 9.81;

export const PLAYER = 0, ENEMY = 1, CIV = 2;
export type Side = 0 | 1 | 2;

export const ORBIT = { radius: 420, alt: 380, period: 90, retask: 14 };
export const FUEL = 480, REFUEL = 60;
export const FLARES = 3, FLARE_CD = 45, HULL = 100;

export type ShellKind = '25' | '40' | '105' | 'tank' | 'rocket' | 'mortar' | 'arty' | 'aa';
export interface ShellDef {
  speed: number; splash: number; inf: number; light: number; heavy: number; bld: number;
  supp: number; crater: number; direct: boolean;
}
export const SHELLS: Record<ShellKind, ShellDef> = {
  '25':   { speed: 1000, splash: 2,  inf: 70,  light: 20,  heavy: 1.5, bld: 5,   supp: 10, crater: 0,   direct: false },
  '40':   { speed: 600,  splash: 6,  inf: 170, light: 110, heavy: 38,  bld: 55,  supp: 26, crater: 1.2, direct: false },
  '105':  { speed: 380,  splash: 16, inf: 420, light: 700, heavy: 520, bld: 330, supp: 70, crater: 5,   direct: false },
  tank:   { speed: 420,  splash: 5,  inf: 120, light: 220, heavy: 150, bld: 90,  supp: 32, crater: 1.6, direct: true },
  rocket: { speed: 130,  splash: 3.5, inf: 90, light: 320, heavy: 260, bld: 60,  supp: 20, crater: 1.2, direct: true },
  mortar: { speed: 62,   splash: 8,  inf: 120, light: 60,  heavy: 20,  bld: 30,  supp: 36, crater: 2,   direct: false },
  arty:   { speed: 90,   splash: 13, inf: 260, light: 300, heavy: 140, bld: 160, supp: 60, crater: 4,   direct: false },
  aa:     { speed: 520,  splash: 0,  inf: 0,   light: 0,   heavy: 0,   bld: 0,   supp: 0,  crater: 0,   direct: false },
};

export interface GunDef { kind: '25' | '40' | '105'; name: string; interval: number; mag: number; reload: number; spread: number; heat: number; fov: number; kick: number }
export const GUNS: readonly GunDef[] = [
  { kind: '25',  name: '25MM',  interval: 1 / 30, mag: 150, reload: 5, spread: 0.0032, heat: 0.0075, fov: 7,  kick: 0.10 },
  { kind: '40',  name: '40MM',  interval: 0.5,    mag: 12,  reload: 6, spread: 0.0022, heat: 0.045, fov: 11, kick: 0.5 },
  { kind: '105', name: '105MM', interval: 0.5,    mag: 1,   reload: 7, spread: 0.0006, heat: 0.1,   fov: 17, kick: 2.2 },
];

export type UnitKind = 'rifle' | 'mg' | 'at' | 'eng' | 'mortar' | 'manpads' | 'truck' | 'apc' | 'tank' | 'zu' | 'sam' | 'civ' | 'convoy';
export type Armor = 'inf' | 'light' | 'heavy';
export interface UnitDef {
  name: string; n: number; hp: number; armor: Armor; speed: number; sight: number; range: number;
  /** Small arms: shots per second for each member, damage per hit, base hit chance, suppression per shot. */
  rof: number; dmg: number; acc: number; supp: number;
  shell?: ShellKind; shellCd: number; cost: number; build: number; vehicle: boolean; icon: string;
}
const inf = { hp: 100, armor: 'inf' as const, speed: 3.4, sight: 95, range: 95, shellCd: 0, vehicle: false };
export const UNITS: Record<UnitKind, UnitDef> = {
  rifle:   { ...inf, name: 'Rifle squad', n: 6, rof: 1.3, dmg: 24, acc: 0.13, supp: 1.7, cost: 60, build: 8, icon: 'R' },
  mg:      { ...inf, name: 'MG team', n: 3, range: 125, rof: 3.4, dmg: 26, acc: 0.075, supp: 3.4, cost: 70, build: 9, icon: 'M' },
  at:      { ...inf, name: 'AT team', n: 2, range: 120, rof: 0.7, dmg: 22, acc: 0.12, supp: 1.5, shell: 'rocket', shellCd: 6, cost: 80, build: 10, icon: 'A' },
  eng:     { ...inf, name: 'Engineers', n: 4, range: 75, rof: 0.9, dmg: 20, acc: 0.1, supp: 1.2, cost: 50, build: 7, icon: 'E' },
  mortar:  { ...inf, name: 'Mortar team', n: 3, range: 230, rof: 0, dmg: 0, acc: 0, supp: 0, shell: 'mortar', shellCd: 5, cost: 110, build: 12, icon: 'O' },
  manpads: { ...inf, name: 'MANPADS team', n: 2, range: 70, rof: 0.6, dmg: 20, acc: 0.1, supp: 1, cost: 120, build: 14, icon: 'P' },
  civ:     { ...inf, name: 'Civilians', n: 2, range: 0, rof: 0, dmg: 0, acc: 0, supp: 0, speed: 3, cost: 0, build: 0, icon: '' },
  truck:   { name: 'Gun truck', n: 1, hp: 190, armor: 'light', speed: 11, sight: 110, range: 120, rof: 5, dmg: 26, acc: 0.07, supp: 3.4, shellCd: 0, cost: 80, build: 9, vehicle: true, icon: 'T' },
  convoy:  { name: 'Supply truck', n: 1, hp: 260, armor: 'light', speed: 4.6, sight: 60, range: 0, rof: 0, dmg: 0, acc: 0, supp: 0, shellCd: 0, cost: 0, build: 0, vehicle: true, icon: 'S' },
  apc:     { name: 'APC', n: 1, hp: 430, armor: 'light', speed: 8.5, sight: 115, range: 135, rof: 4, dmg: 34, acc: 0.1, supp: 4.5, shellCd: 0, cost: 150, build: 14, vehicle: true, icon: 'C' },
  tank:    { name: 'Tank', n: 1, hp: 950, armor: 'heavy', speed: 6.5, sight: 120, range: 160, rof: 3, dmg: 22, acc: 0.06, supp: 2.6, shell: 'tank', shellCd: 5.5, cost: 260, build: 22, vehicle: true, icon: 'K' },
  zu:      { name: 'AA gun', n: 1, hp: 210, armor: 'light', speed: 6, sight: 90, range: 110, rof: 4, dmg: 30, acc: 0.06, supp: 5, shellCd: 0, cost: 140, build: 14, vehicle: true, icon: 'Z' },
  sam:     { name: 'Radar SAM', n: 1, hp: 240, armor: 'light', speed: 0, sight: 60, range: 0, rof: 0, dmg: 0, acc: 0, supp: 0, shellCd: 0, cost: 0, build: 0, vehicle: true, icon: 'X' },
};

/** Reach is the ground distance from the weapon to the aircraft. */
export const AA = {
  zu:      { reach: 370, warn: 1.5, dmg: 1.1, burst: 2.6, rest: 3.4 },
  manpads: { reach: 440, warn: 4.5, speed: 150, dmg: 26, rest: 26 },
  sam:     { reach: 470, warn: 7, speed: 165, dmg: 34, rest: 30 },
};

export type StructKind = 'hq' | 'barracks' | 'motor' | 'mortarpit' | 'sandbag' | 'trench';
export const STRUCTS: Record<StructKind, { name: string; cost: number; time: number; nx: number; ny: number; nz: number }> = {
  hq:        { name: 'HQ', cost: 0, time: 0, nx: 3, ny: 2, nz: 3 },
  barracks:  { name: 'Barracks', cost: 100, time: 14, nx: 3, ny: 1, nz: 2 },
  motor:     { name: 'Motor pool', cost: 150, time: 20, nx: 4, ny: 1, nz: 2 },
  mortarpit: { name: 'Mortar pit', cost: 120, time: 14, nx: 0, ny: 0, nz: 0 },
  sandbag:   { name: 'Sandbags', cost: 20, time: 5, nx: 0, ny: 0, nz: 0 },
  trench:    { name: 'Trench', cost: 30, time: 9, nx: 0, ny: 0, nz: 0 },
};

export const CHW = 4, CHH = 3.2, CHUNK_HP = 100;
export const ECON = { base: 1.6, perPoint: 0.9, cpRate: 0.35, artyCost: 40, dropCost: 60, capTime: 10, cap: 26 };
export const ROE = { civ: 3, friendly: 6 };
