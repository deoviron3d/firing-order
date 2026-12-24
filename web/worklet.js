// Firing Order — AudioWorklet processor. Owns its own instance of the core
// WASM (the main thread keeps one for names and specs) and renders on the
// audio thread, so phone UI jank cannot crackle the sound. Control arrives
// over the port; telemetry goes back at ~30 Hz. If anything here fails to
// load, the page falls back to a ScriptProcessorNode (see app.js).

class FoProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ready = false;
    this.ex = null;
    this.scratch = 0;
    this.bufL = [];
    this.bufR = [];
    this.ratio = 48000 / sampleRate;   // the core renders at 48 kHz
    this.blocks = 0;
    this.port.onmessage = (e) => this.onCtl(e.data);
    this.load().catch(() => this.port.postMessage({ t: 'error' }));
  }

  async load() {
    const res = await fetch('firing-order-core.wasm');
    if (!res.ok) throw new Error('wasm ' + res.status);
    const bytes = await res.arrayBuffer();
    // The reactor core never touches the host (no files, no console output on
    // the render path), so every WASI import is a no-op success.
    const stub = () => 0;
    const imports = new Proxy({}, { get: () => stub });
    const { instance } = await WebAssembly.instantiate(bytes, { wasi_snapshot_preview1: imports, env: imports });
    if (instance.exports._initialize) instance.exports._initialize();
    this.ex = instance.exports;
    this.scratch = this.ex.malloc(4096 * 2 * 4);
    this.ready = true;
    this.port.postMessage({ t: 'ready' });
    this.telemetry();
  }

  onCtl(m) {
    if (!this.ready || !this.ex) return;
    const x = this.ex;
    switch (m.t) {
      case 'select': x.fo_select(m.i); break;
      case 'pedals': x.fo_pedals(m.g, m.b, m.c); break;
      case 'shift': x.fo_shift(m.d); break;
      case 'ignite': x.fo_ignite(); break;
      case 'auto': x.fo_set_auto(m.v); break;
      case 'trac': x.fo_set_traction(m.v); break;
      case 'crackle': x.fo_set_crackle(m.v); break;
      case 'valve': x.fo_set_valve(m.v); break;
      case 'volume': x.fo_set_volume(m.v); break;
      case 'raceStart': x.fo_race_start(m.i); break;
      case 'raceStop': x.fo_race_stop(); break;
      case 'aiPedals': x.fo_ai_pedals(m.g, m.b, m.c); break;
      case 'aiShift': x.fo_ai_shift(m.d); break;
      case 'gap': x.fo_race_gap(m.v); break;
      case 'drag': x.fo_set_drag(m.v); break;
      case 'aiDrag': x.fo_ai_set_drag(m.v); break;
      case 'beep': x.fo_beep(m.hz, m.s); break;
      case 'thump': x.fo_thump(m.v); break;
      case 'whoosh': x.fo_whoosh(); break;
    }
    if (m.t === 'select' || m.t === 'raceStart') this.telemetry();
  }

  telemetry() {
    const x = this.ex;
    if (!x) return;
    this.port.postMessage({
      t: 'telemetry', rpm: x.fo_rpm(), kmh: x.fo_kmh(), gear: x.fo_gear(), valve: x.fo_valve(),
      aiRpm: x.fo_ai_rpm(), aiKmh: x.fo_ai_kmh(), aiGear: x.fo_ai_gear(),
      aiRedline: x.fo_ai_redline(), aiGears: x.fo_ai_gears(),
    });
  }

  process(_inputs, outputs) {
    const outL = outputs[0][0];
    const outR = outputs[0][1];
    if (!this.ready) return true;   // silence until the core is up; the Node stays alive
    const x = this.ex;
    const N = outL.length;
    const need = Math.ceil(N * this.ratio) + 2;
    while (this.bufL.length < need) {
      x.fo_render(this.scratch, 256);
      const f = new Float32Array(x.memory.buffer, this.scratch, 512);
      for (let i = 0; i < f.length; i += 2) { this.bufL.push(f[i]); this.bufR.push(f[i + 1]); }
    }
    for (let i = 0; i < N; ++i) {
      const p = i * this.ratio, j = Math.floor(p), fr = p - j;
      outL[i] = this.bufL[j] * (1 - fr) + this.bufL[j + 1] * fr;
      outR[i] = this.bufR[j] * (1 - fr) + this.bufR[j + 1] * fr;
    }
    const drop = Math.floor(N * this.ratio);
    this.bufL.splice(0, drop);
    this.bufR.splice(0, drop);
    if (++this.blocks >= 12) { this.blocks = 0; this.telemetry(); }
    return true;
  }
}

registerProcessor('fo-processor', FoProcessor);
