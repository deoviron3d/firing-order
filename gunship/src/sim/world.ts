import {
  CIV, DT, ENEMY, FLARES, FUEL, HULL, MAP, NAVC, PLAYER, REFUEL, ROE, type ShellKind, type Side, type StructKind, UNITS, type UnitDef, type UnitKind, VIS,
} from './data';
import { type MapData } from './mapgen';
import { Rng } from './rng';
import { type Building, type Terrain } from './terrain';
import { type Nav } from './path';
import { stepGunship } from './gunship';
import { stepShells } from './ballistics';
import { stepSquads } from './units';
import { stepVision } from './vision';
import { stepCommander } from './commander';
import { economyExec, stepEconomy } from './economy';
import { stepDestruct } from './destruct';
import { stepAA } from './aa';
import { stepMission, type MissionState } from './mission';

export type OrderKind = 'idle' | 'move' | 'attack' | 'hold' | 'suppress' | 'retreat' | 'build';
export interface Member {
  x: number; y: number; z: number; px: number; py: number; pz: number;
  /** Body and aim heading; 0 faces +z. */
  h: number; ph: number; aim: number; paim: number;
  hp: number; alive: boolean;
  /** 0 stand, 1 crouch, 2 prone. */
  pose: number;
  cd: number; shellCd: number; fireT: number; hitT: number; deadT: number;
  /** Push from the blast or shot that killed it. */
  kx: number; kz: number; ky: number;
  gx: number; gz: number; cover: number; spd: number; stuck: number;
}
export interface Squad {
  id: number; side: Side; kind: UnitKind; def: UnitDef; m: Member[]; n: number;
  x: number; y: number; z: number; ax: number; az: number;
  order: OrderKind; ox: number; oz: number; otgt: number;
  path: number[]; pi: number; repathT: number;
  supp: number; morale: number; target: number; contactT: number; coverT: number; bound: number; boundT: number;
  garrison: number; wantBld: number;
  /** Tick when each side last saw this squad. */
  seen: [number, number, number];
  /** Player orders outrank the commander until this time. */
  manualT: number;
  rout: boolean; dead: boolean; deadT: number; warnT: number; burst: number; healT: number; fleeT: number;
}
export interface Shell {
  on: boolean; kind: ShellKind; side: Side; byPlayer: boolean; id: number;
  x: number; y: number; z: number; px: number; py: number; pz: number; vx: number; vy: number; vz: number; t: number;
}
export interface Missile { on: boolean; kind: 'manpads' | 'sam'; src: number; x: number; y: number; z: number; px: number; py: number; pz: number; vx: number; vy: number; vz: number; t: number; decoy: boolean }
export interface Smoke { x: number; y: number; z: number; r: number; t: number; life: number }
export interface Fire { x: number; y: number; z: number; r: number; t: number; life: number; spreadT: number }
export interface Point { x: number; z: number; owner: Side; prog: number; contested: boolean; name: string }
export interface Site { kind: StructKind; x: number; z: number; side: Side; prog: number; done: boolean; b: number; dir: number; id: number }
export interface SideState {
  supply: number; cp: number; queue: { kind: UnitKind; t: number }[]; hq: number; auto: boolean; thinkT: number; artyT: number;
  kills: number; losses: number; score: number; income: number;
}
export interface Gun { ammo: number; reload: number; cd: number; heat: number; off: number }
export interface Gunship {
  a: number; pa: number; cx: number; cz: number; tx: number; tz: number;
  x: number; y: number; z: number; vx: number; vz: number;
  aimX: number; aimZ: number; gun: number; trigger: boolean; guns: Gun[];
  fuel: number; away: number; hull: number; flares: number; flareCd: number; flareT: number;
  pipX: number; pipY: number; pipZ: number; pipT: number; danger: boolean; armed: boolean; held: boolean;
  shots: number; hits: number; kills: number; ffKills: number; civKills: number; lock: number; lockKind: '' | 'manpads' | 'sam' | 'zu';
}
export interface Barrage { x: number; z: number; side: Side; t: number; n: number }

export type EvKind = 'gun' | 'boom' | 'small' | 'shell' | 'radio' | 'chunk' | 'collapse' | 'death' | 'wreck' | 'warn' | 'flare' | 'point' | 'crater' | 'tree' | 'arty' | 'built' | 'spawn' | 'missile' | 'hull' | 'end' | 'held' | 'empty' | 'reload';
export interface Ev { k: EvKind; s: string; x: number; y: number; z: number; bx: number; by: number; bz: number; a: number; b: number }

export type Command =
  | { t: 'order'; side: Side; ids: number[]; k: OrderKind; x: number; z: number; tgt?: number; manual: boolean }
  | { t: 'buy'; side: Side; kind: UnitKind }
  | { t: 'build'; side: Side; kind: StructKind; x: number; z: number; dir?: number }
  | { t: 'arty'; side: Side; x: number; z: number }
  | { t: 'drop'; side: Side; x: number; z: number }
  | { t: 'auto'; side: Side; on: boolean }
  | { t: 'aim'; x: number; z: number }
  | { t: 'orbit'; x: number; z: number }
  | { t: 'trigger'; on: boolean }
  | { t: 'gun'; i: number }
  | { t: 'reload' } | { t: 'flare' } | { t: 'rtb' };

export interface WorldOpts { gunship: boolean; auto: [boolean, boolean]; economy: boolean; fog: boolean }

export class World {
  readonly t: Terrain;
  readonly nav: Nav;
  readonly rng: Rng;
  tick = 0; time = 0; nextId = 1;
  readonly squads: Squad[] = [];
  readonly shells: Shell[] = [];
  readonly missiles: Missile[] = [];
  readonly smokes: Smoke[] = [];
  readonly fires: Fire[] = [];
  readonly points: Point[] = [];
  readonly sites: Site[] = [];
  readonly barrages: Barrage[] = [];
  readonly sides: [SideState, SideState];
  readonly gs: Gunship;
  readonly cmds: Command[] = [];
  readonly ev: Ev[] = [];
  evN = 0;
  /** Last tick each cell was visible, and whether it was ever seen, per side. */
  readonly visT = [new Int32Array(VIS * VIS).fill(-999), new Int32Array(VIS * VIS).fill(-999)] as const;
  readonly explored = [new Uint8Array(VIS * VIS), new Uint8Array(VIS * VIS)] as const;
  readonly smokeG = new Float32Array(VIS * VIS);
  wind: [number, number];
  mission: MissionState | null = null;
  over: '' | 'win' | 'lose' = ''; reason = '';
  

  constructor(readonly map: MapData, seed: number, readonly opts: WorldOpts) {
    this.t = map.t; this.nav = map.nav; this.rng = new Rng(seed ^ 0x5bd1e995);
    const side = (auto: boolean): SideState => ({ supply: 200, cp: 40, queue: [], hq: -1, auto, thinkT: 2, artyT: 30, kills: 0, losses: 0, score: 0, income: 0 });
    this.sides = [side(opts.auto[0]), side(opts.auto[1])];
    const wa = this.rng.range(0, 6.28), ws = this.rng.range(0.8, 2.4);
    this.wind = [Math.cos(wa) * ws, Math.sin(wa) * ws];
    for (let i = 0; i < 260; i++) this.shells.push({ on: false, kind: '25', side: 0, byPlayer: false, id: 0, x: 0, y: 0, z: 0, px: 0, py: 0, pz: 0, vx: 0, vy: 0, vz: 0, t: 0 });
    for (let i = 0; i < 12; i++) this.missiles.push({ on: false, kind: 'manpads', src: 0, x: 0, y: 0, z: 0, px: 0, py: 0, pz: 0, vx: 0, vy: 0, vz: 0, t: 0, decoy: false });
    const c = MAP / 2;
    this.gs = {
      a: 0.6, pa: 0.6, cx: c, cz: c, tx: c, tz: c, x: 0, y: 0, z: 0, vx: 0, vz: 0, aimX: c, aimZ: c, gun: 1, trigger: false,
      guns: [0, 1, 2].map((i) => ({ ammo: [150, 12, 1][i]!, reload: 0, cd: 0, heat: 0, off: 0 })),
      fuel: FUEL, away: 0, hull: HULL, flares: FLARES, flareCd: 0, flareT: -99,
      pipX: c, pipY: 0, pipZ: c, pipT: 0, danger: false, armed: false, held: false,
      shots: 0, hits: 0, kills: 0, ffKills: 0, civKills: 0, lock: 0, lockKind: '',
    };
  }

  emit(k: EvKind, s: string, x: number, y: number, z: number, a = 0, b = 0, bx = 0, by = 0, bz = 0): void {
    let e = this.ev[this.evN];
    if (!e) { if (this.evN > 1500) return; e = { k, s, x, y, z, a, b, bx, by, bz }; this.ev.push(e); }
    e.k = k; e.s = s; e.x = x; e.y = y; e.z = z; e.a = a; e.b = b; e.bx = bx; e.by = by; e.bz = bz;
    this.evN++;
  }
  radio(s: string, pri = 0): void { this.emit('radio', s, 0, 0, 0, pri); }

  squad(id: number): Squad | null { for (const s of this.squads) if (s.id === id) return s; return null; }

  spawn(side: Side, kind: UnitKind, x: number, z: number): Squad {
    const def = UNITS[kind], c = this.nav.open(x, z, def.vehicle ? 1 : 0, 12);
    if (c >= 0 && this.nav.idx(x, z) !== c) { x = ((c % 128) + 0.5) * NAVC; z = (((c / 128) | 0) + 0.5) * NAVC; }
    const m: Member[] = [], h = side === ENEMY ? -Math.PI / 4 : Math.PI * 0.75;
    for (let i = 0; i < def.n; i++) {
      const mx = x + (def.n > 1 ? this.rng.range(-3, 3) : 0), mz = z + (def.n > 1 ? this.rng.range(-3, 3) : 0), y = this.t.height(mx, mz);
      m.push({ x: mx, y, z: mz, px: mx, py: y, pz: mz, h, ph: h, aim: h, paim: h, hp: def.hp, alive: true, pose: 0, cd: this.rng.range(0, 1), shellCd: this.rng.range(0.5, 2), fireT: -99, hitT: -99, deadT: 0, kx: 0, kz: 0, ky: 0, gx: mx, gz: mz, cover: 0, spd: 0, stuck: 0 });
    }
    const s: Squad = {
      id: this.nextId++, side, kind, def, m, n: def.n, x, y: this.t.height(x, z), z, ax: x, az: z, order: 'idle', ox: x, oz: z, otgt: 0,
      path: [], pi: 0, repathT: 0, supp: 0, morale: 80, target: 0, contactT: -99, coverT: 0, bound: 0, boundT: 0, garrison: -1, wantBld: -1,
      seen: [-999, -999, -999], manualT: -99, rout: false, dead: false, deadT: 0, warnT: 0, burst: 0, healT: 0, fleeT: -99,
    };
    this.squads.push(s);
    return s;
  }

  visible(side: 0 | 1, x: number, z: number): boolean {
    const i = Math.floor(x / 8), j = Math.floor(z / 8);
    return i >= 0 && j >= 0 && i < VIS && j < VIS && this.tick - this.visT[side][j * VIS + i]! < 45;
  }
  /** Whether a side currently knows where a squad is. */
  knows(side: Side, s: Squad): boolean { return s.side === side || (side === PLAYER && !this.opts.fog) || this.tick - s.seen[side] < 90; }

  order(s: Squad, k: OrderKind, x: number, z: number, tgt = 0): void {
    s.order = k; s.ox = x; s.oz = z; s.otgt = tgt; s.wantBld = -1; s.coverT = 0; s.boundT = this.time + 3;
    if (!s.def.vehicle && k !== 'suppress') { const b = this.t.buildingAt(x, z); if (b && !b.dead && b.progress >= 1 && s.kind !== 'mortar') s.wantBld = b.id; }
    if (k === 'suppress') { s.path.length = 0; return; }
    if (s.garrison >= 0 && s.garrison !== s.wantBld) this.leave(s);
    this.repath(s);
  }
  repath(s: Squad): void {
    const p = this.nav.find(s.ax, s.az, s.ox, s.oz, s.def.vehicle ? 1 : 0);
    s.path = p ?? []; s.pi = 0; s.repathT = this.time;
    if (!p) { s.order = 'hold'; s.ox = s.ax; s.oz = s.az; }
  }
  leave(s: Squad): void {
    s.garrison = -1;
    const c = this.nav.open(s.x, s.z, 0, 10);
    if (c >= 0) { s.ax = ((c % 128) + 0.5) * NAVC; s.az = (((c / 128) | 0) + 0.5) * NAVC; }
    for (const m of s.m) if (m.alive) { m.x = m.px = s.ax + this.rng.range(-1.5, 1.5); m.z = m.pz = s.az + this.rng.range(-1.5, 1.5); m.y = m.py = this.t.height(m.x, m.z); m.gx = m.x; m.gz = m.z; }
  }

  /** Update path costs around changed ground. */
  renav(x: number, z: number, r: number): void {
    this.nav.rebuild(Math.floor((x - r) / NAVC) - 1, Math.floor((z - r) / NAVC) - 1, Math.floor((x + r) / NAVC) + 1, Math.floor((z + r) / NAVC) + 1);
  }

  hurt(s: Squad, m: Member, dmg: number, byPlayer: boolean, side: Side, kx = 0, ky = 0, kz = 0): void {
    if (!m.alive || dmg <= 0) return;
    m.hp -= dmg; m.hitT = this.time;
    if (m.hp > 0) return;
    m.alive = false; m.hp = 0; m.deadT = this.time; m.kx = kx; m.ky = ky; m.kz = kz; s.n--;
    s.morale -= s.def.vehicle ? 0 : 60 / s.def.n;
    const g = this.gs;
    if (s.side !== CIV) { this.sides[s.side].losses++; if (side !== CIV && side !== s.side) this.sides[side].kills++; }
    if (byPlayer) {
      if (s.side === ENEMY) g.kills++;
      else if (s.side === PLAYER) { g.ffKills++; this.sides[0].cp = Math.max(0, this.sides[0].cp - 15); this.radio('CHECK FIRE! You are hitting friendlies!', 3); }
      else { g.civKills++; this.sides[0].cp = Math.max(0, this.sides[0].cp - 25); this.radio('Civilian casualty. Check your fire.', 3); }
      if (this.opts.gunship && !this.over) {
        if (g.civKills >= ROE.civ) this.end('lose', 'Too many civilian casualties');
        else if (g.ffKills >= ROE.friendly) this.end('lose', 'Too many friendly-fire losses');
      }
    }
    this.emit(s.def.vehicle ? 'wreck' : 'death', s.kind, m.x, m.y, m.z, s.side, s.id);
    if (s.def.vehicle) this.fires.push({ x: m.x, y: m.y + 1, z: m.z, r: 2.4, t: 0, life: 45, spreadT: 8 });
    if (s.n <= 0) {
      s.dead = true; s.deadT = this.time; s.garrison = -1;
      if (byPlayer && s.side === ENEMY) this.radio(s.def.vehicle ? this.rng.pick(['Good hit. Vehicle destroyed.', 'Target destroyed.']) : this.rng.pick(['Good effect on target.', 'Squad down.', 'No movement.']), 1);
      else if (s.side === PLAYER && !byPlayer) this.radio(`We lost ${s.def.name.toLowerCase()} ${s.id}.`, 1);
    }
  }
  end(r: 'win' | 'lose', reason: string): void {
    if (this.over) return;
    this.over = r; this.reason = reason; this.emit('end', r, 0, 0, 0);
  }
  building(id: number): Building | null { return this.t.buildings[id] ?? null; }

  step(): void {
    this.evN = 0; this.tick++; this.time = this.tick * DT;
    for (const c of this.cmds) this.exec(c);
    this.cmds.length = 0;
    if (this.opts.gunship) stepGunship(this);
    stepVision(this);
    if (this.opts.economy) { stepEconomy(this); stepCommander(this, 0); stepCommander(this, 1); }
    stepSquads(this);
    stepShells(this);
    if (this.opts.gunship) stepAA(this);
    stepDestruct(this);
    stepMission(this);
    if (this.tick % 90 === 0) for (let i = this.squads.length - 1; i >= 0; i--) { const s = this.squads[i]!; if (s.dead && this.time - s.deadT > (s.def.vehicle ? 60 : 28)) this.squads.splice(i, 1); }
  }

  rtb(): void {
    const g = this.gs; if (g.away > 0) return;
    g.away = Math.max(15, REFUEL * (1 - g.fuel / FUEL)); g.trigger = false; this.radio('Off station for fuel.', 2);
  }

  private exec(c: Command): void {
    const g = this.gs;
    switch (c.t) {
      case 'aim': g.aimX = Math.min(MAP - 4, Math.max(4, c.x)); g.aimZ = Math.min(MAP - 4, Math.max(4, c.z)); break;
      case 'orbit': g.tx = Math.min(MAP - 60, Math.max(60, c.x)); g.tz = Math.min(MAP - 60, Math.max(60, c.z)); break;
      case 'trigger':
        if (c.on && !g.trigger && g.held) { g.armed = true; g.held = false; }
        if (!c.on) g.armed = false;
        g.trigger = c.on; break;
      case 'gun': if (c.i !== g.gun) { g.gun = c.i; g.held = g.armed = false; } break;
      case 'reload': { const q = g.guns[g.gun]!; if (q.reload <= 0) q.ammo = 0; break; }
      case 'flare':
        if (g.flares > 0 && this.time - g.flareT > 1 && g.away <= 0) { g.flares--; g.flareT = this.time; this.emit('flare', '', g.x, g.y, g.z); this.radio('Flares, flares!', 2); }
        break;
      case 'rtb': this.rtb(); break;
      case 'auto': this.sides[c.side as 0 | 1].auto = c.on; break;
      case 'order':
        for (const id of c.ids) {
          const s = this.squad(id);
          if (!s || s.dead || s.side !== c.side || (s.rout && !c.manual)) continue;
          const i = c.ids.indexOf(id), n = c.ids.length, a = i * 2.4, r = n > 1 ? 5 * Math.sqrt(i + 0.4) : 0;
          if (c.k === 'retreat') { const h = this.map.hq[c.side]!; this.order(s, 'retreat', h[0] + this.rng.range(-14, 14), h[1] + this.rng.range(16, 26)); }
          else this.order(s, c.k, c.x + (c.k === 'suppress' ? 0 : Math.cos(a) * r), c.z + (c.k === 'suppress' ? 0 : Math.sin(a) * r), c.tgt ?? 0);
          if (c.manual) s.manualT = this.time + 60;
        }
        if (c.manual && c.ids.length) this.radio(this.rng.pick(c.k === 'retreat' ? ['Falling back!', 'Pulling out!'] : c.k === 'suppress' ? ['Laying it down.', 'Suppressing!'] : ['Copy, moving.', 'Roger that.', 'On our way.', 'Solid copy.']), 0);
        break;
      default: economyExec(this, c);
    }
  }
}
