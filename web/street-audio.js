const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const smooth = (x) => { x = clamp(x); return x * x * (3 - 2 * x); };
export const RING = 8192, HEADER = 65536, DATA = 131072;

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
  gain(layer) { return layer === 'rattle' ? (this.level >= 3 ? 1 : 0) : layer === 'wind' ? (this.level >= 2 ? 1 : 0) : layer === 'road' ? (this.level >= 1 ? 1 : 0) : 1; }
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

export class StreetAudio {
  constructor(rate = 48000) {
    this.rate = rate; this.seed = 0x51a7e19d; this.phase = 0; this.gearPhase = 0; this.wavePhase = 0; this.wave = null;
    this.roadZ = 0; this.windZ = 0; this.windY = 0; this.rattleZ = 0; this.rattlePhase = 0; this.prevPedal = 0; this.lash = 0;
    this.pop = 0; this.crackle = new Crackle2x(); this.budget = new VoiceBudget(); this.gains = { road: 1, wind: 1, rattle: 1 };
    this.shared = null; this.header = null; this.layers = null; this.read = 0; this.threadHits = 0; this.threadMiss = 0;
  }
  noise() { let x = this.seed; x ^= x << 13; x ^= x >>> 17; x ^= x << 5; this.seed = x >>> 0; return this.seed / 0x100000000 * 2 - 1; }
  setWave(wave) { this.wave = wave; this.wavePhase = 0; }
  setThreads(memory) {
    if (!memory) return; this.shared = memory; this.header = new Int32Array(memory.buffer, HEADER, 8);
    this.layers = [0, 1, 2].map((k) => new Float32Array(memory.buffer, DATA + k * RING * 4, RING)); this.read = Atomics.load(this.header, 0);
  }
  reset() { this.wavePhase = 0; this.pop = 0; this.lash = 0; this.prevPedal = 0; }
  threadSample() {
    if (!this.header) return null;
    const w = Atomics.load(this.header, 1); if (w <= this.read) { this.threadMiss++; return null; }
    const j = this.read % RING, values = this.layers.map((a) => a[j]); this.read++; Atomics.store(this.header, 0, this.read); this.threadHits++; return values;
  }
  process(out, i, t, mic, crackle) {
    if (!t.webMode || t.propeller || t.flap) return;
    const rpm = Math.max(0, t.rpm || 0), speed = Math.max(0, t.kmh || 0) / 3.6, pedal = clamp(t.pedal || 0), gear = t.gear || 0;
    const n = this.noise(), sp = clamp(speed / 65), slip = clamp(Math.abs(t.slip || 0)), surface = t.surface || 0;
    this.windZ += (n - this.windZ) * 0.10; this.windY += (n - this.windY) * 0.025;
    const threaded = this.threadSample(); let road = 0, wind = 0, rattle = 0;
    if (threaded) { road = threaded[0]; wind = threaded[1]; rattle = threaded[2]; }
    else {
      this.roadZ += (n - this.roadZ) * (surface === 1 ? 0.28 : 0.17);
      road = this.roadZ * sp * (surface === 1 ? 0.18 : 0.11) + n * (slip * 0.035 + (t.corner ? sp * 0.055 : 0));
      wind = (this.windZ - this.windY) * sp * sp * 0.12;
      const center = (rpm - 2350) / 350, band = Math.max(0, 1 - Math.abs(center)) + Math.max(0, 1 - Math.abs((rpm - 4100) / 450)) * 0.45;
      this.rattleZ += (n - this.rattleZ) * 0.18; this.rattlePhase = (this.rattlePhase + (35 + rpm * 0.018) / this.rate) % 1;
      rattle = (Math.sin(this.rattlePhase * 2 * Math.PI) * 0.045 + this.rattleZ * 0.035) * band;
    }
    this.phase = (this.phase + (35 + sp * 80) / this.rate) % 1;
    for (const k of ['road', 'wind', 'rattle']) { const target = this.budget.gain(k); this.gains[k] += (target - this.gains[k]) * 0.0007; }
    const gearHz = (gear ? (100 + gear * 65) + speed * (8 + gear * 2) : 0);
    this.gearPhase = (this.gearPhase + gearHz / this.rate) % 1;
    const gearSound = gear && speed > 3 ? (Math.sin(this.gearPhase * 2 * Math.PI) + 0.3 * Math.sin(this.gearPhase * 4 * Math.PI)) * 0.009 * clamp(speed / 35) * (0.4 + 0.6 * pedal) : 0;
    if (Math.abs(pedal - this.prevPedal) > 0.055 && gear && speed > 3) this.lash = Math.max(this.lash, Math.min(1, Math.abs(pedal - this.prevPedal) * 4));
    this.prevPedal = pedal; this.lash *= Math.exp(-1 / (this.rate * 0.035));
    const lash = this.lash * n * 0.10;
    let pulse = 0;
    if (this.wave && rpm > 100) { this.wavePhase = (this.wavePhase + rpm / 60 / 2 / this.rate) % 1; const p = this.wavePhase * (this.wave.length - 1), j = Math.floor(p), f = p - j; pulse = (this.wave[j] * (1 - f) + this.wave[j + 1] * f) * 0.012 * (0.25 + 0.75 * pedal); }
    let pop = 0;
    if (crackle && (t.flame > 0.05 || t.lift > 0.08)) {
      const density = (t.flame > 0.05 ? 26 : 3 + 9 * (t.crackleTune || 0)) * Math.max(t.flame || 0, t.lift || 0);
      if (this.noise() > 1 - density / this.rate * 2) this.pop = 0.65 + 0.35 * Math.abs(this.noise());
    }
    this.pop *= Math.exp(-1 / (this.rate * 0.014));
    if (crackle) pop = this.crackle.process(this.pop * n * 0.10 * (mic === 'cabin' ? 0.45 : 1));
    const purge = t.purge ? n * 0.055 : 0;
    const buffet = t.window && mic === 'cabin' ? (this.windZ - this.windY) * sp * 0.10 * (0.5 + 0.5 * Math.sin(this.phase)) : 0;
    const mono = road * this.gains.road + (wind + buffet) * this.gains.wind * (mic === 'cabin' ? 1.2 : 0.55) + (mic === 'cabin' ? rattle * this.gains.rattle : 0) + gearSound + lash + pulse + pop + purge;
    out[0][i] += mono; out[1][i] += mono * (mic === 'cabin' ? 0.85 : 0.92);
  }
}
