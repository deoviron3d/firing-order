import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { WASI } from 'node:wasi';
import { FoEngineRenderer } from './audio-dsp.js';
import { StreetRace, KEYS, ladderRival, formatSplits } from './street.js';
import { StreetAudio, VoiceBudget, Crackle2x, HEADER, DATA, RING } from './street-audio.js';

const root = new URL('./', import.meta.url), wasi = new WASI({ version: 'preview1', args: [], env: {} });
const bytes = await readFile(new URL('firing-order-core.wasm', root));
const { instance } = await WebAssembly.instantiate(bytes, { wasi_snapshot_preview1: wasi.wasiImport }); instance.exports._initialize(); const x = instance.exports;
const str = (p) => { const m = new Uint8Array(x.memory.buffer); let e = p; while (m[e]) e++; return new TextDecoder().decode(m.subarray(p, e)); };
assert.equal(x.fo_count(), 92); assert.equal(x.fo_build_count(), 35);
for (let i = 0; i < x.fo_build_count(); i++) { const name = str(x.fo_build_name(i)); assert.ok(name.length); assert.ok(x.fo_build_base(i) >= 0); }
assert.match(str(x.fo_build_name(0)), /Supra/); assert.match(str(x.fo_build_name(33)), /Ace/); assert.match(str(x.fo_build_name(34)), /Accord/);
const ptr = x.malloc(128 * 8), ai = x.malloc(128 * 4), layers = x.malloc(128 * 12), wave = x.malloc(2048 * 4);
const render = (n = 1) => { for (let i = 0; i < n; i++) x.fo_render_split(ptr, ai, layers, 128); };
const reset = (i = 32, build = false) => { for (let k = 0; k <= KEYS.misfire; k++) x.fo_street_set(k, 0); x.fo_street_set(KEYS.mode, 1); if (build) x.fo_build_select(i); else x.fo_select(i); x.fo_set_auto(0); x.fo_set_traction(0); x.fo_set_volume(0.7); };
reset(0, true); x.fo_pulse_wave(wave, 2048); const w0 = new Float32Array(x.memory.buffer, wave, 2048).slice(); assert.ok(w0.some((v) => Math.abs(v) > 0.01));
reset(13, true); x.fo_pulse_wave(wave, 2048); const w1 = new Float32Array(x.memory.buffer, wave, 2048).slice(); assert.ok(w0.some((v, i) => Math.abs(v - w1[i]) > 0.01));

reset(0, true); x.fo_street_set(KEYS.two, 1); x.fo_street_set(KEYS.launch, 3000); x.fo_shift(1); x.fo_pedals(1, 1, 0); render(1100);
assert.ok(x.fo_rpm() > 2300 && x.fo_rpm() < 3400, `two-step RPM ${x.fo_rpm()}`); assert.equal(x.fo_street_get(1), 1); assert.ok(x.fo_street_get(12) >= 0); x.fo_pedals(1, 0, 0); render(500); assert.equal(x.fo_street_get(1), 0); assert.ok(x.fo_kmh() > 1);

reset(32); x.fo_street_set(KEYS.two, 0); x.fo_street_set(KEYS.burnout, 1); x.fo_street_set(KEYS.surface, 1); x.fo_street_set(KEYS.tire, 2); x.fo_shift(1); x.fo_pedals(1, 1, 0); render(1300);
assert.equal(x.fo_street_get(1), 0); assert.ok(x.fo_street_get(3) > 0.005, `heat ${x.fo_street_get(3)}`); assert.ok(Math.abs(x.fo_street_get(21)) > 0.08, `slip ${x.fo_street_get(21)}`); assert.ok(x.fo_kmh() < 15); x.fo_pedals(0, 1, 0); render(300); assert.ok(x.fo_street_get(5) < 0.8);

reset(0, true); x.fo_street_set(KEYS.brakeBoost, 1); x.fo_shift(1); x.fo_pedals(1, 0, 0); render(850); x.fo_pedals(1, 1, 0); render(350); assert.equal(x.fo_street_get(20), 1); assert.ok(x.fo_boost() > 0.1);
reset(0, true); x.fo_street_set(KEYS.rollAls, 1); x.fo_street_set(KEYS.rollRpm, 3500); x.fo_shift(1); x.fo_pedals(1, 0, 0); render(850); const speed = x.fo_kmh(); x.fo_pedals(1, 1, 0); render(400); assert.equal(x.fo_street_get(13), 1); assert.ok(Math.abs(x.fo_kmh() - speed) < 25);

reset(0, true); x.fo_street_set(KEYS.nosArm, 1); x.fo_street_set(KEYS.nosSpray, 1); x.fo_shift(1); x.fo_pedals(1, 0, 0); render(700); assert.equal(x.fo_street_get(10), 1); assert.ok(x.fo_street_get(9) < 0.99); x.fo_street_set(KEYS.nosSpray, 0); x.fo_street_set(KEYS.nosPurge, 1); render(100); assert.equal(x.fo_street_get(11), 1); x.fo_street_set(KEYS.refill, 1); assert.equal(x.fo_street_get(9), 1);

const dig = new StreetRace({ random: () => 0.01 }); dig.start(0); dig.tick(0.2, {}, {}, { brake: 1 }); assert.equal(dig.pre, true); dig.tick(0.4, {}, {}, { brake: 1 }); assert.equal(dig.staged, true); dig.tick(0.7, {}, {}, { brake: 1 }); assert.equal(dig.lights, 1); dig.tick(3.1, {}, {}, { brake: 1 }); assert.equal(dig.phase, 'run'); dig.release(3.2, 1); assert.ok(dig.reactP > 0);
const foul = new StreetRace({ random: () => 0.01 }); foul.start(0); foul.tick(0.2, {}, {}, { brake: 1 }); foul.tick(0.4, {}, {}, { brake: 1 }); foul.release(0.5, 1); assert.equal(foul.phase, 'false');
const splits = new StreetRace({ random: () => 0.01 }); splits.start(0); splits.tick(3.1, {}, {}, {}); for (let i = 1; i <= 100; i++) splits.tick(3.1 + i * 0.1, { kmh: 180 }, { kmh: 175 }); assert.deepEqual(Object.keys(splits.splits).sort(), ['1000', '330', '60', '660']); assert.ok(splits.trap > 0); assert.match(formatSplits(splits.splits), /60′/);
const roll = new StreetRace({ mode: 'roll40', random: () => 0.01 }); roll.start(0); for (const t of [1, 1.1, 1.8, 2.5, 3.2]) roll.tick(t, { kmh: 64.4 }, { kmh: 64.4 }); assert.equal(roll.honks, 3); assert.equal(roll.phase, 'run');
const timer = new StreetRace({ mode: 'roll130', random: () => 0.01 }); timer.start(0); for (const t of [1, 1.1, 1.8, 2.5, 3.2]) timer.tick(t, { kmh: 96.6 }, { kmh: 96.6 }); timer.tick(3.3, { kmh: 96.6 }, { kmh: 96.6 }); timer.tick(4, { kmh: 209.3 }, { kmh: 209.3 }); assert.ok(timer.timer > 0); assert.ok(timer.timerEnd > 0);
assert.notEqual(ladderRival(1, 32), 32); assert.notEqual(ladderRival(2, 80), 80);

const budget = new VoiceBudget(); for (let i = 0; i < 40; i++) budget.sample(10, 128); assert.ok(budget.level < 3); assert.equal(budget.gain('rattle'), 0); const street = new StreetAudio(); street.budget.level = 0; street.process([new Float32Array(1), new Float32Array(1)], 0, { webMode: 1, rpm: 2400, kmh: 50, pedal: 0.2 }, 'cabin', false); assert.ok(street.gains.rattle > 0.99); assert.ok(Number.isFinite(new Crackle2x().process(0.5)));

const threadBytes = await readFile(new URL('street-dsp.wasm', root)), module = await WebAssembly.compile(threadBytes), memory = new WebAssembly.Memory({ initial: 16, maximum: 16, shared: true });
const a = (await WebAssembly.instantiate(module, { env: { memory } })).exports, b = (await WebAssembly.instantiate(module, { env: { memory } })).exports;
assert.equal(a.fo_thread_ready(), 0); assert.equal(b.fo_thread_ready(), 1); a.fo_layer(DATA, 128, 0, 25, 0.8, 1, 1); b.fo_layer(DATA + RING * 4, 128, 1, 25, 1, 0, 2); assert.ok(new Float32Array(memory.buffer, DATA, 128).some((v) => v !== 0)); assert.ok(new Float32Array(memory.buffer, DATA + RING * 4, 128).some((v) => v !== 0));
console.log('STREET TEST OK: 35 builds, SIMD waves, two-step, burnout, brake/rolling ALS, nitrous, staging/foul, splits, roll honks, 60–130, ladder and threaded layers');
