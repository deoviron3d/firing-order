import { cachedFetch } from './cache.js';
import { RING, HEADER, DATA } from './street-audio.js';

export function simdSupported() {
  try { return WebAssembly.validate(new Uint8Array([0,97,115,109,1,0,0,0,1,5,1,96,0,1,123,3,2,1,0,10,10,1,8,0,65,0,253,15,253,98,11])); } catch (_) { return false; }
}

export class StreetThreads {
  constructor(status = () => {}) { this.status = status; this.workers = []; this.memory = null; this.header = null; this.pending = false; this.write = 0; this.id = 0; this.timer = null; this.t = {}; this.ready = false; }
  async init() {
    if (!globalThis.crossOriginIsolated || typeof SharedArrayBuffer === 'undefined' || typeof Worker === 'undefined' || !simdSupported()) { this.status('THREADS OFF · fallback'); return false; }
    try {
      const r = await cachedFetch('street-dsp.wasm'); if (!r.ok) throw new Error('threads unavailable');
      const module = await WebAssembly.compile(await r.arrayBuffer());
      this.memory = new WebAssembly.Memory({ initial: 16, maximum: 16, shared: true }); this.header = new Int32Array(this.memory.buffer, HEADER, 8);
      const count = Math.max(1, Math.min(2, (navigator.hardwareConcurrency || 2) - 1));
      for (let i = 0; i < count; i++) {
        const w = new Worker(new URL('street-worker.js', document.baseURI), { type: 'module' });
        this.workers.push(w); await new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error('thread timeout')), 4000); w.onmessage = (e) => { if (e.data.t === 'ready') { clearTimeout(timer); resolve(); } if (e.data.t === 'error') { clearTimeout(timer); reject(new Error(e.data.message)); } }; w.onerror = reject; w.postMessage({ t: 'init', module, memory: this.memory }); });
      }
      this.ready = true; this.status(`THREADS ${count} · SIMD`); await this.fill(); await this.fill(); this.timer = setInterval(() => this.fill(), 32); return true;
    } catch (e) { this.close(); this.status(`THREADS OFF · ${e.message || 'fallback'}`); return false; }
  }
  setTelemetry(t) { this.t = t; }
  async fill() {
    if (!this.ready || this.pending) return; const read = Atomics.load(this.header, 0); const ahead = this.write - read;
    if (ahead >= 4096) return; const frames = Math.min(2048, 4096 - ahead); if (!frames) return;
    this.pending = true; const start = this.write % RING, first = Math.min(frames, RING - start), id = ++this.id;
    const jobs = [];
    for (let kind = 0; kind < 3; kind++) for (const [offset, n] of [[0, first], [first, frames - first]]) if (n) jobs.push({ kind, offset, n });
    const speed = (this.t.kmh || 0) / 3.6, load = kind => kind === 0 ? Math.max(Math.abs(this.t.slip || 0), this.t.corner ? 0.5 : 0) : kind === 1 ? 0 : 1;
    const extra = kind => kind === 0 ? (this.t.surface || 0) + (this.t.corner ? 0.5 : 0) : (this.t.rpm || 0) / 9000;
    try {
      await Promise.all(jobs.map((j) => new Promise((resolve, reject) => {
        const w = this.workers[j.kind === 1 ? this.workers.length - 1 : 0], ptr = DATA + j.kind * RING * 4 + ((start + j.offset) % RING) * 4;
        let timer; const handler = (e) => { if (e.data.t === 'done' && e.data.id === id && e.data.kind === j.kind && e.data.offset === j.offset) { clearTimeout(timer); w.removeEventListener('message', handler); resolve(); } };
        w.addEventListener('message', handler); w.postMessage({ t: 'layer', id, kind: j.kind, offset: j.offset, ptr, frames: j.n, speed, load: load(j.kind), extra: extra(j.kind), seed: 0x6d2b79f5 + j.kind * 1777 });
        timer = setTimeout(() => { w.removeEventListener('message', handler); reject(new Error('layer timeout')); }, 2000);
      })));
      this.write += frames; Atomics.store(this.header, 1, this.write);
    } catch (_) { this.status('THREADS OFF · fallback'); this.close(); }
    finally { this.pending = false; }
  }
  close() { if (this.timer) clearInterval(this.timer); for (const w of this.workers) w.terminate(); this.workers = []; this.ready = false; }
}
