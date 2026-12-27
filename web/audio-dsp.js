// Shared by the AudioWorklet, the ScriptProcessor fallback and offline WAVs.
import { StreetAudio, Crackle2x, Harmonics2x } from './street-audio.js';
export const MICS = {
  exhaust: { core: 0, low: 0, mid: 0.5, high: 0.8, wet: 1, intake: 0.55, tick: 0.8, blower: 0.65, width: 1.2 },
  intake: { core: 1, low: -2, mid: 2.5, high: 3.5, wet: 0.8, intake: 1.5, tick: 2.0, blower: 1.6, width: 1 },
  cabin: { core: 2, low: 5, mid: -2, high: -8, wet: 0.35, intake: 0.75, tick: 0.55, blower: 0.35, width: 0.75 },
  roadside: { core: 0, low: -1.5, mid: -1, high: -3, wet: 1.65, intake: 0.3, tick: 0.35, blower: 0.35, width: 0.6 },
};
export const SPACES = {
  garage: { duration: 1.15, decay: 3.8, wet: 0.11, early: 0.36, tone: 0.52, seed: 11 },
  tunnel: { duration: 2.35, decay: 2.2, wet: 0.18, early: 0.55, tone: 0.72, seed: 23 },
  underpass: { duration: 1.45, decay: 3.1, wet: 0.14, early: 0.58, tone: 0.42, seed: 37 },
  open: { duration: 0.42, decay: 9, wet: 0.03, early: 0.16, tone: 0.25, seed: 53 },
};
export const LAYER_DEFAULTS = { intake: 1, tick: 1, turbo: 1, supercharger: 1 };
export const clamp = (x, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
export const smooth = (x) => { x = clamp(x); return x * x * (3 - 2 * x); };

export class LiftTracker {
  constructor() { this.previous = 0; this.lift = 0; this.bov = 0; }
  update(t, dt = 1 / 30) {
    const throttle = clamp(t.throttle || 0), rpm = t.rpm || 0, red = t.redline || 6500;
    const drop = this.previous - throttle;
    if (drop > 0.055 && rpm > (t.idle || 750) * 1.4) this.lift = Math.max(this.lift, clamp(drop * 1.8));
    this.lift *= Math.exp(-dt / 1.05);
    if (drop > 0.12 && this.previous > 0.45 && (t.boost || 0) > 0.18 && t.blown === 1 && t.bov) this.bov = 1;
    this.bov *= Math.exp(-dt / 0.32);
    this.previous = throttle;
    return { lift: this.lift * clamp(rpm / (red * 0.45)), bov: this.bov };
  }
}

class Filter {
  constructor() { this.z = 0; this.hz = 0; this.rate = 0; this.a = 0; }
  low(x, hz, rate = 48000) { if (hz !== this.hz || rate !== this.rate) { this.hz = hz; this.rate = rate; this.a = 1 - Math.exp(-2 * Math.PI * hz / rate); } this.z += this.a * (x - this.z); return this.z; }
  high(x, hz, rate = 48000) { return x - this.low(x, hz, rate); }
}

// Ringing modes of this car's own pipes: the header's quarter wave and the first two cross modes of the bore.
class PipeModes {
  constructor(rate) { this.rate = rate; this.header = 0.6; this.dia = 0.06; this.c = Array.from({ length: 3 }, () => new Float64Array(3)); this.z = new Float64Array(12); this.heat = -1; }
  tune(header, dia) { this.header = clamp(header, 0.2, 1.6); this.dia = clamp(dia, 0.035, 0.14); this.heat = -1; }
  warm(load) {   // hot gas is quicker, so the modes climb with load
    if (Math.abs(load - this.heat) < 0.02) return; this.heat = load; const c = 430 + 170 * load;
    [[3 * c / (4 * this.header), 4], [1.841 * c / (Math.PI * this.dia), 5], [3.054 * c / (Math.PI * this.dia), 6]].forEach(([hz, q], k) => {
      const w = 2 * Math.PI * Math.min(9500, hz) / this.rate, al = Math.sin(w) / (2 * q), a0 = 1 + al; this.c[k][0] = al / a0; this.c[k][1] = -2 * Math.cos(w) / a0; this.c[k][2] = (1 - al) / a0;
    });
  }
  run(x, ch) {
    let sum = 0;
    for (let k = 0; k < 3; k++) { const q = this.c[k], z = this.z, j = ch * 6 + k * 2, y = q[0] * x + z[j]; z[j] = z[j + 1] - q[1] * y; z[j + 1] = -q[0] * x - q[2] * y; sum += k ? y : y * 0.35; }
    return sum;
  }
}

export class FoMixer {
  constructor(rate = 48000) {
    this.rate = rate; this.mic = 'exhaust'; this.gains = { ...LAYER_DEFAULTS }; this.crackle = true;
    this.t = {}; this.budget = 3; this.lift = new LiftTracker(); this.liftValue = 0; this.bovValue = 0;
    this.lowL = new Filter(); this.lowR = new Filter(); this.inFilter = new Filter(); this.mechFilter = new Filter();
    this.blowerFilter = new Filter(); this.airLow = new Filter(); this.airHigh = new Filter(); this.bovFilter = new Filter();
    this.delay = new Float32Array(32); this.delayPos = 0; this.phase = 0; this.tickPhase = 0; this.tick = 0; this.pop = 0;
    this.seed = 0x6d2b79f5; this.crackle2x = new Crackle2x();
    this.harmL = new Harmonics2x(); this.harmR = new Harmonics2x(); this.drive = 0; this.width = 1; this.sideLow = new Filter(); this.ringZ = 0; this.ringY = 0; this.tickGain = 1;
    this.pipes = new PipeModes(rate); this.pipes.warm(0); this.load = 0; this.cylinder = 0; this.fire = 1; this.fireWant = 1; this.midL = new Filter(); this.midR = new Filter(); this.topL = new Filter(); this.topR = new Filter(); this.hissLow = new Filter(); this.hissHigh = new Filter(); this.breath = 0;
    this.intakeLevel = 0; this.intakePeak = 0; this.intakeUp = 1 / (rate * 0.3); this.intakeDown = 1 / rate; this.intakeHold = Math.exp(-1 / (rate * 0.03));
    this.tickDecay = Math.exp(-1 / (rate * 0.006)); this.popDecay = Math.exp(-1 / (rate * 0.018));
  }
  // A throttle snapping shut makes the intake duct bang at 20x its running level. Hold bursts to 2.5x that level, and less as the throttle closes.
  tameIntake(x, throttle = 1) {
    const a = Math.abs(x), room = Math.max(0.3, 2.5 * this.intakeLevel * (0.1 + 0.9 * throttle)), seen = Math.min(a, room);
    this.intakeLevel += (seen - this.intakeLevel) * (seen > this.intakeLevel ? this.intakeUp : this.intakeDown);
    this.intakePeak = Math.max(a, this.intakePeak * this.intakeHold); return this.intakePeak > room ? x * room / this.intakePeak : x;
  }
  noise() { let x = this.seed; x ^= x << 13; x ^= x >>> 17; x ^= x << 5; this.seed = x >>> 0; return (this.seed / 0x100000000) * 2 - 1; }
  config(mic, gains, crackle) {
    if (MICS[mic]) this.mic = mic;
    if (gains) for (const k of Object.keys(LAYER_DEFAULTS)) if (Number.isFinite(gains[k])) this.gains[k] = clamp(gains[k], 0, 1.5);
    if (typeof crackle === 'boolean') this.crackle = crackle;
  }
  telemetry(t, dt = 1 / 30) { this.t = t; this.budget = t.budget ?? 3; const x = this.lift.update(t, dt); this.liftValue = x.lift; this.bovValue = x.bov; this.pipes.warm(clamp(t.throttle || 0)); }
  process(l, r, intake, mech, blower, out, i) {
    const t = this.t, mic = MICS[this.mic], throttle = clamp(t.throttle || 0), rpm = Math.max(0, t.rpm || 0);
    const idle = t.idle || 750, red = t.redline || 6500, n = clamp(rpm / red), boost = clamp((t.boost || 0) / (t.boostMax || 1.2));
    const lowL = this.lowL.low(l, 2100, this.rate), lowR = this.lowR.low(r, 2100, this.rate);
    const brightness = 0.08 + 0.48 * throttle + 0.13 * n - 0.16 * this.liftValue;
    const pressure = 0.10 * throttle + 0.05 * boost;
    l += (l - lowL) * brightness + lowL * pressure; r += (r - lowR) * brightness + lowR * pressure;
    intake = this.tameIntake(intake, throttle);
    const enabled = t.running !== 0 && !t.propeller && !t.flap;
    // Harmonics follow load: clean at idle and on the overrun, hard-edged at full throttle.
    this.drive += ((enabled && this.budget >= 1 ? throttle * (0.35 + 0.65 * n) * (1 + 0.25 * boost) : 0) - this.drive) * 0.002;
    // Each firing burns a little differently: a fixed trim per cylinder plus the engine's own scatter.
    this.fire += (this.fireWant - this.fire) * 0.02;
    l = this.harmL.process(l, this.drive * this.fire); r = this.harmR.process(r, this.drive * this.fire);
    if (enabled) {   // presence, 3-8 kHz: opens with load, nearly shut off the gas
      this.load += (throttle * (0.6 + 0.4 * n) - this.load) * 0.002; const open = (0.04 + 1.6 * this.load) * this.fire;
      const pl = this.topL.low(l - this.midL.low(l, 3000, this.rate), 8000, this.rate), pr = this.topR.low(r - this.midR.low(r, 3000, this.rate), 8000, this.rate);
      const ring = this.budget >= 2 ? this.load : 0;
      if (ring) { const a = this.pipes.run(l, 0) * ring, b = this.pipes.run(r, 1) * ring; l += a; r += b; }
      l += pl * open; r += pr * open;
    }
    let air = 0, tick = 0, forced = 0;
    if (enabled) {
      const noise = this.noise();
      if (this.budget >= 1 && this.gains.intake > 0) {
        const whoosh = this.airHigh.high(this.airLow.low(noise, 1600, this.rate), 170, this.rate);
        this.breath += (Math.min(1, Math.abs(intake) * 2) - this.breath) * 0.01;   // hiss breathes with the intake pulses, silent off the gas
        const hiss = this.hissHigh.high(this.hissLow.low(noise, 7000, this.rate), 2500, this.rate) * 0.03 * throttle * (0.3 + 0.7 * n) * (0.3 + 0.7 * this.breath);
        air = (this.inFilter.low(intake, 2400 + 200 * Math.round(this.load * 20), this.rate) + hiss) * mic.intake + whoosh * 0.024 * throttle * throttle * (0.3 + 0.7 * n);
      }
      const idleWeight = clamp((idle * 2.2 - rpm) / (idle * 1.2));
      const tickRate = Math.max(8, rpm / 60 * Math.max(2, (t.cylinders || 4) / 2));
      this.tickPhase += tickRate / this.rate;
      if (this.tickPhase >= 1) { this.tickPhase -= 1; const c = this.cylinder = (this.cylinder + 1) % Math.max(1, t.cylinders || 4); this.fireWant = clamp(1 + 0.10 * Math.sin(c * 2.4 + 1) + noise * clamp((t.burnVar || 0.04) * 4, 0.08, 0.4), 0.5, 1.5); this.tickGain = 0.65 + 0.35 * Math.abs(noise); this.tick = this.tickGain; this.ringY += 0.35 * this.tickGain; }
      this.tick *= this.tickDecay;
      const tickNoise = this.mechFilter.high(noise, 650, this.rate);
      this.ringZ += 0.40 * this.ringY; this.ringY += -0.40 * this.ringZ - 0.035 * this.ringY;   // tappet ring, about 3 kHz
      tick = mech * mic.tick + (this.budget >= 2 ? (tickNoise * this.tick * idleWeight * 0.006 + this.ringZ * (0.25 + 0.75 * idleWeight) * 0.03) * (1 - throttle * 0.75) : 0);
      const rawBlower = this.blowerFilter.low(blower, 6500, this.rate) * mic.blower;
      if (t.blown === 1) {
        const freq = 320 + 1900 * Math.sqrt(boost);
        this.phase = (this.phase + freq / this.rate) % 1;
        const spool = (Math.sin(this.phase * 2 * Math.PI) + 0.25 * Math.sin(this.phase * 4 * Math.PI)) * 0.016 * boost * (0.35 + 0.65 * throttle);
        const bovGain = t.bov === 3 ? 0.18 : t.bov === 2 ? 0.7 + 0.3 * Math.sin(this.phase * 35) : 1;
        const bov = this.bovFilter.high(noise, 850, this.rate) * this.bovValue * 0.045 * bovGain;
        forced = (rawBlower + spool + bov) * this.gains.turbo;
      } else if (t.blown === 2 || t.blown === 3) {
        const freq = Math.min(11000, rpm / 60 * (t.blown === 3 ? 9.2 * 6 : 2.15 * 6));
        this.phase = (this.phase + freq / this.rate) % 1;
        const whine = (Math.sin(this.phase * 2 * Math.PI) + 0.38 * Math.sin(this.phase * 4 * Math.PI + 0.5)) * 0.014 * (0.15 + 0.85 * boost) * (0.25 + 0.75 * n);
        forced = (rawBlower + whine) * this.gains.supercharger;
      }
      const tune = clamp(t.crackleTune || 0);
      if (this.crackle && tune && this.liftValue > 0.08 && n > 0.18) {
        const density = (2 + 13 * tune) * this.liftValue * n;
        if (this.noise() > 1 - density / this.rate * 2) this.pop = 0.6 + 0.4 * Math.abs(this.noise());
      }
      this.pop *= this.popDecay;
      if (this.crackle && this.pop > 0.0001) {
        const crackle = this.crackle2x.process(this.pop * this.noise() * 0.055 * tune * (this.mic === 'cabin' ? 0.4 : 1));
        l += crackle; r += crackle * 0.8;
      }
    } else {
      this.tick = 0; this.pop = 0;
      if (!t.propeller && !t.flap) {
        if (this.budget >= 1 && this.gains.intake > 0) air = this.inFilter.low(intake, 2400, this.rate) * mic.intake;
        tick = mech * mic.tick;
        if (t.blown === 1) forced = this.blowerFilter.low(blower, 6500, this.rate) * mic.blower * this.gains.turbo;
        else if (t.blown === 2 || t.blown === 3) forced = this.blowerFilter.low(blower, 6500, this.rate) * mic.blower * this.gains.supercharger;
      }
    }
    const mono = air * this.gains.intake + tick * this.gains.tick + forced;
    this.delay[this.delayPos] = mono;
    const delay = this.mic === 'cabin' ? 3 : this.mic === 'intake' ? 5 : 11;
    const delayed = this.delay[(this.delayPos - delay + this.delay.length) % this.delay.length];
    this.delayPos = (this.delayPos + 1) % this.delay.length;
    // Width per mic, on the side signal above 140 Hz only, so the bass stays centred.
    this.width += (mic.width - this.width) * 0.001;
    const L = l + mono, R = r + delayed, side = (L - R) * 0.5, wide = this.sideLow.high(side, 140, this.rate) * (this.width - 1);
    out[0][i] = L + wide; out[1][i] = R - wide;
  }
}

export function telemetry(x, gap = 0) {
  const get = (name, fallback = 0) => x[name] ? x[name]() : fallback;
  return {
    rpm: get('fo_rpm'), kmh: get('fo_kmh'), gear: get('fo_gear'), valve: get('fo_valve', 1),
    throttle: get('fo_throttle'), pedal: get('fo_pedal'), boost: get('fo_boost'), boostMax: get('fo_boost_max'),
    idle: get('fo_idle'), redline: get('fo_redline'), blown: get('fo_blown'), bov: get('fo_bov'),
    cylinders: get('fo_cylinders'), kind: get('fo_kind'), diesel: get('fo_diesel'), propeller: get('fo_propeller'),
    flap: get('fo_flap'), running: get('fo_running', 1), crackleTune: get('fo_crackle_tune'),
    aiRpm: get('fo_ai_rpm'), aiKmh: get('fo_ai_kmh'), aiGear: get('fo_ai_gear'), aiRedline: get('fo_ai_redline'),
    aiGears: get('fo_ai_gears'), raceActive: get('fo_race_active'), gap,
    aiThrottle: x.fo_ai_get ? x.fo_ai_get(0) : 0, aiPedal: x.fo_ai_get ? x.fo_ai_get(1) : 0,
    aiIdle: x.fo_ai_get ? x.fo_ai_get(2) : 0, aiBlown: x.fo_ai_get ? x.fo_ai_get(3) : 0,
    aiCylinders: x.fo_ai_get ? x.fo_ai_get(4) : 0, aiKind: x.fo_ai_get ? x.fo_ai_get(5) : 0,
    aiDiesel: x.fo_ai_get ? x.fo_ai_get(6) : 0, aiRunning: x.fo_ai_get ? x.fo_ai_get(7) : 0,
    aiStarter: x.fo_ai_get ? x.fo_ai_get(8) : 0, aiLimiter: x.fo_ai_get ? x.fo_ai_get(9) : 0,
    aiLimiterTarget: x.fo_ai_get ? x.fo_ai_get(10) : 0, aiCutCount: x.fo_ai_get ? x.fo_ai_get(11) : 0,
    aiCutRate: x.fo_ai_get ? x.fo_ai_get(12) : 0, aiShifting: x.fo_ai_get ? x.fo_ai_get(13) : 0,
    aiCut: x.fo_ai_get ? x.fo_ai_get(14) : 0, aiValve: x.fo_ai_get ? x.fo_ai_get(15) : 0,
    aiBoost: x.fo_ai_get ? x.fo_ai_get(16) : 0, aiBoostMax: x.fo_ai_get ? x.fo_ai_get(17) : 0,
    aiBov: x.fo_ai_get ? x.fo_ai_get(18) : 0, aiCrackleTune: x.fo_ai_get ? x.fo_ai_get(19) : 0,
    aiPropeller: x.fo_ai_get ? x.fo_ai_get(20) : 0, aiFlap: x.fo_ai_get ? x.fo_ai_get(21) : 0,
    aiShiftProgress: x.fo_ai_get ? x.fo_ai_get(22) : 0,
    webMode: x.fo_street_get ? x.fo_street_get(0) : 0, launch: x.fo_street_get ? x.fo_street_get(1) : 0,
    limiter: x.fo_street_get ? x.fo_street_get(2) : 0, heat: x.fo_street_get ? x.fo_street_get(3) : 0,
    grip: x.fo_street_get ? x.fo_street_get(4) : 0, smoke: x.fo_street_get ? x.fo_street_get(5) : 0,
    wheelie: x.fo_street_get ? x.fo_street_get(6) : 0, weight: x.fo_street_get ? x.fo_street_get(7) : 0,
    sideways: x.fo_street_get ? x.fo_street_get(8) : 0, pressure: x.fo_street_get ? x.fo_street_get(9) : 1,
    spray: x.fo_street_get ? x.fo_street_get(10) : 0, purge: x.fo_street_get ? x.fo_street_get(11) : 0,
    flame: x.fo_street_get ? x.fo_street_get(12) : 0, rolling: x.fo_street_get ? x.fo_street_get(13) : 0,
    load: x.fo_street_get ? x.fo_street_get(14) : 0, lift: x.fo_street_get ? x.fo_street_get(15) : 0,
    starter: x.fo_street_get ? x.fo_street_get(16) : 0, flare: x.fo_street_get ? x.fo_street_get(17) : 0,
    deact: x.fo_street_get ? x.fo_street_get(18) : 0, als: x.fo_street_get ? x.fo_street_get(20) : 0,
    slip: x.fo_street_get ? x.fo_street_get(21) : 0, window: x.fo_street_get ? x.fo_street_get(22) : 0,
    surface: x.fo_street_get ? x.fo_street_get(23) : 0, tire: x.fo_street_get ? x.fo_street_get(24) : 0, burnout: x.fo_street_get ? x.fo_street_get(25) : 0, corner: x.fo_street_get ? x.fo_street_get(26) : 0,
    misfire: x.fo_street_get ? x.fo_street_get(27) : 0, missed: x.fo_street_get ? x.fo_street_get(28) : 0, lash: x.fo_street_get ? x.fo_street_get(29) : 0, gearWhine: x.fo_street_get ? x.fo_street_get(30) : 0,
    limiterStyle: x.fo_street_get ? x.fo_street_get(31) : 0, curve: x.fo_street_get ? x.fo_street_get(32) : 0, revHang: x.fo_street_get ? x.fo_street_get(33) : 0, inertia: x.fo_street_get ? x.fo_street_get(34) : 0, deactCapable: x.fo_street_get ? x.fo_street_get(35) : 0, burnVar: x.fo_street_get ? x.fo_street_get(36) : 0,
    limiterTarget: x.fo_street_get ? x.fo_street_get(37) : 0, cutCount: x.fo_street_get ? x.fo_street_get(38) : 0, cutRate: x.fo_street_get ? x.fo_street_get(39) : 0, converterSlip: x.fo_street_get ? x.fo_street_get(40) : 0, rattle: x.fo_street_get ? x.fo_street_get(41) : 0, drone: x.fo_street_get ? x.fo_street_get(42) : 0, clutchBite: x.fo_street_get ? x.fo_street_get(43) : 0, converterStall: x.fo_street_get ? x.fo_street_get(44) : 0, converterLock: x.fo_street_get ? x.fo_street_get(45) : 0, shiftProgress: x.fo_street_get ? x.fo_street_get(46) : 0,
    cut: x.fo_street_get ? x.fo_street_get(47) : 0, shifting: x.fo_street_get ? x.fo_street_get(48) : 0,
    firing: x.fo_firing_events ? x.fo_firing_events() : 0, phase: x.fo_firing_phase ? x.fo_firing_phase() : 0, cycle: x.fo_cycle ? x.fo_cycle() : 720,
    simd: x.fo_simd ? x.fo_simd() : 0,
  };
}

// 4-point cubic: far less treble loss and aliasing than a straight line when the device is not at 48 kHz.
function hermite(a, j, f, mask) {
  const p = a[(j - 1) & mask], q = a[j & mask], r = a[(j + 1) & mask], s = a[(j + 2) & mask], c = (r - p) * 0.5, v = q - r, w = c + v, d = w + v + (s - q) * 0.5;
  return (((d * f) - (w + d)) * f + c) * f + q;
}

export class FoEngineRenderer {
  constructor(x, sampleRate = 48000, block = 64) {
    this.x = x; this.rate = sampleRate; this.ratio = 48000 / sampleRate; this.mixer = new FoMixer(48000); this.street = new StreetAudio(48000);
    this.size = 8192; this.mask = this.size - 1; this.left = new Float32Array(this.size); this.right = new Float32Array(this.size); this.rival = new Float32Array(this.size);
    this.readPos = 0; this.writePos = 0; this.gap = 0; this.block = block; this.maxBlock = Math.max(256, block); this.adaptive = block === 64;
    this.player = x.malloc(this.maxBlock * 2 * 4); this.ai = x.malloc(this.maxBlock * 4); this.layers = x.malloc(this.maxBlock * 3 * 4); this.wavePtr = x.fo_pulse_wave ? x.malloc(2048 * 4) : 0; this.cylinderPtr = x.fo_cylinder_info ? x.malloc(16 * 3 * 4) : 0;
    this.traffic = x.fo_traffic_audio ? x.malloc(this.maxBlock * 2 * 4) : 0; this.roadPtr = x.fo_traffic_car ? x.malloc(9 * 4) : 0;
    this.mixed = [new Float32Array(1), new Float32Array(1)]; this.last = {}; this.lastFiring = 0; this.fired = false; this.precompute();
  }
  config(mic, gains, crackle) { this.mixer.config(mic, gains, crackle); }
  reset() { const mic = this.mixer.mic, gains = this.mixer.gains, crackle = this.mixer.crackle; this.mixer = new FoMixer(48000); this.mixer.config(mic, gains, crackle); this.street.reset(); this.readPos = this.writePos = 0; this.left.fill(0); this.right.fill(0); this.rival.fill(0); this.last = {}; this.lastFiring = 0; this.fired = false; this.precompute(); if (this.x.fo_layer_budget) this.x.fo_layer_budget(this.street.budget.level); }
  precompute() {
    let header = 0.6;
    if (this.x.fo_pulse_wave && this.wavePtr) { this.x.fo_pulse_wave(this.wavePtr, 2048); this.street.setWave(new Float32Array(this.x.memory.buffer, this.wavePtr, 2048).slice()); }
    if (this.x.fo_cylinder_info && this.cylinderPtr) { const n = this.x.fo_cylinder_info(this.cylinderPtr, 16), data = new Float32Array(this.x.memory.buffer, this.cylinderPtr, n * 3), cycle = this.x.fo_cycle ? this.x.fo_cycle() : 720; for (let c = 0, s = 0; c < n; c++) { s += data[c * 3 + 1]; header = s / (c + 1); } this.street.setCylinders(Array.from({ length: n }, (_, c) => ({ angle: data[c * 3] / cycle, header: data[c * 3 + 1], bank: data[c * 3 + 2] }))); }
    this.mixer.pipes.tune(header, this.x.fo_spec_info ? this.x.fo_spec_info(40) || 0.06 : 0.06);
  }
  setThreads(memory) { this.street.setThreads(memory); }
  setCost(ms, frames) { const old = this.street.budget.level; this.street.budget.sample(ms, frames, this.rate); if (this.adaptive) this.block = this.street.budget.level <= 1 ? 128 : 64; if (old !== this.street.budget.level && this.x.fo_layer_budget) this.x.fo_layer_budget(this.street.budget.level); }
  setGap(gap) { this.gap = gap; }
  telemetry() { return { ...telemetry(this.x, this.gap), budget: this.street.budget.level, cpu: this.street.budget.mean, threadHits: this.street.threadHits, threadMiss: this.street.threadMiss, cylinderHits: this.street.cylinderHits, block: this.block }; }
  core() {
    const x = this.x, n = this.block;
    if (x.fo_render_split) x.fo_render_split(this.player, this.ai, this.layers, n);
    else { x.fo_render(this.player, n); new Float32Array(x.memory.buffer, this.ai, n).fill(0); new Float32Array(x.memory.buffer, this.layers, n * 3).fill(0); }
    const p = new Float32Array(x.memory.buffer, this.player, n * 2);
    const a = new Float32Array(x.memory.buffer, this.ai, n), l = new Float32Array(x.memory.buffer, this.layers, n * 3);
    this.last = this.telemetry(); this.mixer.telemetry(this.last, n / 48000); this.street.sync(this.last, n);
    // Highway traffic moves on the audio clock and is mixed after your car's microphone.
    let tr = null;
    if (this.traffic) { x.fo_traffic_step(n / 48000); if (x.fo_traffic_count()) { x.fo_traffic_audio(this.traffic, n); tr = new Float32Array(x.memory.buffer, this.traffic, n * 2); } }
    if (this.last.firing !== this.lastFiring) { this.fired = this.lastFiring >= 0; this.lastFiring = this.last.firing; }
    for (let i = 0; i < n; i++) {
      this.mixer.process(p[i * 2], p[i * 2 + 1], l[i * 3], l[i * 3 + 1], l[i * 3 + 2], this.mixed, 0);
      this.street.process(this.mixed, 0, this.last, this.mixer.mic, this.mixer.crackle);
      const j = this.writePos++ & this.mask;
      this.left[j] = this.mixed[0][0] + (tr ? tr[i * 2] : 0); this.right[j] = this.mixed[1][0] + (tr ? tr[i * 2 + 1] : 0); this.rival[j] = a[i];
    }
  }
  // What the highway screen needs, or null when traffic is off.
  road() {
    const x = this.x, p = this.roadPtr, n = p && x.fo_traffic_count ? x.fo_traffic_count() : 0;
    if (!n) return null;
    const read = (len) => new Float32Array(x.memory.buffer, p, len);
    const cars = Array.from({ length: n }, (_, i) => { x.fo_traffic_car(i, p); return Array.from(read(9)); });
    x.fo_traffic_status(p); const status = Array.from(read(8));
    x.fo_traffic_stats(p); const [crashes, , , flash] = read(4);
    x.fo_traffic_score(p); const [score, combo, near, meLat] = read(4);
    return { cars, status, crashes, flash, score, combo, near, meLat };
  }
  render(l, r, rival, frames) {
    this.fired = false;
    const cubic = this.ratio !== 1; while (this.writePos - this.readPos < Math.ceil(frames * this.ratio) + (cubic ? 3 : 0)) this.core();
    for (let n = 0; n < frames; n++) {
      const j = Math.floor(this.readPos), f = this.readPos - j;
      if (cubic) { l[n] = hermite(this.left, j, f, this.mask); r[n] = hermite(this.right, j, f, this.mask); if (rival) rival[n] = hermite(this.rival, j, f, this.mask); }
      else { const a = j & this.mask; l[n] = this.left[a]; r[n] = this.right[a]; if (rival) rival[n] = this.rival[a]; }
      this.readPos += this.ratio;
    }
    if (this.readPos > 1e9) { const drop = Math.floor(this.readPos); this.readPos -= drop; this.writePos -= drop; }
  }
}

export class FoMaster {
  constructor(rate = 48000) {
    this.rate = rate; this.env = 0; this.comp = 1; this.limit = 1; this.pos = 0;
    this.delay = Math.max(1, Math.round(rate * 0.002)); this.l = new Float32Array(this.delay); this.r = new Float32Array(this.delay);
    this.qv = new Float32Array(this.delay + 2); this.qp = new Int32Array(this.delay + 2); this.qh = 0; this.qt = 0;
    this.satPrevL = 0; this.satPrevR = 0; this.satZL = 0; this.satZR = 0; this.peak = 0; this.peakFrames = 0;
    const hz = (f) => 1 - Math.exp(-2 * Math.PI * f / rate), ms = (t) => 1 - Math.exp(-1 / (rate * t));
    this.aLow = hz(160); this.aHigh = hz(3200); this.fast = ms(0.012); this.slow = ms(0.16); this.release = ms(0.12);
    this.lowL = this.lowR = this.topL = this.topR = 0; this.lowEnv = this.highEnv = 0; this.lowGain = this.highGain = 1;
  }
  // Dynamic EQ: rein in boom below 160 Hz and glare above 3.2 kHz only while they are loud. Unity otherwise.
  bands(x, y) {
    this.lowL += this.aLow * (x - this.lowL); this.lowR += this.aLow * (y - this.lowR); this.topL += this.aHigh * (x - this.topL); this.topR += this.aHigh * (y - this.topR);
    const hl = x - this.topL, hr = y - this.topR, lp = (this.lowL * this.lowL + this.lowR * this.lowR) * 0.5, hp = (hl * hl + hr * hr) * 0.5;
    this.lowEnv += (lp - this.lowEnv) * (lp > this.lowEnv ? this.fast : this.slow); this.highEnv += (hp - this.highEnv) * (hp > this.highEnv ? this.fast : this.slow);
    const lowWant = this.lowEnv > 0.0484 ? Math.sqrt(Math.sqrt(0.0484 / this.lowEnv)) : 1, highWant = this.highEnv > 0.0144 ? Math.sqrt(Math.sqrt(0.0144 / this.highEnv)) : 1;   // 2:1 over 0.22 and 0.12 rms
    this.lowGain += (Math.max(0.6, lowWant) - this.lowGain) * this.fast; this.highGain += (Math.max(0.5, highWant) - this.highGain) * this.fast;
    this.eqL = x + (this.lowGain - 1) * this.lowL + (this.highGain - 1) * hl; this.eqR = y + (this.lowGain - 1) * this.lowR + (this.highGain - 1) * hr;
  }
  process(l, r, outL, outR) {
    const n = l.length, qlen = this.qv.length;
    for (let i = 0; i < n; i++) {
      this.bands(l[i] || 0, r[i] || 0); const x = this.eqL, y = this.eqR, power = (x * x + y * y) * 0.5;
      this.env += (power - this.env) * (power > this.env ? this.fast : this.slow);
      const rms = Math.sqrt(this.env), target = rms > 0.52 ? Math.pow(0.52 / rms, 1 - 1 / 2.2) : 1;
      this.comp += (target - this.comp) * (target < this.comp ? this.fast : this.slow);
      const sat = (v) => v / (1 + 0.045 * Math.abs(v)), xl = x * this.comp, xr = y * this.comp;
      const halfL = sat((this.satPrevL + xl) * 0.5), halfR = sat((this.satPrevR + xr) * 0.5), fullL = sat(xl), fullR = sat(xr);
      this.satZL += (halfL - this.satZL) * 0.65; this.satZR += (halfR - this.satZR) * 0.65; const firstL = this.satZL, firstR = this.satZR;
      this.satZL += (fullL - this.satZL) * 0.65; this.satZR += (fullR - this.satZR) * 0.65;
      const a = (firstL + this.satZL) * 0.5, b = (firstR + this.satZR) * 0.5; this.satPrevL = xl; this.satPrevR = xr;
      const j = this.pos % this.delay; this.l[j] = a; this.r[j] = b;
      while (this.qh !== this.qt && this.qp[this.qh] < this.pos - this.delay + 1) this.qh = (this.qh + 1) % qlen;
      const v = Math.max(Math.abs(a), Math.abs(b));
      while (this.qh !== this.qt && this.qv[(this.qt - 1 + qlen) % qlen] <= v) this.qt = (this.qt - 1 + qlen) % qlen;
      this.qv[this.qt] = v; this.qp[this.qt] = this.pos; this.qt = (this.qt + 1) % qlen;
      const peak = this.qv[this.qh]; this.pos++;
      const want = peak > 0.94 ? 0.94 / peak : 1;
      this.limit += (want - this.limit) * (want < this.limit ? 0.45 : this.release);
      const d = this.pos % this.delay, gl = this.l[d] * this.limit, gr = this.r[d] * this.limit;
      outL[i] = Math.abs(gl) < 0.97 ? gl : Math.sign(gl) * (0.97 + 0.02 * Math.tanh((Math.abs(gl) - 0.97) / 0.02));
      outR[i] = Math.abs(gr) < 0.97 ? gr : Math.sign(gr) * (0.97 + 0.02 * Math.tanh((Math.abs(gr) - 0.97) / 0.02));
      this.peak = Math.max(this.peak, Math.abs(outL[i]), Math.abs(outR[i])); this.peakFrames++;
    }
  }
}

export function rivalDoppler(t = {}) {
  const gap = Number.isFinite(t.gap) ? t.gap : 0, dist = Math.hypot(gap, 4), relative = ((t.aiKmh || 0) - (t.kmh || 0)) / 3.6 * gap / dist;
  return clamp(1 - relative / 343, 0.8, 1.3);
}

export function makeImpulse(ctx, space) {
  const cfg = SPACES[space] || SPACES.garage, rate = ctx.sampleRate, frames = Math.ceil(rate * cfg.duration);
  const b = ctx.createBuffer(2, frames, rate); let seed = cfg.seed;
  const noise = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 0x100000000 * 2 - 1; };
  const early = space === 'tunnel' ? [0.027, 0.061, 0.103, 0.161, 0.234, 0.32] : space === 'underpass' ? [0.011, 0.029, 0.052, 0.087, 0.14] : space === 'open' ? [0.008, 0.021] : [0.014, 0.031, 0.047, 0.072, 0.11];
  for (let c = 0; c < 2; c++) {
    const d = b.getChannelData(c); let z = 0;
    for (let i = 0; i < frames; i++) {
      const t = i / rate, n = noise(), live = Math.exp(-t * cfg.decay * 0.8); z += (n - z) * (0.05 + (0.13 + cfg.tone * 0.35) * live);   // walls and air eat the treble first
      const onset = Math.min(1, t / 0.012), env = Math.exp(-t * cfg.decay) * onset;
      d[i] = (n * 0.22 * live + z * 0.78) * env * 0.42;
    }
    for (let k = 0; k < early.length; k++) {
      const i = Math.round((early[k] + (c ? 0.0027 * (k + 1) : 0)) * rate);
      const g = cfg.early * Math.pow(0.68, k) * (k % 2 ? -1 : 1); for (let s = 0; s < 6 && i + s < frames; s++) d[i + s] += g * [0.45, 0.28, 0.14, 0.08, 0.03, 0.02][s];   // each bounce is softer than the last wall
    }
    const fade = Math.min(frames, Math.round(rate * 0.025));
    for (let i = 0; i < fade; i++) d[frames - 1 - i] *= i / fade;
  }
  return b;
}

export function wavBlob(chunks, rate = 48000) {
  const count = chunks.reduce((n, c) => n + c[0].length, 0), bytes = 44 + count * 4, out = new ArrayBuffer(bytes), v = new DataView(out);
  const text = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  text(0, 'RIFF'); v.setUint32(4, bytes - 8, true); text(8, 'WAVE'); text(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true); text(36, 'data'); v.setUint32(40, bytes - 44, true);
  let p = 44;
  for (const [l, r] of chunks) for (let i = 0; i < l.length; i++) { v.setInt16(p, clamp(l[i] || 0, -1, 1) * 32767, true); v.setInt16(p + 2, clamp(r[i] || 0, -1, 1) * 32767, true); p += 4; }
  return new Blob([out], { type: 'audio/wav' });
}
