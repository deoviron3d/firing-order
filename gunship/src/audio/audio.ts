import { type Ev, type World } from '../sim/world';

const C = 343;
/** Synthesised sound. Everything heard arrives late by its distance. */
export class Sound {
  private c: AudioContext | null = null; private out!: GainNode; private sfx!: GainNode; private mus!: GainNode; private verb!: ConvolverNode;
  private white!: AudioBuffer; private brown!: AudioBuffer; private voices = 0; private drone!: GainNode; private wind!: GainNode; private droneF!: BiquadFilterNode;
  private pad!: BiquadFilterNode; private padG!: GainNode; private tension = 0; private beat = 0; private lastSmall = 0; private warnT = 0; private lastGun = 0; private radioT = 0;
  muted = false; speech = false; private lx = 0; private ly = 0; private lz = 0; private cabin = false;
  get state(): string { return this.c ? this.c.state : 'off'; }
  unlock(): void {
    if (this.c) { if (this.c.state !== 'running') void this.c.resume(); return; }
    const c = this.c = new AudioContext({ latencyHint: 'interactive' }), g = (v: number, to: AudioNode): GainNode => { const n = c.createGain(); n.gain.value = v; n.connect(to); return n; };
    const comp = c.createDynamicsCompressor(); comp.threshold.value = -16; comp.ratio.value = 7; comp.attack.value = 0.004; comp.release.value = 0.22; comp.connect(c.destination);
    this.out = g(this.muted ? 0 : 0.9, comp); this.sfx = g(1, this.out); this.mus = g(0.5, this.out);
    const noise = (sec: number, br: boolean): AudioBuffer => { const b = c.createBuffer(1, c.sampleRate * sec, c.sampleRate), d = b.getChannelData(0); let l = 0; for (let i = 0; i < d.length; i++) { const w = Math.random() * 2 - 1; if (br) { l = (l + 0.02 * w) / 1.02; d[i] = l * 3.5; } else d[i] = w; } return b; };
    this.white = noise(2, false); this.brown = noise(4, true);
    const ir = c.createBuffer(2, c.sampleRate * 2.6, c.sampleRate); for (let ch = 0; ch < 2; ch++) { const d = ir.getChannelData(ch); let l = 0; for (let i = 0; i < d.length; i++) { const t = i / d.length; l += ((Math.random() * 2 - 1) - l) * (0.5 - 0.42 * t); d[i] = l * (1 - t) ** 3.2; } }
    this.verb = c.createConvolver(); this.verb.buffer = ir; this.verb.connect(g(0.55, this.sfx));
    const loop = (b: AudioBuffer, type: BiquadFilterType, f: number, q: number): [GainNode, BiquadFilterNode] => { const s = c.createBufferSource(), fl = c.createBiquadFilter(), n = g(0, this.sfx); s.buffer = b; s.loop = true; fl.type = type; fl.frequency.value = f; fl.Q.value = q; s.connect(fl).connect(n); s.start(); return [n, fl]; };
    [this.drone, this.droneF] = loop(this.brown, 'lowpass', 240, 0.6); [this.wind] = loop(this.white, 'bandpass', 420, 0.4);
    // Four props beating against each other.
    for (const f of [67.5, 68.2, 69.1, 135.4]) { const o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f; const h = g(f > 100 ? 0.035 : 0.07, this.drone); o.connect(h); o.start(); }
    this.padG = g(0, this.mus); this.pad = c.createBiquadFilter(); this.pad.type = 'lowpass'; this.pad.frequency.value = 200; this.pad.connect(this.padG);
    for (const f of [55, 55.3, 82.4, 110.2, 130.8]) { const o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f; o.connect(g(f > 120 ? 0.05 : 0.12, this.pad)); o.start(); }
  }
  setMuted(m: boolean): void { this.muted = m; if (this.c) this.out.gain.setTargetAtTime(m ? 0 : 0.9, this.c.currentTime, 0.05); }
  listener(x: number, y: number, z: number, cabin: boolean): void { this.lx = x; this.ly = y; this.lz = z; this.cabin = cabin; }

  /** Noise burst: when, duration, filter sweep, gain, reverb send. */
  private burst(t: number, d: number, type: BiquadFilterType, f0: number, f1: number, g: number, wet = 0, br = false, a = 0.002): void {
    const c = this.c!; if (this.voices > 46 || g < 0.003) return; this.voices++;
    const s = c.createBufferSource(), f = c.createBiquadFilter(), n = c.createGain(); s.buffer = br ? this.brown : this.white; f.type = type; f.frequency.setValueAtTime(f0, t); f.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + d);
    n.gain.setValueAtTime(0, t); n.gain.linearRampToValueAtTime(g, t + a); n.gain.exponentialRampToValueAtTime(0.0008, t + d); s.connect(f).connect(n).connect(this.sfx);
    if (wet > 0) { const w = c.createGain(); w.gain.value = wet; n.connect(w).connect(this.verb); }
    s.start(t, Math.random() * 1.2); s.stop(t + d + 0.02); s.onended = () => { this.voices--; n.disconnect(); };
  }
  private tone(t: number, d: number, type: OscillatorType, f0: number, f1: number, g: number, wet = 0, to: AudioNode = this.sfx): void {
    const c = this.c!; if (this.voices > 46 || g < 0.003) return; this.voices++;
    const o = c.createOscillator(), n = c.createGain(); o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(Math.max(15, f1), t + d); n.gain.setValueAtTime(0, t); n.gain.linearRampToValueAtTime(g, t + 0.004); n.gain.exponentialRampToValueAtTime(0.0008, t + d); o.connect(n).connect(to);
    if (wet > 0) { const w = c.createGain(); w.gain.value = wet; n.connect(w).connect(this.verb); }
    o.start(t); o.stop(t + d + 0.02); o.onended = () => { this.voices--; n.disconnect(); };
  }
  private far(x: number, y: number, z: number): number { return Math.hypot(x - this.lx, y - this.ly, z - this.lz); }

  event(e: Ev, w: World): void {
    const c = this.c; if (!c || c.state !== 'running') { if (e.k === 'radio') this.say(e.s); return; }
    const now = c.currentTime + 0.01;
    switch (e.k) {
      case 'gun': {
        const k = this.cabin ? 1 : 0.3, d = this.cabin ? 0 : this.far(e.x, e.y, e.z) / C;
        if (e.s === '25') { if (now - this.lastGun < 0.045) break; this.lastGun = now; this.burst(now + d, 0.07, 'bandpass', 900, 380, 0.42 * k, 0.1); this.tone(now + d, 0.06, 'square', 130, 62, 0.16 * k); }
        else if (e.s === '40') { this.burst(now + d, 0.16, 'lowpass', 2600, 260, 0.8 * k, 0.35); this.tone(now + d, 0.2, 'sine', 125, 44, 0.75 * k, 0.2); if (this.cabin) { this.tone(now + 0.24, 0.09, 'triangle', 1900, 1500, 0.06, 0.2); this.tone(now + 0.31, 0.07, 'triangle', 2300, 1700, 0.045, 0.2); } }
        else { this.burst(now + d, 0.55, 'lowpass', 3200, 90, 1.15 * k, 0.6); this.tone(now + d, 0.7, 'sine', 92, 26, 1.2 * k, 0.4); if (this.cabin) { this.burst(now + 0.55, 0.1, 'bandpass', 1500, 700, 0.22, 0.4); for (const [q, f] of [[0.95, 880], [1.07, 1180], [1.17, 1010]] as const) this.tone(now + q, 0.32, 'triangle', f, f * 0.96, 0.08, 0.4); } }
        break; }
      case 'boom': {
        const r = this.far(e.x, e.y, e.z), t = now + r / C, big = e.s === '105' || e.s === 'arty' ? 1 : e.s === '25' ? 0.1 : e.s === 'aa' ? 0.5 : 0.45, k = Math.min(1, 150 / (r + 40)) * (this.cabin ? 0.75 : 1.1), dull = Math.max(260, 5200 * Math.exp(-r / 240));
        if (e.s === '25') { if (Math.random() < 0.4) this.burst(t, 0.09, 'lowpass', dull, 200, 0.3 * k); break; }
        // Sharp crack fades with range; the thump carries.
        this.burst(t, 0.12, 'lowpass', dull * 1.6, 300, 0.9 * k * big ** 0.5, 0.3); this.burst(t + 0.01, 0.6 + big * 1.6, 'lowpass', dull * 0.4, 45, 1.5 * k * big ** 0.6, 0.7, true); this.tone(t, 0.35 + big * 0.7, 'sine', 78 - big * 20, 22, 1.25 * k * big ** 0.6, 0.3);
        if (big === 1) this.burst(t + 0.35, 2.6, 'bandpass', 900, 240, 0.1 * k, 0.4); break; }
      case 'small': { if (now - this.lastSmall < 0.028) break; const r = this.far(e.x, e.y, e.z), k = Math.min(1, 60 / (r + 20)) * (this.cabin ? 0.35 : 1); if (k < 0.1 && Math.random() < 0.6) break; this.lastSmall = now; const t = now + r / C + Math.random() * 0.02, hv = e.s !== 'rifle'; this.burst(t, hv ? 0.085 : 0.055, 'lowpass', hv ? 2300 : 3600, 420, 0.34 * k, 0.28); break; }
      case 'shell': { const r = this.far(e.x, e.y, e.z), k = Math.min(1, 110 / (r + 30)) * (this.cabin ? 0.5 : 1), t = now + r / C; if (e.s === 'aa') { this.burst(t, 0.09, 'lowpass', 1500, 200, 0.4 * k, 0.3); break; } this.burst(t, 0.3, 'lowpass', 2600, 120, 0.7 * k, 0.4); this.tone(t, 0.25, 'sine', 100, 34, 0.6 * k); if (e.s === 'rocket') this.burst(t, 0.9, 'bandpass', 1900, 500, 0.3 * k, 0.2, false, 0.05); break; }
      case 'collapse': { const r = this.far(e.x, e.y, e.z), k = Math.min(1, 140 / (r + 40)), t = now + r / C; this.burst(t, 3.4, 'lowpass', 620, 60, 1.1 * k, 0.5, true, 0.15); for (let i = 0; i < 7; i++) this.burst(t + 0.1 + Math.random() * 1.6, 0.13, 'bandpass', 500 + Math.random() * 1200, 250, 0.22 * k, 0.3); break; }
      case 'chunk': { if (Math.random() < 0.5) break; const r = this.far(e.x, e.y, e.z), k = Math.min(1, 80 / (r + 30)); this.burst(now + r / C, 0.35, 'lowpass', 1400, 160, 0.3 * k, 0.2, true); break; }
      case 'arty': for (let i = 0; i < 4; i++) { const t = now + 5.6 + i * 1.1; this.tone(t, 1.6, 'sine', 1500 - i * 90, 420, 0.055, 0.5); } break;
      case 'missile': this.burst(now + this.far(e.x, e.y, e.z) / C, 1.6, 'bandpass', 2400, 500, 0.4, 0.4, false, 0.03); break;
      case 'flare': for (let i = 0; i < 6; i++) this.burst(now + i * 0.12, 0.16, 'highpass', 900, 2600, 0.28, 0.3); break;
      case 'hull': if (e.s) { this.burst(now, 0.9, 'lowpass', 1800, 70, 1.3, 0.5); this.tone(now, 0.6, 'sawtooth', 140, 38, 0.6, 0.3); for (let i = 0; i < 4; i++) this.tone(now + 0.4 + i * 0.26, 0.13, 'square', 720, 720, 0.09); } else this.burst(now, 0.08, 'bandpass', 2600, 1200, 0.35, 0.3); break;
      case 'warn': if (e.s === 'danger') { this.tone(now, 0.09, 'square', 980, 980, 0.05); this.tone(now + 0.13, 0.09, 'square', 980, 980, 0.05); } break;
      case 'held': case 'empty': this.tone(now, 0.12, 'square', 310, 240, 0.07); this.burst(now, 0.05, 'highpass', 2500, 1800, 0.12); break;
      case 'reload': this.burst(now, 0.08, 'bandpass', 1100, 600, 0.3, 0.3); this.burst(now + 0.14, 0.1, 'bandpass', 700, 360, 0.36, 0.3); break;
      case 'built': case 'point': if (e.k === 'built' && e.a !== 0) break; this.tone(now, 0.35, 'triangle', e.a === 0 ? 392 : 233, e.a === 0 ? 392 : 220, 0.09, 0.5, this.mus); this.tone(now + 0.16, 0.5, 'triangle', e.a === 0 ? 587 : 175, e.a === 0 ? 587 : 165, 0.09, 0.5, this.mus); break;
      case 'radio': this.chatter(now, e.s, e.a); this.say(e.s); break;
      default:
    }
    void w;
  }
  /** Voice-shaped blips through a radio band, one per syllable. */
  private chatter(now: number, s: string, pri: number): void {
    const c = this.c!; let t = Math.max(now, this.radioT); if (t - now > 2.5 && pri < 2) return; if (pri >= 3) t = now;
    const syl = Math.min(14, Math.max(2, Math.round(s.length / 3.4))), f = c.createBiquadFilter(), g = c.createGain(), base = 105 + (s.length * 13) % 60;
    f.type = 'bandpass'; f.frequency.value = 1500; f.Q.value = 0.9; g.gain.value = this.speech ? 0.12 : 0.5; f.connect(g).connect(this.out); this.burst(t, 0.05, 'highpass', 1800, 2400, 0.1); t += 0.06;
    for (let i = 0; i < syl; i++) {
      const o = c.createOscillator(), n = c.createGain(), v = c.createBiquadFilter(), d = 0.055 + ((s.charCodeAt(i % s.length) * 7) % 5) * 0.012; o.type = 'sawtooth'; const p = base * (1 + 0.16 * Math.sin(i * 1.7) - i * 0.012); o.frequency.setValueAtTime(p, t); o.frequency.linearRampToValueAtTime(p * 0.93, t + d);
      v.type = 'bandpass'; v.Q.value = 5; v.frequency.setValueAtTime(500 + ((s.charCodeAt((i * 3) % s.length) * 37) % 1500), t); v.frequency.linearRampToValueAtTime(600 + ((s.charCodeAt((i * 5) % s.length) * 53) % 1300), t + d); n.gain.setValueAtTime(0, t); n.gain.linearRampToValueAtTime(0.8, t + 0.01); n.gain.linearRampToValueAtTime(0, t + d); o.connect(v).connect(n).connect(f); o.start(t); o.stop(t + d + 0.01); t += d + 0.018;
    }
    this.burst(t + 0.02, 0.09, 'highpass', 2200, 1500, 0.12); this.radioT = t + 0.15; setTimeout(() => g.disconnect(), (t - now + 1) * 1000);
  }
  private say(s: string): void { if (!this.speech || this.muted || typeof speechSynthesis === 'undefined') return; if (speechSynthesis.pending) return; const u = new SpeechSynthesisUtterance(s); u.rate = 1.22; u.pitch = 0.75; u.volume = 0.9; speechSynthesis.speak(u); }

  update(w: World, dt: number, paused: boolean): void {
    const c = this.c; if (!c || c.state !== 'running') return; const now = c.currentTime, g = w.gs;
    this.drone.gain.setTargetAtTime(paused ? 0 : this.cabin ? 0.34 : 0.035, now, 0.25); this.droneF.frequency.setTargetAtTime(this.cabin ? 300 : 130, now, 0.3); this.wind.gain.setTargetAtTime(paused ? 0 : this.cabin ? 0.02 : 0.012, now, 0.4);
    // Tension follows contact, losses near the guns, and missiles.
    let hot = 0; for (const s of w.squads) if (!s.dead && s.side === 0 && w.time - s.contactT < 4) hot += s.supp > 40 ? 0.16 : 0.08;
    const tgt = Math.min(1, hot + (w.missiles.some((m) => m.on && !m.decoy) ? 0.6 : 0) + g.lock * 0.3 + (100 - g.hull) * 0.003 + (g.danger ? 0.1 : 0)); this.tension += (tgt - this.tension) * Math.min(1, dt * (tgt > this.tension ? 0.8 : 0.18)); const T = this.tension;
    this.padG.gain.setTargetAtTime(paused ? 0.03 : 0.07 + T * 0.13, now, 0.5); this.pad.frequency.setTargetAtTime(140 + T * 620, now, 0.5);
    if (!paused && now > this.beat && T > 0.12) { const iv = 0.62 - T * 0.24; this.beat = Math.max(now, this.beat + iv); this.tone(this.beat, 0.3, 'sine', 74, 33, 0.2 + T * 0.3, 0.15, this.mus); if (T > 0.45) this.burst(this.beat + iv / 2, 0.05, 'highpass', 5000, 7000, 0.05 * T); }
    if (!paused && now > this.warnT) { const m = w.missiles.find((q) => q.on && !q.decoy); if (m) { const d = Math.hypot(m.x - g.x, m.y - g.y, m.z - g.z); this.tone(now, 0.07, 'square', 1450, 1450, 0.08); this.warnT = now + Math.max(0.1, Math.min(0.4, d / 1100)); } else if (g.lock > 0 && g.lockKind !== 'zu') { this.tone(now, 0.1, 'square', 820, 820, 0.045); this.warnT = now + 0.75 - g.lock * 0.45; } }
  }
}
