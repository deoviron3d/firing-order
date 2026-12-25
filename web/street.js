export const KEYS = { mode: 0, two: 1, launch: 2, als: 3, rollAls: 4, rollRpm: 5, brakeBoost: 6, transbrake: 7, gearBoost: 8, nosArm: 9, nosSpray: 10, nosPurge: 11, surface: 12, tire: 13, chute: 14, window: 15, curve: 16, revHang: 17, refill: 18, burnout: 19, corner: 20, misfire: 21 };
export const GET = { mode: 0, launch: 1, limiter: 2, heat: 3, grip: 4, smoke: 5, wheelie: 6, weight: 7, sideways: 8, pressure: 9, spray: 10, purge: 11, flame: 12, rolling: 13, load: 14, lift: 15, starter: 16, flare: 17, deact: 18, boost: 19, als: 20, slip: 21, window: 22, surface: 23, tire: 24, burnout: 25, corner: 26, misfire: 27, missed: 28, lash: 29, gearWhine: 30, limiterStyle: 31, curve: 32, revHang: 33, inertia: 34, deactCapable: 35, burnVar: 36 };
export const TIRES = ['STREET', 'DRAG RADIAL', 'SLICK'];
export const SURFACES = ['ASPHALT', 'NO PREP', 'PREPPED', 'CONCRETE', 'WET'];
export const SPLITS = [60, 330, 660, 1000];
export const MODES = { dig: 'DIG', roll40: '40 MPH ROLL', roll60: '60 MPH ROLL', roll130: '60–130 TIMER', burnout: 'BURNOUT' };
export const LADDER = [32, 80, 66, -5, -30, -31];
const mph = (n) => n * 1.609344;
const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));

export class StreetRace {
  constructor({ mode = 'dig', dist = 402.336, now = 0, random = Math.random, level = 0 } = {}) {
    this.mode = mode; this.dist = dist; this.random = random; this.level = level; this.phase = 'setup';
    this.pre = false; this.staged = false; this.lights = 0; this.honks = 0; this.events = []; this.splits = {}; this.trap = 0;
    this.distP = 0; this.distA = 0; this.etP = 0; this.etA = 0; this.reactP = 0; this.gap = 0; this.last = now; this.t0 = now;
    this.wasBrake = false; this.released = false; this.movedP = false; this.movedA = false; this.aiLaunched = false;
    this.rivalEvent = ''; this.style = ['clean', 'jump', 'spin', 'bog', 'miss', 'early'][Math.floor(random() * 6)];
    this.react = Math.max(0.08, 0.24 + random() * 0.22 - level * 0.025); if (this.style === 'jump') this.react = -0.10;
    this.rivalFault = ''; this.timer = 0; this.timerStart = 0; this.timerEnd = 0; this.trapSum = 0; this.trapN = 0;
  }
  event(type, value) { this.events.push({ type, value }); }
  start(now) {
    this.phase = this.mode === 'burnout' ? 'run' : 'staging'; this.t0 = now; this.last = now; this.greenAt = 0;
    this.pre = false; this.staged = false; this.lights = 0; this.honks = 0; this.events = []; this.wasBrake = false; this.released = false;
    this.event('start', this.mode);
  }
  stage() { if (!this.pre) { this.pre = true; this.event('pre', 1); } else if (!this.staged) { this.staged = true; this.event('stage', 1); } }
  release(now, gas = 0) { if (this.phase === 'staging' && this.mode === 'dig' && this.wasBrake && this.pre && this.staged && gas > 0.4) { this.released = true; if (!this.greenAt) this.foul(now); } if (this.phase === 'run' && this.greenAt && !this.reactP) this.reactP = Math.max(0, now - this.greenAt); }
  foul(now) { if (this.phase !== 'staging') return; this.phase = 'false'; this.event('foul', now); }
  honk(now) { if (this.mode === 'dig' || this.mode === 'burnout') return; if (this.honks < 3) { this.honks++; this.event('honk', this.honks); this.nextHonk = now + 0.65; } }
  tick(now, player, rival = {}, pedals = {}) {
    const dt = clamp((now - this.last), 0, 0.15); this.last = now;
    if (this.phase === 'setup' || this.phase === 'done' || this.phase === 'false') return;
    const speed = Math.max(0, player.kmh || 0), aiSpeed = Math.max(0, rival.kmh || 0);
    if (pedals.brake) this.wasBrake = true;
    if (this.mode === 'burnout') { this.event('burnout', { speed, slip: player.slip || 0, heat: player.heat || 0 }); return; }
    if (this.phase === 'staging') {
      const te = now - this.t0;
      if (this.mode === 'dig') {
        if (te >= 0.15 && !this.pre) this.stage(); if (te >= 0.35 && !this.staged) this.stage();
        const want = te >= 3 ? 4 : te >= 2.2 ? 3 : te >= 1.4 ? 2 : te >= 0.6 ? 1 : 0;
        if (want > this.lights) { this.lights = want; this.event(want === 4 ? 'green' : 'amber', want); }
        if (want === 4) { this.phase = 'run'; this.greenAt = now; this.event('go', now); }
        if (this.style === 'jump' && te > 2.75 && !this.aiLaunched) { this.aiLaunched = true; this.rivalFault = 'JUMP'; this.event('rival', 'JUMP'); }
        if (this.phase === 'staging' && te > 0.4 && pedals.gas > 0.4 && !pedals.brake && (this.wasBrake || te > 0.9)) this.foul(now);
        return;
      }
      const target = this.mode === 'roll40' ? mph(40) : mph(60);
      if (!this.rollReady && speed >= target - 2 && aiSpeed >= target - 4) { this.rollReady = true; this.nextHonk = now; }
      if (this.rollReady && this.honks < 3 && now >= (this.nextHonk || now)) this.honk(now);
      if (this.honks === 3 && now >= (this.nextHonk || now)) { this.phase = 'run'; this.greenAt = now; this.event('go', now); this.event('green', 4); }
      return;
    }
    const elapsed = now - this.greenAt;
    if (!this.aiLaunched && elapsed >= this.react) { this.aiLaunched = true; if (this.style === 'jump') { this.rivalFault = 'JUMP'; this.event('rival', 'JUMP'); } }
    if (this.style === 'spin' && this.aiLaunched && elapsed < 1.3 && !this.rivalFault) { this.rivalFault = 'SPIN'; this.event('rival', 'SPIN'); }
    if (this.style === 'bog' && this.aiLaunched && elapsed < 0.8 && !this.rivalFault) { this.rivalFault = 'BOG'; this.event('rival', 'BOG'); }
    if (this.style === 'miss' && this.aiLaunched && (rival.rpm || 0) > (rival.redline || 6500) * 0.94 && !this.rivalFault) { this.rivalFault = 'MISSED SHIFT'; this.event('rival', 'MISSED SHIFT'); }
    if (this.style === 'early' && this.distA > this.dist * 0.72 && !this.rivalFault) { this.rivalFault = 'EARLY LIFT'; this.event('rival', 'EARLY LIFT'); }
    if (this.mode === 'roll130') {
      if (!this.timerStart && speed >= mph(60)) { this.timerStart = now; this.event('timer', 'start'); }
      if (this.timerStart && !this.timerEnd) { this.timer = now - this.timerStart; if (speed >= mph(130)) { this.timerEnd = now; this.etP = this.timer; this.event('timer', 'end'); } }
      if (!this.timerEnd && this.timerStart && now - this.timerStart > 90) { this.timerEnd = now; this.etP = 90; }
      this.distP += speed / 3.6 * dt; this.distA += aiSpeed / 3.6 * dt;
      if (this.timerEnd && !this.etA) { if (aiSpeed >= mph(130)) this.etA = elapsed; else if (elapsed > 90) this.etA = 90; }
    } else {
      this.distP += speed / 3.6 * dt; this.distA += aiSpeed / 3.6 * dt;
      if (!this.movedP && speed > 1) { this.movedP = true; if (!this.reactP) this.reactP = elapsed; }
      if (!this.movedA && aiSpeed > 1) this.movedA = true;
      if (this.mode === 'dig') for (const ft of SPLITS) { const m = ft * 0.3048; if (this.distP >= m && !this.splits[ft]) this.splits[ft] = elapsed; }
      if (this.distP >= this.dist - 20 && !this.etP) { this.trapSum += speed; this.trapN++; }
      if (!this.etP && this.distP >= this.dist) { this.etP = elapsed; this.trap = this.trapN ? this.trapSum / this.trapN : speed; }
      if (!this.etA && this.distA >= this.dist) this.etA = elapsed;
    }
    this.gap = this.distA - this.distP;
    if ((this.etP && this.etA) || (this.mode === 'roll130' && this.timerEnd)) { this.phase = 'done'; this.event('finish', { player: this.etP, rival: this.etA, win: !this.etA || this.etP < this.etA }); }
  }
  rival(elapsed, rpm, redline, gear, gears) {
    if (this.phase === 'staging') return this.aiLaunched && this.style === 'jump' ? { gas: 1, brake: 0, shift: 0 } : { gas: 0.45 + this.random() * 0.4, brake: 1, shift: 0 };
    if (!this.aiLaunched) return { gas: 0, brake: 1, shift: 0 };
    let gas = 1, brake = 0, shift = 0;
    if (this.style === 'spin' && elapsed < 1.3) gas = 0.35 + 0.3 * (Math.sin(elapsed * 18) + 1) / 2;
    if (this.style === 'bog' && elapsed < 0.8) gas = 0.52;
    if (this.style === 'early' && this.distA > this.dist * 0.72) gas = 0.18;
    const threshold = this.style === 'miss' && elapsed < 2.0 ? 1.12 : 0.94 - this.level * 0.008;
    if (gear > 0 && gear < gears && rpm > redline * threshold) shift = 1;
    return { gas, brake, shift };
  }
  rollPedals(speed, gas, brake) {
    if (this.phase !== 'staging' || this.mode === 'dig' || this.mode === 'burnout') return null;
    const target = this.mode === 'roll40' ? mph(40) : mph(60);
    if (gas || brake) return null;
    return { gas: clamp((target - speed) / 10), brake: speed > target + 2 ? clamp((speed - target) / 8) : 0 };
  }
}

export function ladderRival(level, current) { const i = Math.max(0, Math.min(LADDER.length - 1, level)); return LADDER[i] === current ? LADDER[(i + 1) % LADDER.length] : LADDER[i]; }
export function raceName(i, names, builds) { return i < 0 ? builds[-i - 1] || 'RIVAL' : names[i] || 'RIVAL'; }
export function formatSplits(splits) { return SPLITS.filter((ft) => splits[ft]).map((ft) => `${ft}′ ${splits[ft].toFixed(2)}`).join(' · '); }
