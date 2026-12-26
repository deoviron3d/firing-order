// The engine and the final master are separate worklets so the HRTF/reverb
// graph can sit between them. The terminal and legacy C ABI stay unchanged.
import { FoEngineRenderer, FoMaster } from './audio-dsp.js';
import { readHabits } from './habits.js';

class FoProcessor extends AudioWorkletProcessor {
  constructor() {
    super({ numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [3] });
    this.ready = false; this.ex = null; this.renderer = null; this.blocks = 0; this.processed = 0; this.gap = 0; this.lastFiringMessage = -Infinity;
    this.controls = { auto: 1, trac: 1, crackle: 1, valve: 1, volume: 0.72, mic: 'exhaust', gains: null };
    this.pedals = { g: 0, b: 0, c: 0 }; this.selected = null; this.street = {}; this.threads = null;
    this.port.onmessage = (e) => { try { this.onCtl(e.data); } catch (err) { this.port.postMessage({ t: 'error', message: err.stack || err.message }); } }; this.port.start(); this.port.postMessage({ t: 'init' });
  }
  async load(module, bytes) {
    if (this.loading || this.ready) return; this.loading = true;
    if (!module && bytes) module = await WebAssembly.compile(bytes);
    if (!module) throw new Error('main thread did not provide the compiled module');
    const stub = () => 0, imports = new Proxy({}, { get: () => stub });
    const instance = await WebAssembly.instantiate(module, { wasi_snapshot_preview1: imports, env: imports });
    if (instance.exports._initialize) instance.exports._initialize();
    this.ex = instance.exports; this.renderer = new FoEngineRenderer(this.ex, sampleRate); if (this.threads) this.renderer.setThreads(this.threads); this.ready = true;
    this.port.postMessage({ t: 'ready' }); this.telemetry();
  }
  onCtl(m) {
    if (m.t === 'module') { this.load(m.module, m.bytes).catch((e) => this.port.postMessage({ t: 'error', message: e.stack || e.message })); return; }
    if (m.t === 'threads') { this.threads = m.memory; if (this.renderer) this.renderer.setThreads(m.memory); return; }
    if (!this.ready || !this.ex) return;
    const x = this.ex;
    switch (m.t) {
      case 'select':
        const same = this.selected === m.i; this.selected = m.i; if (!same) this.tune = {}; if (m.i < 0 && x.fo_build_select) x.fo_build_select(-m.i - 1); else x.fo_select(m.i); this.renderer.reset(); x.fo_set_auto(this.controls.auto); x.fo_set_traction(this.controls.trac);
        x.fo_set_crackle(this.controls.crackle); x.fo_set_valve(this.controls.valve); x.fo_set_volume(this.controls.volume);
        if (x.fo_set_mic) x.fo_set_mic(this.controls.mic === 'intake' ? 1 : this.controls.mic === 'cabin' ? 2 : 0);
        x.fo_pedals(this.pedals.g, this.pedals.b, this.pedals.c); if (m.i === this.selected && this.tune) for (const [k, v] of Object.entries(this.tune)) if (x.fo_tune_set) x.fo_tune_set(Number(k), v); break;
      case 'pedals': this.pedals = { g: m.g, b: m.b, c: m.c }; x.fo_pedals(m.g, m.b, m.c); break;
      case 'shift': x.fo_shift(m.d); break;
      case 'ignite': x.fo_ignite(); break;
      case 'auto': this.controls.auto = m.v; x.fo_set_auto(m.v); break;
      case 'trac': this.controls.trac = m.v; x.fo_set_traction(m.v); break;
      case 'crackle': this.controls.crackle = m.v; x.fo_set_crackle(m.v); this.renderer.config(null, null, !!m.v); break;
      case 'valve': this.controls.valve = m.v; x.fo_set_valve(m.v); break;
      case 'volume': this.controls.volume = m.v; x.fo_set_volume(m.v); break;
      case 'mic': this.controls.mic = m.v; if (x.fo_set_mic) x.fo_set_mic(m.v === 'intake' ? 1 : m.v === 'cabin' ? 2 : 0); this.renderer.config(m.v); break;
      case 'layers': this.controls.gains = m.v; this.renderer.config(null, m.v); break;
      case 'street': this.street[m.k] = m.v; if (x.fo_street_set) x.fo_street_set(m.k, m.v); break;
      case 'tune': if (!this.tune) this.tune = {}; if (m.reset) this.tune = {}; if (m.k !== undefined) { this.tune[m.k] = m.v; if (x.fo_tune_set) x.fo_tune_set(m.k, m.v); } break;
      case 'raceStart': x.fo_race_start(m.i); if (m.tune && x.fo_ai_tune_set) for (const [k, v] of Object.entries(m.tune)) x.fo_ai_tune_set(Number(k), v); break;
      case 'raceStop': x.fo_race_stop(); break;
      case 'rivalMeet': x.fo_rival_meet(m.skill, m.seed); this.port.postMessage({ t: 'react', v: x.fo_rival_react() }); break;
      case 'rivalKnow': x.fo_rival_know(m.launch, m.shift, m.feet, m.best, m.runs); break;
      case 'rivalLearn': x.fo_rival_learn(m.won); this.port.postMessage({ t: 'learned', car: m.car, habits: readHabits(x.fo_rival_habit) }); break;
      case 'rivalAgain': x.fo_rival_again(); this.port.postMessage({ t: 'react', v: x.fo_rival_react() }); break;
      case 'rivalDrive': x.fo_rival_drive(m.mode, m.since, m.left); break;
      case 'aiPedals': x.fo_ai_pedals(m.g, m.b, m.c); break;
      case 'aiShift': x.fo_ai_shift(m.d); break;
      case 'gap': this.gap = m.v; this.renderer.setGap(m.v); x.fo_race_gap(m.v); break;
      case 'line': if (x.fo_set_line) x.fo_set_line(m.p, m.a); break;
      case 'drag': x.fo_set_drag(m.v); break;
      case 'aiDrag': x.fo_ai_set_drag(m.v); break;
      case 'beep': x.fo_beep(m.hz, m.s); break;
      case 'thump': x.fo_thump(m.v); break;
      case 'whoosh': x.fo_whoosh(); break;
    }
    if (m.t === 'select' || m.t === 'raceStart') this.telemetry();
  }
  telemetry() { if (this.renderer) this.port.postMessage({ t: 'telemetry', ...this.renderer.telemetry(), processed: this.processed, lift: this.renderer.mixer.liftValue, bov: this.renderer.mixer.bovValue }); }
  process(_inputs, outputs) {
    const out = outputs[0]; if (!out || !out[0]) return true;
    if (!this.ready) return true;
    const clock = () => typeof performance !== 'undefined' ? performance.now() : Date.now(), t = clock(); this.processed++;
    try { this.renderer.render(out[0], out[1], out[2], out[0].length); this.renderer.setCost(clock() - t, out[0].length); }
    catch (e) { if (!this.failed) { this.failed = true; this.port.postMessage({ t: 'error', message: e.stack || e.message }); } return true; }
    const now = clock(), t0 = this.renderer.last;
    if (this.renderer.fired && now - this.lastFiringMessage >= 60 && t0.running && ((t0.launch && t0.limiter) || (t0.rpm < (t0.idle || 800) * 1.2 && (t0.pedal || 0) < 0.1))) { this.lastFiringMessage = now; this.port.postMessage({ t: 'firing', ...t0 }); }
    if (++this.blocks >= 12) { this.blocks = 0; this.telemetry(); }
    return true;
  }
}

class FoMasterProcessor extends AudioWorkletProcessor {
  constructor() {
    super({ numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
    this.master = new FoMaster(sampleRate); this.record = false; this.recordL = []; this.recordR = []; this.recordCount = 0; this.blocks = 0;
    this.port.onmessage = (e) => {
      if (e.data.t === 'bass') this.master.bass = !!e.data.v;
      if (e.data.t === 'record') { this.record = !!e.data.v; if (!this.record) { this.flush(); this.port.postMessage({ t: 'recordDone' }); } }
    };
  }
  flush() {
    if (!this.recordCount) return;
    const l = new Float32Array(this.recordCount), r = new Float32Array(this.recordCount); let p = 0;
    for (let i = 0; i < this.recordL.length; i++) { l.set(this.recordL[i], p); r.set(this.recordR[i], p); p += this.recordL[i].length; }
    this.port.postMessage({ t: 'record', l, r }, [l.buffer, r.buffer]); this.recordL = []; this.recordR = []; this.recordCount = 0;
  }
  process(inputs, outputs) {
    const out = outputs[0], input = inputs[0]; if (!out || !out[0]) return true;
    const l = input && input[0] ? input[0] : new Float32Array(out[0].length), r = input && input[1] ? input[1] : l;
    try { this.master.process(l, r, out[0], out[1]); } catch (e) { if (!this.failed) { this.failed = true; this.port.postMessage({ t: 'error', message: e.stack || e.message }); } return true; }
    if (this.record) { this.recordL.push(out[0].slice()); this.recordR.push(out[1].slice()); this.recordCount += out[0].length; if (this.recordCount >= 4096) this.flush(); }
    if (++this.blocks >= 120) { this.blocks = 0; this.port.postMessage({ t: 'stats', peak: this.master.peak }); this.master.peak = 0; }
    return true;
  }
}

registerProcessor('fo-processor', FoProcessor);
registerProcessor('fo-master', FoMasterProcessor);
