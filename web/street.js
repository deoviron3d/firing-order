export const KEYS = { mode: 0, two: 1, launch: 2, als: 3, rollAls: 4, rollRpm: 5, brakeBoost: 6, transbrake: 7, gearBoost: 8, nosArm: 9, nosSpray: 10, nosPurge: 11, surface: 12, tire: 13, chute: 14, window: 15, curve: 16, revHang: 17, refill: 18, burnout: 19, corner: 20, misfire: 21 };
export const GET = { mode: 0, launch: 1, limiter: 2, heat: 3, grip: 4, smoke: 5, wheelie: 6, weight: 7, sideways: 8, pressure: 9, spray: 10, purge: 11, flame: 12, rolling: 13, load: 14, lift: 15, starter: 16, flare: 17, deact: 18, boost: 19, als: 20, slip: 21, window: 22, surface: 23, tire: 24, burnout: 25, corner: 26, misfire: 27, missed: 28, lash: 29, gearWhine: 30, limiterStyle: 31, curve: 32, revHang: 33, inertia: 34, deactCapable: 35, burnVar: 36, limiterTarget: 37, cutCount: 38, cutRate: 39, converterSlip: 40, rattle: 41, drone: 42, clutchBite: 43, converterStall: 44, converterLock: 45, shiftProgress: 46 };
export const TIRES = ['STREET', 'DRAG RADIAL', 'SLICK'];
export const SURFACES = ['ASPHALT', 'NO PREP', 'PREPPED', 'CONCRETE', 'WET'];
export const SPLITS = [60, 330, 660, 1000];
const mph = (n) => n * 1.609344;
const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
export const MODES = { dig: 'DIG', roll40: '40 MPH ROLL', roll60: '60 MPH ROLL', roll130: '60–130 TIMER', sprint: '0–60 TIMER', sprint200: '100–200 KM/H', burnout: 'BURNOUT' };
export const RACE_RULES = {
  dig: { type: 'distance', start: 0, standing: true, splits: true }, roll40: { type: 'distance', start: mph(40), splits: false }, roll60: { type: 'distance', start: mph(60), splits: false },
  roll130: { type: 'timer', start: mph(60), end: mph(130), timeout: 90 }, sprint: { type: 'timer', start: 0, end: mph(60), timeout: 45, standing: true, splits: true },
  sprint200: { type: 'timer', start: 100, end: 200, timeout: 90 }, burnout: { type: 'burnout' }
};
export const LADDER = [32, 80, 66, -5, -30, -31, -47, -58, -63, -62, -51, -69];
export function raceRule(mode) { return RACE_RULES[mode] || RACE_RULES.dig; }
export function raceTarget(mode) { return raceRule(mode).start || 0; }
export function isStanding(mode) { return !!raceRule(mode).standing; }
export function isTimed(mode) { return raceRule(mode).type === 'timer'; }

export class StreetRace {
  constructor({ mode = 'dig', dist = 402.336, now = 0, random = Math.random, level = 0 } = {}) {
    this.mode = mode; this.dist = dist; this.random = random; this.level = level;
    this.style = ['clean', 'jump', 'spin', 'bog', 'miss', 'early'][Math.min(5, Math.floor(random() * 6))];
    this.react = Math.max(0.08, 0.24 + random() * 0.22 - Math.min(level, 11) * 0.025); if (this.style === 'jump') this.react = -0.10;
    this.hold = random() * 0.9;   // the starter never waits the same time twice
    this.reset(now); this.phase = 'setup';
  }
  reset(now) {
    this.phase = 'setup'; this.pre = false; this.staged = false; this.lights = 0; this.honks = 0; this.events = []; this.splits = {}; this.trap = 0;
    this.distP = 0; this.distA = 0; this.etP = 0; this.etA = 0; this.reactP = 0; this.gap = 0; this.last = now; this.t0 = now; this.greenAt = null;
    this.wasBrake = false; this.released = false; this.movedP = false; this.movedA = false; this.aiLaunched = false; this.rollReady = false; this.nextHonk = 0;
    this.rivalEvent = ''; this.rivalFault = ''; this.timer = 0; this.timerA = 0; this.timerStart = null; this.timerEnd = null; this.timerStartA = null; this.timerEndA = null;
    this.trapSum = 0; this.trapN = 0; this.speedP = 0; this.speedA = 0; this.timedOutP = false; this.timedOutA = false; this.winner = null; this.shutdown = false;
    this.shifts = 0; this.perfect = 0; this.wasShifting = false; this.shiftAt = 0; this.shiftLate = false;
  }
  event(type, value) { this.events.push({ type, value }); }
  start(now) {
    this.reset(now); this.phase = this.mode === 'burnout' ? 'run' : 'staging'; this.event('start', this.mode);
  }
  stage() { if (!this.pre) { this.pre = true; this.event('pre', 1); } else if (!this.staged) { this.staged = true; this.event('stage', 1); } }
  release(now, gas = 0) { if (this.phase === 'staging' && isStanding(this.mode) && this.wasBrake && this.pre && this.staged && gas > 0.4) { this.released = true; if (this.greenAt === null) this.foul(now); } if (this.phase === 'run' && this.greenAt !== null && !this.reactP && isStanding(this.mode)) this.reactP = Math.max(0, now - this.greenAt); }
  foul(now) { if (this.phase !== 'staging') return; this.phase = 'false'; this.event('foul', now); }
  honk(now) { if (isStanding(this.mode) || this.mode === 'burnout') return; if (this.honks < 3) { this.honks++; this.event('honk', this.honks); this.nextHonk = now + 0.65; } }
  go(now) {
    this.phase = 'run'; this.greenAt = now; this.event('go', now);
    if (isTimed(this.mode) && raceRule(this.mode).start === 0) { this.timerStart = now; this.timerStartA = now; this.event('timer', 'start'); }
  }
  tick(now, player, rival = {}, pedals = {}) {
    const wall = Math.max(0, now - this.last), dt = clamp(wall, 0, 0.15); this.last = now;
    if (this.phase === 'setup' || this.phase === 'done' || this.phase === 'false') return;
    const speed = Math.max(0, player.kmh || 0), aiSpeed = Math.max(0, rival.kmh || 0), oldP = this.speedP, oldA = this.speedA;
    this.speedP = speed; this.speedA = aiSpeed;
    if (pedals.brake) this.wasBrake = true;
    if (this.mode === 'burnout') { this.event('burnout', { speed, slip: player.slip || 0, heat: player.heat || 0 }); return; }
    if (this.phase === 'staging') {
      const te = now - this.t0;
      if (isStanding(this.mode)) {
        if (te >= 0.15 && !this.pre) this.stage(); if (te >= 0.35 && !this.staged) this.stage();
        const tl = te - this.hold, want = tl >= 3 ? 4 : tl >= 2.2 ? 3 : tl >= 1.4 ? 2 : tl >= 0.6 ? 1 : 0;
        if (want > this.lights) { this.lights = want; this.event(want === 4 ? 'green' : 'amber', want); }
        if (want === 4) this.go(now);
        if (this.style === 'jump' && tl > 2.75 && !this.aiLaunched) { this.aiLaunched = true; this.rivalFault = 'JUMP'; this.event('rival', 'JUMP'); }
        if (this.phase === 'staging' && te > 0.4 && pedals.gas > 0.4 && !pedals.brake && (this.wasBrake || te > 0.9)) this.foul(now);
        return;
      }
      const target = raceTarget(this.mode);
      if (!this.rollReady && speed >= target - 2 && speed <= target + 8 && aiSpeed >= target - 4 && aiSpeed <= target + 8) { this.rollReady = true; this.nextHonk = now; }
      if (this.rollReady && this.honks < 3 && now >= this.nextHonk) this.honk(now);
      if (this.honks === 3 && now >= this.nextHonk) { this.event('green', 4); this.go(now); }
      return;
    }
    const elapsed = now - this.greenAt, rule = raceRule(this.mode);
    this.rateShift(player, pedals);
    if (!this.aiLaunched && elapsed >= this.react) { this.aiLaunched = true; if (this.style === 'jump') { this.rivalFault = 'JUMP'; this.event('rival', 'JUMP'); } }
    if (this.style === 'spin' && this.aiLaunched && elapsed < 1.3 && !this.rivalFault) { this.rivalFault = 'SPIN'; this.event('rival', 'SPIN'); }
    if (this.style === 'bog' && this.aiLaunched && elapsed < 0.8 && !this.rivalFault) { this.rivalFault = 'BOG'; this.event('rival', 'BOG'); }
    if (this.style === 'miss' && this.aiLaunched && (rival.rpm || 0) > (rival.redline || 6500) * 0.94 && !this.rivalFault) { this.rivalFault = 'MISSED SHIFT'; this.event('rival', 'MISSED SHIFT'); }
    if (this.style === 'early' && this.distA > (rule.type === 'distance' ? this.dist : 300) * 0.72 && !this.rivalFault) { this.rivalFault = 'EARLY LIFT'; this.event('rival', 'EARLY LIFT'); }
    if (!this.movedP && speed > (isStanding(this.mode) ? 1 : rule.start + 2)) { this.movedP = true; if (!this.reactP) this.reactP = elapsed; }
    if (!this.movedA && aiSpeed > (isStanding(this.mode) ? 1 : rule.start + 2)) this.movedA = true;
    this.distP += speed / 3.6 * dt; this.distA += aiSpeed / 3.6 * dt;
    if (rule.splits) for (const ft of SPLITS) { const m = ft * 0.3048; if (this.distP >= m && !this.splits[ft]) this.splits[ft] = elapsed; }
    if (rule.type === 'timer') {
      if (this.timerStart === null && speed >= rule.start) { this.timerStart = oldP >= rule.start ? this.greenAt : this.cross(now, wall, oldP, speed, rule.start); this.event('timer', 'start'); }
      if (this.timerStartA === null && aiSpeed >= rule.start) this.timerStartA = oldA >= rule.start ? this.greenAt : this.cross(now, wall, oldA, aiSpeed, rule.start);
      if (this.timerStart !== null && this.timerEnd === null) {
        this.timer = now - this.timerStart;
        if (speed >= rule.end) { const at = oldP < rule.end ? this.cross(now, wall, oldP, speed, rule.end) : now; this.timerEnd = at; this.timer = at - this.timerStart; if (this.timer > rule.timeout) { this.timer = rule.timeout; this.timedOutP = true; } this.etP = this.timer; if (!this.timedOutP) this.event('timer', 'end'); }
        else if (this.timer >= rule.timeout) { this.timerEnd = now; this.timer = this.etP = rule.timeout; this.timedOutP = true; }
      }
      if (this.timerStartA !== null && this.timerEndA === null) {
        this.timerA = now - this.timerStartA;
        if (aiSpeed >= rule.end) { const at = oldA < rule.end ? this.cross(now, wall, oldA, aiSpeed, rule.end) : now; this.timerEndA = at; this.timerA = at - this.timerStartA; if (this.timerA > rule.timeout) { this.timerA = rule.timeout; this.timedOutA = true; } this.etA = this.timerA; }
        else if (this.timerA >= rule.timeout) { this.timerEndA = now; this.timerA = this.etA = rule.timeout; this.timedOutA = true; }
      }
      if (this.timerStart === null && elapsed >= rule.timeout) { this.timerStart = this.timerEnd = now; this.timer = this.etP = rule.timeout; this.timedOutP = true; }
      if (this.timerStartA === null && elapsed >= rule.timeout) { this.timerStartA = this.timerEndA = now; this.timerA = this.etA = rule.timeout; this.timedOutA = true; }
    } else {
      if (this.distP >= this.dist - 20 && !this.etP) { this.trapSum += speed; this.trapN++; }
      if (!this.etP && this.distP >= this.dist) { this.etP = elapsed; this.trap = this.trapN ? this.trapSum / this.trapN : speed; }
      if (!this.etA && this.distA >= this.dist) this.etA = elapsed;
    }
    this.gap = this.distA - this.distP;
    if ((rule.type === 'timer' && this.timerEnd !== null && this.timerEndA !== null) || (rule.type === 'distance' && this.etP && this.etA)) {
      this.phase = 'done'; this.winner = this.timedOutP || this.timedOutA ? (this.timedOutP && this.timedOutA ? 'draw' : this.timedOutP ? 'rival' : 'player') : Math.abs(this.etP - this.etA) < 0.005 ? 'draw' : this.etP < this.etA ? 'player' : 'rival';
      this.event('finish', { player: this.etP, rival: this.etA, win: this.winner === 'player', winner: this.winner, timedOutP: this.timedOutP, timedOutA: this.timedOutA });
    }
  }
  rateShift(player, pedals) {                       // your own upshifts only, not the automatic's
    const on = !!player.shifting;
    if (!on) { this.shiftAt = (player.rpm || 0) / (player.redline || 6500); this.shiftLate = !!player.limiter && !player.launch; }
    else if (!this.wasShifting && pedals.up && !this.etP) {
      const rate = this.shiftLate ? 'LATE SHIFT' : this.shiftAt >= 0.92 ? 'PERFECT SHIFT' : 'SHORT SHIFT';
      this.shifts++; if (rate === 'PERFECT SHIFT') this.perfect++; this.event('shift', rate);
    }
    this.wasShifting = on;
  }
  cross(now, dt, old, speed, target) { return speed > old && dt > 0 ? now - dt * (speed - target) / (speed - old) : now; }
  progress() {
    if (raceRule(this.mode).type === 'timer') { const r = raceRule(this.mode), span = r.end - r.start; return { player: this.timerEnd !== null && !this.timedOutP ? 1 : clamp((this.speedP - r.start) / span), rival: this.timerEndA !== null && !this.timedOutA ? 1 : clamp((this.speedA - r.start) / span) }; }
    if (raceRule(this.mode).type === 'distance') return { player: clamp(this.distP / this.dist), rival: clamp(this.distA / this.dist) };
    return { player: 0, rival: 0 };
  }
  rival(elapsed, rpm, redline, gear, gears) {
    if (this.phase === 'staging') return this.aiLaunched && this.style === 'jump' ? { gas: 1, brake: 0, shift: 0 } : { gas: 0.45 + this.random() * 0.4, brake: 1, shift: 0 };
    if (!this.aiLaunched) return { gas: 0, brake: 1, shift: 0 };
    if ((isTimed(this.mode) ? this.timerEndA !== null : !!this.etA) && this.phase === 'run') return { gas: 0.2, brake: 0, shift: 0 };
    let gas = 1, brake = 0, shift = 0;
    if (this.style === 'spin' && elapsed < 1.3) gas = 0.35 + 0.3 * (Math.sin(elapsed * 18) + 1) / 2;
    if (this.style === 'bog' && elapsed < 0.8) gas = 0.52;
    if (this.style === 'early' && this.distA > (raceRule(this.mode).type === 'distance' ? this.dist : 300) * 0.72) gas = 0.18;
    const threshold = this.style === 'miss' && elapsed < 2.0 ? 1.12 : 0.94 - Math.min(this.level, 11) * 0.008;
    if (gear > 0 && gear < gears && rpm > redline * threshold) shift = 1;
    return { gas, brake, shift };
  }
  rollPedals(speed, gas, brake) {
    if (this.phase !== 'staging' || isStanding(this.mode) || this.mode === 'burnout') return null;
    const target = raceTarget(this.mode);
    if (speed > target + 6) return { gas: 0, brake: clamp((speed - target) / 8) };
    if (gas || brake) return null;
    return { gas: clamp((target - speed) / 10), brake: speed > target + 2 ? clamp((speed - target) / 8) : 0 };
  }
}

export function ladderRival(level, current) { const i = ((Math.floor(level) % LADDER.length) + LADDER.length) % LADDER.length; return LADDER[i] === current ? LADDER[(i + 1) % LADDER.length] : LADDER[i]; }
export function raceName(i, names, builds) { return i < 0 ? builds[-i - 1] || 'RIVAL' : names[i] || 'RIVAL'; }
export function formatSplits(splits) { return SPLITS.filter((ft) => splits[ft]).map((ft) => `${ft}′ ${splits[ft].toFixed(2)}`).join(' · '); }
