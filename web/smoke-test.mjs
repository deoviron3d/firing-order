// Smoke test for the WebAssembly build: loads web/firing-order-core.wasm
// under Node's WASI preview1, selects the Hellcat, floors it with the
// automatic gearbox on, renders ~2 seconds and checks we actually hear
// something (RMS) and the revs climb. Run by the wasm CI workflow:
//
//   node --experimental-wasi-unstable-preview1 web/smoke-test.mjs
//
// Exits non-zero with a message on failure.

import { WASI } from 'node:wasi';
import { readFile } from 'node:fs/promises';

const fail = (m) => { console.error('SMOKE FAIL:', m); process.exit(1); };

let bytes;
try {
  bytes = await readFile(new URL('firing-order-core.wasm', import.meta.url));
} catch {
  fail('web/firing-order-core.wasm missing (run ./web/build-wasm.sh)');
}

const wasi = new WASI({ version: 'preview1', args: [], env: {} });
let instance;
try {
  ({ instance } = await WebAssembly.instantiate(bytes, { wasi_snapshot_preview1: wasi.wasiImport }));
  instance.exports._initialize();
} catch (e) {
  fail('instantiate/_initialize: ' + e.message);
}
const ex = instance.exports;
for (const f of ['fo_count', 'fo_name', 'fo_select', 'fo_pedals', 'fo_render', 'fo_rpm', 'malloc']) {
  if (typeof ex[f] !== 'function') fail('missing export ' + f);
}

const count = ex.fo_count();
if (count !== 245) fail(`fo_count()=${count}, expected 245`);

const nameOf = (i) => {
  const m = new Uint8Array(ex.memory.buffer);
  const s = ex.fo_name(i);
  let e = s;
  while (m[e]) e++;
  return new TextDecoder().decode(m.subarray(s, e));
};
if (!nameOf(32).includes('Hellcat')) fail('engine 33 is not the Hellcat: ' + nameOf(32));

ex.fo_select(32);
ex.fo_set_auto(1);
ex.fo_set_traction(1);
ex.fo_set_volume(0.85);

const ptr = ex.malloc(2048 * 2 * 4);
let power = 0, samples = 0, peak = 0;
for (let b = 0; b < 48; b++) {
  ex.fo_pedals(1, 0, 0);
  ex.fo_render(ptr, 2048);
  const f = new Float32Array(ex.memory.buffer, ptr, 4096);
  for (const x of f) { power += x * x; samples++; peak = Math.max(peak, Math.abs(x)); }
}
const rms = Math.sqrt(power / samples);
const rpm = ex.fo_rpm();
console.log(`wasm ok: ${count} engines, Hellcat after 2.05 s WOT: rpm=${Math.round(rpm)} rms=${rms.toFixed(3)} peak=${peak.toFixed(2)}`);
if (!(rms > 0.02)) fail('rendered silence (rms=' + rms + ')');
if (!(rpm > 2500)) fail('revs did not climb (rpm=' + rpm + ')');
if (!(peak < 1.01)) fail('samples out of range (peak=' + peak + ')');
// Traffic around you: the same model as the terminal. Drive 15 s at 60% gas and
// check the road fills, every car is sane, we move, and the traffic sound mixes in.
for (const f of ['fo_traffic_on', 'fo_traffic_step', 'fo_traffic_count', 'fo_traffic_car', 'fo_traffic_stats', 'fo_traffic_status']) {
  if (typeof ex[f] !== 'function') fail('missing export ' + f);
}
ex.fo_select(32);
ex.fo_set_auto(1);
ex.fo_set_volume(0.85);
ex.fo_traffic_on(1, 42);
const block = 2048, blockPtr = ex.malloc(block * 2 * 4);
const carPtr = ex.malloc(9 * 4), statPtr = ex.malloc(4 * 4), statusPtr = ex.malloc(8 * 4);
let trafficPower = 0, trafficSamples = 0;
for (let b = 0; b < Math.round(15 * 48000 / block); b++) {
  ex.fo_pedals(0.6, 0, 0);
  ex.fo_render(blockPtr, block);                       // advances the engine, and the traffic sound
  ex.fo_traffic_step(block / 48000);                   // moves the cars at the speed it just reached
  const f = new Float32Array(ex.memory.buffer, blockPtr, block * 2);
  for (const x of f) { if (!Number.isFinite(x)) fail('traffic sound not finite'); trafficPower += x * x; trafficSamples++; }
}
const cars = ex.fo_traffic_count();
if (cars < 8 || cars > 24) fail(`traffic count ${cars}, expected 8..24`);
for (let i = 0; i < cars; i++) {
  ex.fo_traffic_car(i, carPtr);
  const c = new Float32Array(ex.memory.buffer, carPtr, 9);
  if (!Array.from(c).every(Number.isFinite)) fail(`car ${i} has a value that is not finite`);
  if (c[0] < 0 || c[0] > 2) fail(`car ${i} in lane ${c[0]}`);
}
ex.fo_traffic_stats(statPtr);
const stats = new Float32Array(ex.memory.buffer, statPtr, 4);
if (!(stats[1] > 150)) fail(`traffic: only ${stats[1].toFixed(0)} m driven in 15 s`);
const trafficRms = Math.sqrt(trafficPower / trafficSamples);
if (!(trafficRms > 0.001 && trafficRms < 0.6)) fail('output level out of range: rms=' + trafficRms);
// Races and police: the status is sane and the kinds are known.
ex.fo_traffic_status(statusPtr);
const ts = new Float32Array(ex.memory.buffer, statusPtr, 8);
if (!Array.from(ts).every(Number.isFinite)) fail('traffic status not finite');
if (![0, 1, 2, 3].includes(ts[0]) || ![0, 1, 2, 3].includes(ts[5])) fail('traffic status out of range');
ex.fo_traffic_on(0, 0);
console.log(`traffic ok: ${cars} cars, ${stats[1].toFixed(0)} m driven, ${stats[0]} crashes, output rms=${trafficRms.toFixed(3)}`);
console.log('SMOKE OK');
