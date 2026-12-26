import { readFile } from 'node:fs/promises';
import { WASI } from 'node:wasi';
import { pathToFileURL } from 'node:url';
const dsp = process.env.FO_DSP ? await import(pathToFileURL(process.env.FO_DSP).href) : await import('./audio-dsp.js');
const { FoEngineRenderer, FoMaster } = dsp;
const wasi = new WASI({ version: 'preview1', args: [], env: {} });
const bytes = await readFile(process.env.FO_WASM || new URL('firing-order-core-simd.wasm', import.meta.url));
const { instance } = await WebAssembly.instantiate(bytes, { wasi_snapshot_preview1: wasi.wasiImport }); instance.exports._initialize(); const x = instance.exports;
x.fo_select(32); x.fo_set_auto(1); x.fo_set_volume(0.72); if (x.fo_street_set && process.env.FO_WEB_MODE !== '0') x.fo_street_set(0, 1); x.fo_pedals(1, 0, 0);
const renderer = new FoEngineRenderer(x, 48000, Number(process.env.FO_BLOCK || 64)), l = new Float32Array(128), r = new Float32Array(128), ai = new Float32Array(128), times = [];
for (let b = 0; b < 1900; b++) { const t = performance.now(); renderer.render(l, r, ai, 128); times.push(performance.now() - t); }
const stats = (a) => { a.sort((x, y) => x - y); return { mean: a.reduce((s, v) => s + v, 0) / a.length, p95: a[Math.floor(a.length * 0.95)], max: a.at(-1) }; };
const master = new FoMaster(48000), ml = new Float32Array(128), mr = new Float32Array(128), mt = [];
for (let i = 0; i < 128; i++) { l[i] = 0.4 * Math.sin(i * 2 * Math.PI * 500 / 48000); r[i] = -l[i]; }
for (let b = 0; b < 1900; b++) { const t = performance.now(); master.process(l, r, ml, mr); mt.push(performance.now() - t); }
console.log(JSON.stringify({ wasm: process.env.FO_WASM || 'firing-order-core-simd.wasm', blocks: times.length, frames: 128, coreBlock: renderer.block, renderer: stats(times), master: stats(mt), rpm: x.fo_rpm(), simd: x.fo_simd ? x.fo_simd() : 0, web: x.fo_street_get ? x.fo_street_get(0) : 0 }, null, 2));
