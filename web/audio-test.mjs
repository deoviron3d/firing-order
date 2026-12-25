import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { WASI } from 'node:wasi';
import { FoEngineRenderer, FoMixer, FoMaster, LiftTracker, familyFor, sampleWeights, makeImpulse, loopBuffer, wavBlob } from './audio-dsp.js';
import { SamplePlayer } from './audio-graph.js';

const root = new URL('./', import.meta.url);
const wasi = new WASI({ version: 'preview1', args: [], env: {} });
const bytes = await readFile(new URL('firing-order-core.wasm', root));
const { instance } = await WebAssembly.instantiate(bytes, { wasi_snapshot_preview1: wasi.wasiImport }); instance.exports._initialize();
const x = instance.exports, count = x.fo_count(); assert.equal(count, 114);
const name = (i) => { const m = new Uint8Array(x.memory.buffer); let p = x.fo_name(i), e = p; while (m[e]) e++; return new TextDecoder().decode(m.subarray(p, e)); };
for (let i = 0; i < count; i++) { assert.ok(name(i).length); x.fo_select(i); assert.ok(x.fo_redline() > 0); }

const ptr = x.malloc(256 * 2 * 4), rival = x.malloc(256 * 4), layers = x.malloc(256 * 3 * 4);
const rms = (a) => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);
const render = (frames = 256) => { x.fo_render_split(ptr, rival, layers, frames); return [new Float32Array(x.memory.buffer, ptr, frames * 2), new Float32Array(x.memory.buffer, rival, frames), new Float32Array(x.memory.buffer, layers, frames * 3)]; };
x.fo_select(32); x.fo_set_auto(1); x.fo_set_volume(0.85); x.fo_set_mic(0); x.fo_pedals(1, 0, 0);
let p = 0, l = 0, peak = 0;
for (let b = 0; b < 400; b++) { const [a, _, raw] = render(); p += a.reduce((s, v) => s + v * v, 0); l += a.length; for (const v of a) peak = Math.max(peak, Math.abs(v)); assert.ok(raw.every(Number.isFinite)); }
assert.ok(x.fo_rpm() > 2000); assert.ok(Math.sqrt(p / l) > 0.01); assert.ok(peak < 1.01);
x.fo_race_start(0); x.fo_ai_pedals(1, 0, 0); x.fo_race_gap(0);
let aiPower = 0; for (let b = 0; b < 120; b++) { const [, a] = render(); aiPower += a.reduce((s, v) => s + v * v, 0); }
assert.ok(Math.sqrt(aiPower / (120 * 256)) > 0.001); assert.equal(x.fo_race_active(), 1); x.fo_race_stop(); assert.equal(x.fo_race_active(), 0);
x.fo_select(32); x.fo_set_auto(1); x.fo_set_volume(0.85); x.fo_pedals(1, 0, 0);
const renderer = new FoEngineRenderer(x, 44100), rl = new Float32Array(128), rr = new Float32Array(128), ra = new Float32Array(128); let rp = 0;
for (let b = 0; b < 600; b++) { renderer.render(rl, rr, ra, 128); for (const v of rl) rp += v * v; }
assert.ok(Math.sqrt(rp / (600 * 128)) > 0.01); assert.ok(x.fo_rpm() > 1500);

const out = [new Float32Array(1), new Float32Array(1)];
const tone = (throttle) => { const m = new FoMixer(); m.config('exhaust', { intake: 0, tick: 0, turbo: 0, supercharger: 0 }, false); m.telemetry({ rpm: 4000, redline: 6500, idle: 800, throttle, running: 1 }); let power = 0; for (let i = 0; i < 4800; i++) { const v = Math.sin(i * 2 * Math.PI * 5000 / 48000) * 0.2; m.process(v, v, 0, 0, 0, out, 0); power += out[0][0] ** 2; } return Math.sqrt(power / 4800); };
assert.ok(tone(1) > tone(0) * 1.15, 'same RPM: full throttle must brighten the exhaust');
const lift = new LiftTracker(); lift.update({ rpm: 4000, redline: 6500, idle: 800, throttle: 1, boost: 0.8, blown: 1, bov: 1 }, 0.03); const l2 = lift.update({ rpm: 4000, redline: 6500, idle: 800, throttle: 0, boost: 0.8, blown: 1, bov: 1 }, 0.03); assert.ok(l2.lift > 0.5); assert.ok(l2.bov > 0.5);
const bovRms = (type) => { const m = new FoMixer(), out = [new Float32Array(1), new Float32Array(1)]; m.config('exhaust', { intake: 0, tick: 0, turbo: 1, supercharger: 0 }, false); m.telemetry({ rpm: 4000, redline: 6500, idle: 800, throttle: 0, running: 1, blown: 1, bov: type, boost: 0 }); m.bovValue = 1; let e = 0; for (let i = 0; i < 4800; i++) { m.process(0, 0, 0, 0, 0, out, 0); e += out[0][0] ** 2; } return Math.sqrt(e / 4800); }; assert.ok(Math.abs(bovRms(3) / bovRms(1) - 0.18) < 0.001); assert.ok(bovRms(2) > bovRms(3));
assert.ok(sampleWeights(800, 0, 800, 6500).idle > 0.8); assert.ok(sampleWeights(5200, 1, 800, 6500).full > 0.3); assert.ok(sampleWeights(4000, 0, 800, 6500, 1).lift > 0.3);
for (const w of [sampleWeights(800, 0), sampleWeights(4000, 0.4), sampleWeights(6000, 1, 800, 6500, 0.5)]) assert.ok(Math.abs(Object.values(w).reduce((a, b) => a + b, 0) - 1) < 1e-8);
assert.equal(familyFor('Hellcat HEMI SC', { blown: 2, cylinders: 8 }), 'supercharged'); assert.equal(familyFor('Honda F20C', { blown: 0, cylinders: 4, kind: 0 }), 'honda4'); assert.equal(familyFor('Fart Engine', { flap: 1 }), null);

const master = new FoMaster(), a = new Float32Array(48000), b = new Float32Array(48000), ol = new Float32Array(48000), or = new Float32Array(48000);
for (let i = 0; i < a.length; i++) { a[i] = 0.1 * Math.sin(i * 2 * Math.PI * 100 / 48000); b[i] = -a[i]; }
master.process(a, b, ol, or); const quiet = rms(ol);
const loud = new FoMaster(), a2 = new Float32Array(48000), b2 = new Float32Array(48000), o2 = new Float32Array(48000), r2 = new Float32Array(48000);
for (let i = 0; i < a2.length; i++) { a2[i] = 0.2 * Math.sin(i * 2 * Math.PI * 100 / 48000); b2[i] = -a2[i]; }
loud.process(a2, b2, o2, r2); assert.ok(rms(o2) > quiet * 1.8, 'master must retain inter-engine loudness differences');
for (let i = 0; i < a.length; i++) { a[i] = i % 97 === 0 ? 3.5 : 0.8 * Math.sin(i * 2 * Math.PI * 100 / 48000); b[i] = -a[i]; }
master.process(a, b, ol, or); let max = 0; for (let i = 0; i < ol.length; i++) max = Math.max(max, Math.abs(ol[i]), Math.abs(or[i])); assert.ok(max < 0.99);

const fake = { sampleRate: 48000, createBuffer: (channels, frames, rate) => { const data = Array.from({ length: channels }, () => new Float32Array(frames)); return { length: frames, sampleRate: rate, getChannelData: (c) => data[c] }; } };
const impulse = makeImpulse(fake, 'garage'); assert.equal(impulse.length, 55200); assert.ok(impulse.getChannelData(0).some((v) => v !== 0)); assert.notDeepEqual(impulse.getChannelData(0), impulse.getChannelData(1));
const decoded = fake.createBuffer(1, 48000, 48000), src = decoded.getChannelData(0); for (let i = 0; i < src.length; i++) src[i] = Math.sin(i * 2 * Math.PI * 100 / 48000); const loop = loopBuffer(fake, decoded), ld = loop.getChannelData(0); assert.ok(Math.abs(ld[0] - ld[ld.length - 1]) < 0.1);
const blob = wavBlob([[new Float32Array([0.1, -0.1]), new Float32Array([0.2, -0.2])]], 48000), wav = new Uint8Array(await blob.arrayBuffer()); assert.equal(wav.length, 52); assert.equal(new TextDecoder().decode(wav.subarray(0, 4)), 'RIFF'); assert.equal(new DataView(wav.buffer).getUint32(40, true), 8);

const param = () => ({ value: 0, setTargetAtTime(v) { this.value = v; } });
const ctx = { currentTime: 0, createGain: () => ({ gain: param(), connect() {}, disconnect() {} }), createBufferSource: () => ({ playbackRate: param(), connect() {}, disconnect() {}, start() {}, stop() {} }) };
const player = new SamplePlayer(ctx, { numberOfInputs: 2 }); const loaded = [];
player.loadManifest = async () => ({ gain: 0.14, families: { turbo: { id: 'turbo', states: { idle: 'family' } }, v8: { id: 'v8', states: { idle: 'v8' } } }, engines: { 21: 'turbo' }, builds: { 0: { family: 'turbo', gain: 0.1, states: { idle: 'build0' } }, 1: { family: 'turbo', gain: 0.2, states: { idle: 'build1' } } } });
player.loadPack = async (cfg, gain) => { loaded.push(cfg.states.idle); return { states: { idle: { buffer: {}, ref: 800, level: 1 } }, gain: Number.isFinite(cfg.gain) ? cfg.gain : gain }; };
await player.select(21, 'Supra', { blown: 1 }, 0); assert.equal(player.current.packKey, 'build:0'); assert.equal(player.current.gain, 0.1); assert.equal(loaded.at(-1), 'build0');
await player.select(21, 'Supra', { blown: 1 }, 1); assert.equal(player.current.packKey, 'build:1'); assert.equal(player.current.gain, 0.2); assert.equal(loaded.at(-1), 'build1');
await player.select(21, 'Supra', { blown: 1 }); assert.equal(player.current.packKey, 'turbo'); assert.equal(loaded.at(-1), 'family');
await player.select(0, 'Muscle V8', { cylinders: 8 }); assert.equal(player.current.packKey, 'v8'); assert.equal(loaded.at(-1), 'v8');
player.tick({ rpm: 800, throttle: 0, running: false }); assert.equal(player.current.nodes.idle.gain.gain.value, 0); player.tick({ rpm: 800, throttle: 0, running: 0, starter: 1 }); assert.ok(player.current.nodes.idle.gain.gain.value > 0); player.tick({ rpm: 800, throttle: 0, running: 1 }); assert.ok(player.current.nodes.idle.gain.gain.value > 0); player.stop();

const manifest = JSON.parse(await readFile(new URL('samples/manifest.json', root), 'utf8'));
assert.deepEqual(manifest.builds, {});
for (const [family, cfg] of Object.entries(manifest.families)) {
  let total = 0; assert.equal(Object.keys(cfg.states).length, 6);
  for (const state of Object.values(cfg.states)) { const path = new URL(`samples/${state.file}`, root), data = await readFile(path); total += (await stat(path)).size; assert.ok(data.length > 15000 && data.length < 35000); const head = data.indexOf('OpusHead'); assert.ok(head >= 0); assert.equal(data[head + 9], 1, 'mono Opus'); }
  assert.ok(total < 200000, `${family} exceeds 200 KB`); console.log(`${family}: ${total} bytes`);
}
console.log('AUDIO TEST OK: 114 engines, split/rival, load tone, lift/BOV, master, loops and packs');
