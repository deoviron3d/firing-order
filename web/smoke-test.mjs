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
console.log('SMOKE OK');
