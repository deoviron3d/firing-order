// The rival's memory of each car, and the worker he practises in between races.
import { cachedFetch } from './cache.js';
import { simdSupported } from './street-threads.js';
import { cleanHabits, rivalLine, practiceWords } from './habits.js';
const KEY = 'firing-order-rival-v1';

export class Garage {
  constructor(show) { this.show = show; this.cars = {}; this.car = null; this.worker = null; this.id = 0; this.name = (i) => String(i); try { const d = JSON.parse(localStorage.getItem(KEY) || '{}'); if (d && typeof d === 'object' && !Array.isArray(d)) this.cars = d; } catch (_) {} }
  get(i) { return cleanHabits(this.cars[this.name(i)]); }
  put(i, h) { this.cars[this.name(i)] = cleanHabits(h); try { localStorage.setItem(KEY, JSON.stringify(this.cars)); } catch (_) {} }
  async practise(i, tune = {}) {
    if (this.car === i) return;
    this.rest(); this.car = i; const id = this.id; this.show(rivalLine(this.get(i)));
    if (typeof Worker === 'undefined' || (navigator.hardwareConcurrency || 4) < 3) return;      // no core to spare
    try {
      if (!this.worker) {
        let r = await cachedFetch(simdSupported() ? 'firing-order-core-simd.wasm' : 'firing-order-core.wasm'); if (!r.ok) r = await cachedFetch('firing-order-core.wasm'); const bytes = await r.arrayBuffer();
        if (!this.worker) { this.worker = new Worker(new URL('garage-worker.js', import.meta.url)); this.worker.onmessage = (e) => this.heard(e.data); this.worker.onerror = () => { this.worker = null; }; this.worker.postMessage({ t: 'load', bytes }, [bytes]); }
      }
      if (id === this.id) this.worker.postMessage({ t: 'practise', id, car: i, tune, habits: this.get(i), seed: Math.floor(Math.random() * 0x7fffffff) });
    } catch (_) {}      // he just does not practise
  }
  heard(m) {
    if (m.id !== this.id || this.car === null) return;
    if (m.t === 'run') this.put(this.car, m.habits);
    this.show(rivalLine(this.get(this.car), m.t === 'done' ? 'ready' : practiceWords(m.trying, m.rpm)));
  }
  rest() { if (this.car !== null) this.show(rivalLine(this.get(this.car))); this.car = null; this.id++; if (this.worker) this.worker.postMessage({ t: 'rest' }); }
}
