const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const smooth = (x) => { x = clamp(x); return x * x * (3 - 2 * x); };
export const RING = 8192, HEADER = 65536, DATA = 131072, MAX_CYL = 16, CYL_LAYER = 3;
export const rattleBands = (t = {}) => { const idle = t.idle || 750, red = t.redline || 6500, drone = Number.isFinite(t.drone) && t.drone > 0 ? clamp(t.drone) - 0.3 : 0; return [idle + (red - idle) * (0.28 - drone * 0.08), idle + (red - idle) * (0.62 + drone * 0.08)]; };
export const rattleGain = (t = {}) => t.rattle > 0 ? 0.35 + clamp(t.rattle) * 1.3 : 1;

export class VoiceBudget {
  constructor() { this.mean = 0; this.level = 3; this.count = 0; this.over = 0; this.under = 0; }
  sample(ms, frames, rate = 48000) {
    if (!Number.isFinite(ms) || !frames) return;
    this.mean += (ms - this.mean) * 0.12; this.count++;
    const budget = frames / rate * 1000 * 0.72;
    if (this.mean > budget) { this.over++; this.under = 0; } else { this.under++; this.over = 0; }
    if (this.over >= 12 && this.level > 0) { this.level = Math.max(0, this.level - 1); this.over = 0; }
    if (this.under >= 120 && this.level < 3) { this.level++; this.under = 0; }
  }
  gain(layer) {
    if (layer === 'rattle') return this.level >= 3 ? 1 : 0;
    if (layer === 'wind' || layer === 'tick' || layer === 'cylinder') return this.level >= 2 ? 1 : 0;
    if (layer === 'road' || layer === 'intake') return this.level >= 1 ? 1 : 0;
    return 1;
  }
}

export class Crackle2x {
  constructor() { this.prev = 0; this.z = 0; this.z2 = 0; }
  process(x) {
    const a = this.prev + (x - this.prev) * 0.5, b = x; this.prev = x;
    const sat = (v) => v / (1 + 0.38 * Math.abs(v));
    this.z += (sat(a) - this.z) * 0.60; this.z2 += (this.z - this.z2) * 0.60;
    const first = this.z2; this.z += (sat(b) - this.z) * 0.60; this.z2 += (this.z - this.z2) * 0.60;
    return (first + this.z2) * 0.5;
  }
}

// 2x oversampled load harmonics. Only what the curve adds is filtered; the dry signal passes untouched, 11 samples late.
const HALF = (() => { const h = []; let sum = 0; for (let k = 0; k <= 22; k += 2) { const x = k - 11, v = Math.sin(Math.PI * x / 2) / (Math.PI * x) * (0.42 + 0.5 * Math.cos(Math.PI * x / 12) + 0.08 * Math.cos(2 * Math.PI * x / 12)); h.push(v); sum += v; } return Float64Array.from(h, (v) => v * 0.5 / sum); })();
export class Harmonics2x {
  constructor() { this.x = new Float64Array(32); this.even = new Float64Array(32); this.odd = new Float64Array(16); this.p = 0; this.dc = 0; }
  process(v, drive) {
    const p = this.p = (this.p + 15) & 15, x = this.x, e = this.even; x[p] = x[p + 16] = v;
    if (drive < 0.001) { e[p] = e[p + 16] = this.odd[p] = 0; return x[p + 11]; }
    let a = 0, y = 0; for (let k = 0; k < 6; k++) a += HALF[k] * (x[p + k] + x[p + 11 - k]);
    const u = 2 * a, w = x[p + 5], uu = u * u, ww = w * w;
    e[p] = e[p + 16] = drive * uu * (0.5 + 0.6 * u) / (1 + uu); this.odd[p] = drive * ww * (0.5 + 0.6 * w) / (1 + ww);
    for (let k = 0; k < 6; k++) y += HALF[k] * (e[p + k] + e[p + 11 - k]);
    y += 0.5 * this.odd[(p + 6) & 15]; this.dc += (y - this.dc) * 0.004;
    return x[p + 11] + y - this.dc;
  }
}

export class StreetAudio {
  constructor(rate = 48000) {
    this.rate = rate; this.seed = 0x51a7e19d; this.phase = 0; this.gearPhase = 0; this.wavePhase = 0; this.wave = null; this.cylinders = [];
    this.roadZ = 0; this.roadY = 0; this.roadPhase = 0; this.scrubPhase = 0; this.windZ = 0; this.windY = 0; this.buffetZ = 0; this.buffetY = 0;
    this.rattleZ = 0; this.rattlePhase = 0; this.rattleEnv = 0; this.dronePhase = 0; this.prevPedal = 0; this.pedalSmooth = 0; this.lash = 0; this.lastLash = 0;
    this.pop = 0; this.crackle = new Crackle2x(); this.lashDecay = Math.exp(-1 / (rate * 0.035)); this.popDecay = Math.exp(-1 / (rate * 0.014)); this.budget = new VoiceBudget(); this.gains = { road: 1, wind: 1, rattle: 1, cylinder: 1 };
    this.guide = new Float32Array(512); this.guidePos = 0; this.guideZ = 0; this.guideLen = 0.6; this.shaftPhase = 0; this.clunk = 0;
    this.shared = null; this.header = null; this.layers = null; this.read = 0; this.available = 0; this.threadGeneration = -1; this.threadIndex = 0; this.threadHits = 0; this.threadMiss = 0; this.cylinderHits = 0;
  }
  noise() { let x = this.seed; x ^= x << 13; x ^= x >>> 17; x ^= x << 5; this.seed = x >>> 0; return this.seed / 0x100000000 * 2 - 1; }
  setWave(wave) { this.wave = wave; this.wavePhase = 0; }
  setCylinders(cylinders) { this.cylinders = cylinders; if (cylinders.length) this.guideLen = clamp(cylinders.reduce((s, c) => s + c.header, 0) / cylinders.length, 0.25, 1.4); }
  setThreads(memory) {
    if (!memory) return; this.shared = memory; this.header = new Int32Array(memory.buffer, HEADER, 8);
    this.layers = Array.from({ length: CYL_LAYER + MAX_CYL }, (_, k) => new Float32Array(memory.buffer, DATA + k * RING * 4, RING)); this.read = Atomics.load(this.header, 0); this.available = 0; this.threadGeneration = -1;
  }
  reset() { this.guide.fill(0); this.guideZ = 0; this.wavePhase = 0; this.pop = 0; this.lash = 0; this.dronePhase = 0; this.prevPedal = this.pedalSmooth = 0; this.lastLash = 0; this.threadGeneration = -1; }
  sync(t, frames) {
    if (!Number.isFinite(t.phase)) return;
    const cycle = t.cycle || 720, advance = (t.rpm || 0) / 60 * 360 / cycle * frames / this.rate;
    this.wavePhase = ((t.phase - advance) % 1 + 1) % 1;
  }
  threadSample() {
    if (!this.header || !Atomics.load(this.header, 3)) return null;
    const generation = Atomics.load(this.header, 2); if (generation !== this.threadGeneration) { this.threadGeneration = generation; this.read = Atomics.load(this.header, 0); this.available = 0; }
    if (this.read >= this.available) this.available = Atomics.load(this.header, 1);
    if (this.available <= this.read) { this.threadMiss++; return null; }
    const j = this.read % RING; this.threadIndex = j; this.read++; Atomics.store(this.header, 0, this.read); this.threadHits++; return [this.layers[0][j], this.layers[1][j], this.layers[2][j]];
  }
  cylinder(c, fallback) {
    if (this.budget.level < 2) return 0;
    if (this.header && this.threadIndex !== null && this.available > this.read - 1 && Atomics.load(this.header, 3) && Atomics.load(this.header, 4) === this.cylinders.length && c < this.cylinders.length) { this.cylinderHits++; return this.layers[CYL_LAYER + c][this.threadIndex]; }
    return fallback;
  }
  process(out, i, t, mic, crackle) {
    if (!t.webMode || t.propeller || t.flap) return;
    const rpm = Math.max(0, t.rpm || 0), speed = Math.max(0, t.kmh || 0) / 3.6, pedal = clamp(t.pedal || 0), gear = t.gear || 0;
    const n = this.noise(), sp = clamp(speed / 65), slip = clamp(Math.abs(t.slip || 0)), surface = t.surface || 0;
    this.windZ += (n - this.windZ) * 0.10; this.windY += (n - this.windY) * 0.025;
    this.buffetZ += (n - this.buffetZ) * 0.006; this.buffetY += (n - this.buffetY) * 0.025;
    this.phase = (this.phase + (12 + sp * 16) / this.rate) % 1;
    this.roadPhase = (this.roadPhase + speed / 7 / this.rate) % 1; this.scrubPhase = (this.scrubPhase + (720 + sp * 180) / this.rate) % 1;
    const threaded = this.threadSample(); this.threadIndex = threaded ? this.threadIndex : null; let road = 0, wind = 0, rattle = 0;
    if (threaded) { road = threaded[0]; wind = threaded[1]; rattle = threaded[2]; }
    else {
      const a = surface === 1 ? 0.28 : surface === 2 ? 0.13 : surface === 3 ? 0.24 : surface === 4 ? 0.10 : 0.17;
      const base = surface === 1 ? 0.18 : surface === 2 ? 0.085 : surface === 3 ? 0.14 : surface === 4 ? 0.12 : 0.11;
      this.roadZ += (n - this.roadZ) * a; this.roadY += (n - this.roadY) * 0.045;
      const corner = t.corner ? sp * (0.45 + 0.55 * pedal) : 0, scrub = Math.max(corner, clamp((slip - 0.20) * 1.5));
      road = (this.roadZ * base + (this.roadZ - this.roadY) * 0.045) * sp + (Math.sin(this.scrubPhase * 2 * Math.PI) * 0.055 + n * 0.045) * scrub * (surface === 4 ? 0.25 : 1);
      if (surface === 3) road += Math.sin(this.roadPhase * 2 * Math.PI) * 0.025 * sp;
      if (surface === 4) road += (n - this.roadZ) * 0.075 * sp * sp;
      wind = (this.windZ - this.windY) * sp * sp * 0.12;
      const bands = rattleBands(t), center = (rpm - bands[0]) / 350, band = Math.max(0, 1 - Math.abs(center)) + Math.max(0, 1 - Math.abs((rpm - bands[1]) / 450)) * 0.45;
      this.rattleZ += (n - this.rattleZ) * 0.18; this.rattlePhase = (this.rattlePhase + (35 + rpm * 0.018) / this.rate) % 1; this.rattleEnv += (band - this.rattleEnv) * 0.001;
      this.dronePhase = (this.dronePhase + rpm / 120 / this.rate) % 1;
      const drone = (Math.sin(this.dronePhase * 2 * Math.PI) + 0.25 * Math.sin(this.dronePhase * 4 * Math.PI)) * clamp(t.drone || 0) * 0.012 * (0.3 + 0.7 * this.rattleEnv) * clamp(rpm / 750);
      rattle = (Math.sin(this.rattlePhase * 2 * Math.PI) * 0.045 + this.rattleZ * 0.035) * this.rattleEnv * rattleGain(t) + drone;
    }
    const level = this.budget.level, gains = this.gains;   // same thresholds as VoiceBudget.gain()
    gains.road += ((level >= 1 ? 1 : 0) - gains.road) * 0.0007; gains.wind += ((level >= 2 ? 1 : 0) - gains.wind) * 0.0007;
    gains.rattle += ((level >= 3 ? 1 : 0) - gains.rattle) * 0.0007; gains.cylinder += ((level >= 2 ? 1 : 0) - gains.cylinder) * 0.0007;
    const gearHz = gear ? (100 + gear * 65) + speed * (8 + gear * 2) : 0;
    this.gearPhase = (this.gearPhase + gearHz / this.rate) % 1;
    this.shaftPhase = (this.shaftPhase + rpm / 60 / this.rate) % 1;   // tooth mesh with shaft-rate sidebands; the coast flank sings an octave up
    const gearSound = gear && speed > 3 ? (Math.sin(this.gearPhase * 2 * Math.PI) + (0.55 - 0.25 * pedal) * Math.sin(this.gearPhase * 4 * Math.PI)) * (1 + 0.3 * Math.sin(this.shaftPhase * 2 * Math.PI)) * 0.011 * clamp(speed / 35) * (0.4 + 0.6 * pedal) * (t.gearWhine ? Math.min(2, t.gearWhine) : 0.35) : 0;
    this.pedalSmooth += (pedal - this.pedalSmooth) * 0.0007;
    if (Math.abs(pedal - this.pedalSmooth) > 0.12 && gear && speed > 3 && this.lash < 0.01) { this.lash = Math.min(1, Math.abs(pedal - this.pedalSmooth) * 3); this.clunk = 0; }
    if ((t.lash || 0) !== this.lastLash) { if (gear && speed > 3) { this.lash = Math.max(this.lash, 0.7); this.clunk = 0; } this.lastLash = t.lash || 0; }
    this.prevPedal = pedal; this.lash *= this.lashDecay;
    const lash = this.lash > 0.0001 ? this.lash * (Math.sin(this.clunk * 145) * 0.09 + Math.sin(this.clunk * 610) * 0.04 * this.lash + n * 0.04) : 0; this.clunk += 2 * Math.PI / this.rate;
    let pulse = 0;
    if (this.wave && rpm > 100) {
      const cycle = t.cycle || 720; this.wavePhase = (this.wavePhase + rpm / 60 * 360 / cycle / this.rate) % 1;
      const p = this.wavePhase * (this.wave.length - 1), j = Math.floor(p), f = p - j; pulse = (this.wave[j] * (1 - f) + this.wave[j + 1] * f) * 0.012 * (0.25 + 0.75 * pedal);
      if (this.cylinders.length && this.gains.cylinder > 0.01) {
        for (let c = 0; c < this.cylinders.length; c++) {
          const v = this.cylinders[c], d = Math.abs(((this.wavePhase - v.angle - v.header * 0.35 / (2 * Math.PI) + 0.5) % 1 + 1) % 1 - 0.5);
          if (d > 0.07) continue;
          const gate = Math.pow(Math.max(0, 1 - d / 0.07), 3), texture = this.cylinder(c, n * (0.6 + 0.2 * (c % 3)));
          pulse += texture * gate * 0.014 * (0.25 + 0.75 * pedal) * this.gains.cylinder * (0.8 + 0.2 * Math.min(1, v.header));
        }
      }
    }
    // Primary-pipe waveguide: shut at the valve, open at the collector. Hot gas shortens it, so the note climbs with load.
    if (this.budget.level >= 1) {
      const d = Math.min(500, 2 * this.guideLen / (430 + 170 * pedal) * this.rate), at = this.guidePos - d + 512, j = Math.floor(at), f = at - j;
      const back = this.guide[j & 511] * (1 - f) + this.guide[(j + 1) & 511] * f; this.guideZ += (back - this.guideZ) * (0.35 + 0.3 * pedal);
      this.guide[this.guidePos] = pulse - 0.72 * this.guideZ; this.guidePos = (this.guidePos + 1) & 511; pulse -= 12 * this.guideZ;
    }
    let pop = 0;
    if (crackle && (t.flame > 0.05 || t.lift > 0.08)) {
      const density = (t.flame > 0.05 ? 26 : (3 + 9 * (t.crackleTune || 0)) * (0.30 + 0.70 * (t.load || 0))) * Math.max(t.flame || 0, t.lift || 0);
      if (this.noise() > 1 - density / this.rate * 2) this.pop = 0.65 + 0.35 * Math.abs(this.noise());
    }
    this.pop *= this.popDecay;
    if (crackle && this.pop > 0.0001) pop = this.crackle.process(this.pop * n * 0.10 * (mic === 'cabin' ? 0.45 : 1));
    const purge = t.purge ? n * 0.055 : 0;
    const buffet = t.window && mic === 'cabin' ? ((this.buffetZ - this.buffetY) * 0.8 + Math.sin(this.phase * 2 * Math.PI) * 0.12) * sp * sp * 0.18 : 0;
    const mono = road * this.gains.road + (wind + buffet) * this.gains.wind * (mic === 'cabin' ? 1.2 : 0.55) + (mic === 'cabin' ? rattle * this.gains.rattle : 0) + gearSound + lash + pulse + pop + purge;
    out[0][i] += mono; out[1][i] += mono * (mic === 'cabin' ? 0.85 : 0.92);
  }
}
