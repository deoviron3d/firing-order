import assert from 'node:assert/strict';
import { readFile, readdir, stat } from 'node:fs/promises';
import { WASI } from 'node:wasi';
import { FoEngineRenderer, FoMixer, FoMaster, LiftTracker, rivalDoppler, makeImpulse, wavBlob } from './audio-dsp.js';
import { Harmonics2x, StreetAudio } from './street-audio.js';
import { FoGraph, RIVAL_DEFAULT, RIVAL_LEVELS, RIVAL_BASE_GAIN, rivalGain, mixRivalStereo } from './audio-graph.js';

const root = new URL('./', import.meta.url);
const wasi = new WASI({ version: 'preview1', args: [], env: {} });
const bytes = await readFile(new URL('firing-order-core.wasm', root));
const { instance } = await WebAssembly.instantiate(bytes, { wasi_snapshot_preview1: wasi.wasiImport }); instance.exports._initialize();
const x = instance.exports, count = x.fo_count(); assert.equal(count, 245);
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
assert.ok(Math.sqrt(aiPower / (120 * 256)) > 0.001); assert.equal(x.fo_race_active(), 1); assert.equal(x.fo_ai_get(2), 680); assert.equal(x.fo_ai_get(4), 8); assert.ok(x.fo_ai_get(0) > 0); assert.ok(x.fo_ai_get(7) || x.fo_ai_get(8)); for (let b = 0; b < 240; b++) render(); assert.equal(x.fo_ai_get(7), 1); x.fo_race_stop(); assert.equal(x.fo_race_active(), 0); assert.equal(x.fo_ai_get(7), 0);
x.fo_select(32); x.fo_set_auto(1); x.fo_set_volume(0.85); x.fo_pedals(1, 0, 0);
const renderer = new FoEngineRenderer(x, 44100), rl = new Float32Array(128), rr = new Float32Array(128), ra = new Float32Array(128); let rp = 0;
for (let b = 0; b < 600; b++) { renderer.render(rl, rr, ra, 128); for (const v of rl) rp += v * v; }
assert.ok(Math.sqrt(rp / (600 * 128)) > 0.01); assert.ok(x.fo_rpm() > 1500);

const out = [new Float32Array(1), new Float32Array(1)];
const tone = (throttle) => { const m = new FoMixer(); m.config('exhaust', { intake: 0, tick: 0, turbo: 0, supercharger: 0 }, false); m.telemetry({ rpm: 4000, redline: 6500, idle: 800, throttle, running: 1 }); let power = 0; for (let i = 0; i < 4800; i++) { const v = Math.sin(i * 2 * Math.PI * 5000 / 48000) * 0.2; m.process(v, v, 0, 0, 0, out, 0); power += out[0][0] ** 2; } return Math.sqrt(power / 4800); };
assert.ok(tone(1) > tone(0) * 1.15, 'same RPM: full throttle must brighten the exhaust');
const lift = new LiftTracker(); lift.update({ rpm: 4000, redline: 6500, idle: 800, throttle: 1, boost: 0.8, blown: 1, bov: 1 }, 0.03); const l2 = lift.update({ rpm: 4000, redline: 6500, idle: 800, throttle: 0, boost: 0.8, blown: 1, bov: 1 }, 0.03); assert.ok(l2.lift > 0.5); assert.ok(l2.bov > 0.5);
const bovRms = (type) => { const m = new FoMixer(), out = [new Float32Array(1), new Float32Array(1)]; m.config('exhaust', { intake: 0, tick: 0, turbo: 1, supercharger: 0 }, false); m.telemetry({ rpm: 4000, redline: 6500, idle: 800, throttle: 0, running: 1, blown: 1, bov: type, boost: 0 }); m.bovValue = 1; let e = 0; for (let i = 0; i < 4800; i++) { m.process(0, 0, 0, 0, 0, out, 0); e += out[0][0] ** 2; } return Math.sqrt(e / 4800); }; assert.ok(Math.abs(bovRms(3) / bovRms(1) - 0.18) < 0.001); assert.ok(bovRms(2) > bovRms(3));
assert.equal(rivalDoppler({ gap: 0, aiKmh: 200, kmh: 100 }), 1); assert.ok(rivalDoppler({ gap: 20, aiKmh: 200, kmh: 100 }) < 1); assert.ok(rivalDoppler({ gap: -20, aiKmh: 200, kmh: 100 }) > 1);
const component = (key, blown, intake, mech, blower) => { const m = new FoMixer(), out = [new Float32Array(1), new Float32Array(1)]; m.config('exhaust', { intake: 0, tick: 0, turbo: 0, supercharger: 0, [key]: 1 }, false); m.telemetry({ rpm: 3000, redline: 6500, idle: 800, throttle: 0, running: 1, blown, boost: 0 }); let e = 0; for (let i = 0; i < 4800; i++) { m.process(0, 0, intake, mech, blower, out, 0); e += out[0][0] ** 2; } return e; };
assert.ok(component('intake', 0, 0.2, 0, 0) > 0); assert.ok(component('tick', 0, 0, 0.2, 0) > 0); assert.ok(component('turbo', 1, 0, 0, 0.2) > 0); assert.ok(component('supercharger', 2, 0, 0, 0.2) > 0); assert.equal(component('intake', 0, 0, 0.2, 0.2), 0);

const master = new FoMaster(), a = new Float32Array(48000), b = new Float32Array(48000), ol = new Float32Array(48000), or = new Float32Array(48000);
for (let i = 0; i < a.length; i++) { a[i] = 0.1 * Math.sin(i * 2 * Math.PI * 100 / 48000); b[i] = -a[i]; }
master.process(a, b, ol, or); const quiet = rms(ol);
const loud = new FoMaster(), a2 = new Float32Array(48000), b2 = new Float32Array(48000), o2 = new Float32Array(48000), r2 = new Float32Array(48000);
for (let i = 0; i < a2.length; i++) { a2[i] = 0.2 * Math.sin(i * 2 * Math.PI * 100 / 48000); b2[i] = -a2[i]; }
loud.process(a2, b2, o2, r2); assert.ok(rms(o2) > quiet * 1.8, 'master must retain inter-engine loudness differences');
for (let i = 0; i < a.length; i++) { a[i] = i % 97 === 0 ? 3.5 : 0.8 * Math.sin(i * 2 * Math.PI * 100 / 48000); b[i] = -a[i]; }
master.process(a, b, ol, or); let max = 0; for (let i = 0; i < ol.length; i++) max = Math.max(max, Math.abs(ol[i]), Math.abs(or[i])); assert.ok(max < 0.99);

const level = (a, hz) => { let c = 0, d = 0; a.forEach((v, i) => { const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / a.length), q = 2 * Math.PI * hz * i / 48000; c += v * w * Math.cos(q); d += v * w * Math.sin(q); }); return 4 * Math.hypot(c, d) / a.length; };
const shaped = (hz, drive) => { const h = new Harmonics2x(), o = []; for (let i = 0; i < 9600; i++) { const v = h.process(0.5 * Math.sin(i * 2 * Math.PI * hz / 48000), drive); if (i >= 4800) o.push(v); } return o; };
assert.ok(level(shaped(200, 1), 400) > 0.03, 'load must add harmonics'); assert.ok(level(shaped(200, 0), 400) < 1e-4, 'no load, no harmonics'); assert.ok(level(shaped(17000, 1), 14000) < 0.004, 'harmonics above 24 kHz must not fold back');
const width = (mic, hz) => { const m = new FoMixer(); m.config(mic, { intake: 0, tick: 0, turbo: 0, supercharger: 0 }, false); m.telemetry({ rpm: 800, redline: 6500, idle: 800, throttle: 0, running: 1 }); let e = 0; for (let i = 0; i < 9600; i++) { const v = 0.2 * Math.sin(i * 2 * Math.PI * hz / 48000); m.process(v, -v, 0, 0, 0, out, 0); if (i > 4800) e += (out[0][0] - out[1][0]) ** 2; } return e; };
assert.ok(width('exhaust', 1000) > width('cabin', 1000) * 1.5 && width('cabin', 1000) > width('roadside', 1000)); assert.ok(width('exhaust', 40) < width('roadside', 40) * 1.4, 'bass must stay centred');
const eq = (hz, amp) => { const m = new FoMaster(), i0 = Float32Array.from({ length: 24000 }, (_, i) => amp * Math.sin(i * 2 * Math.PI * hz / 48000)), o = new Float32Array(24000), o1 = new Float32Array(24000); m.process(i0, i0, o, o1); return rms(o.subarray(12000)) / rms(i0.subarray(12000)); };
assert.ok(eq(8000, 0.4) < eq(8000, 0.05) * 0.85, 'glare must be held back only when loud'); assert.ok(eq(60, 0.6) < eq(60, 0.1) * 0.95, 'boom must be held back only when loud');
const burst = new FoMixer(); let steady = 0, bang = 0; for (let i = 0; i < 48000; i++) steady = Math.max(steady, Math.abs(burst.tameIntake(0.5 * Math.sin(i * 0.05)))); for (let i = 0; i < 4800; i++) bang = Math.max(bang, Math.abs(burst.tameIntake(15 * Math.sin(i * 0.05)))); assert.ok(steady > 0.45, 'running intake must pass'); assert.ok(bang < 2.2 && Math.abs(burst.tameIntake(15, 0)) < 0.5, 'throttle-shut intake bang must be held');
const bright = (throttle, header = 0.6, hz = 4500) => { const m = new FoMixer(48000), o = [new Float32Array(1), new Float32Array(1)]; m.pipes.tune(header, 0.06); m.telemetry({ rpm: 5000, redline: 6500, idle: 800, throttle, running: 1, cylinders: 8, budget: 3 }); m.gains.intake = m.gains.tick = 0; let e = 0; for (let i = 0; i < 24000; i++) { const x = 0.05 * Math.sin(2 * Math.PI * hz * i / 48000); m.process(x, x, 0, 0, 0, o, 0); if (i >= 12000) e += o[0][0] ** 2; } return Math.sqrt(e / 12000); };
assert.ok(bright(1) > bright(0) * 1.5, 'presence must open with load'); assert.ok(bright(1, 0.4, 1125) > bright(1, 1.2, 1125) * 1.15 && bright(1, 1.2, 375) > bright(1, 0.4, 375) * 1.15, 'a short header must ring high and a long one low');
const guide = (pedal) => { const s = new StreetAudio(), o = [new Float32Array(1), new Float32Array(1)]; s.setWave(Float32Array.from({ length: 2048 }, (_, i) => (i < 40 ? 1 : 0))); s.setCylinders([{ angle: 0, header: 0.7, bank: 0 }]); let q = 0; for (let i = 0; i < 48000; i++) { o[0][0] = o[1][0] = 0; s.process(o, 0, { webMode: 1, rpm: 3000, idle: 750, redline: 6500, pedal }, 'exhaust', false); q = Math.max(q, Math.abs(o[0][0])); } return q; };
assert.ok(guide(1) > 0 && guide(1) < 0.3, 'waveguide must stay stable');

const fake = { sampleRate: 48000, createBuffer: (channels, frames, rate) => { const data = Array.from({ length: channels }, () => new Float32Array(frames)); return { length: frames, sampleRate: rate, getChannelData: (c) => data[c] }; } };
const impulse = makeImpulse(fake, 'garage'); assert.equal(impulse.length, 55200); assert.ok(impulse.getChannelData(0).some((v) => v !== 0)); assert.notDeepEqual(impulse.getChannelData(0), impulse.getChannelData(1));
const blob = wavBlob([[new Float32Array([0.1, -0.1]), new Float32Array([0.2, -0.2])]], 48000), wav = new Uint8Array(await blob.arrayBuffer()); assert.equal(wav.length, 52); assert.equal(new TextDecoder().decode(wav.subarray(0, 4)), 'RIFF'); assert.equal(new DataView(wav.buffer).getUint32(40, true), 8);

const param = () => ({ value: 0, setTargetAtTime(v) { this.value = v; } });
assert.equal(RIVAL_DEFAULT, 1.5); assert.deepEqual(RIVAL_LEVELS, [1.5, 2, 1, 0.5, 0]); assert.ok(rivalGain() > RIVAL_BASE_GAIN); assert.equal(rivalGain(0), 0); assert.equal(rivalGain(4), RIVAL_BASE_GAIN * 2);
const rivalGraph = { ctx: { currentTime: 0 }, rivalGain: { gain: param() } }; FoGraph.prototype.setRivalLevel.call(rivalGraph, 2); assert.equal(rivalGraph.rivalGain.gain.value, RIVAL_BASE_GAIN * 2); FoGraph.prototype.setRivalLevel.call(rivalGraph, 0); assert.equal(rivalGraph.rivalGain.gain.value, 0);
const stereo = (level, gap = 0) => { const l = new Float32Array([0.2]), r = new Float32Array([0.1]); mixRivalStereo(l, r, new Float32Array([0.5]), level, gap); return [l[0], r[0]]; }; const oldRival = stereo(1), loudRival = stereo(RIVAL_DEFAULT); assert.ok(loudRival[1] - 0.1 > (oldRival[1] - 0.1) * 1.49); assert.ok(loudRival[1] - 0.1 > loudRival[0] - 0.2); assert.ok(Math.abs(stereo(0)[0] - 0.2) < 1e-6 && Math.abs(stereo(0)[1] - 0.1) < 1e-6); assert.ok(stereo(RIVAL_DEFAULT, 100)[1] < loudRival[1]);
const node = () => ({ links: [], connect(target, output = 0, input = 0) { this.links.push([target, output, input]); }, disconnect() {}, gain: param(), frequency: param(), Q: param(), positionX: param(), positionY: param(), positionZ: param() });
const ctx = { ...fake, currentTime: 0, destination: node(), createGain: node, createChannelSplitter: node, createChannelMerger: node, createBiquadFilter: node, createConvolver: node, createPanner: node, createBufferSource: () => { throw new Error('synth graph must not create buffer sources'); } };
const source = node(), graphMaster = node(), graph = new FoGraph(ctx, source, graphMaster);
assert.ok(source.links.some(([target]) => target === graph.split)); assert.ok(graph.split.links.some(([target, output, input]) => target === graph.player && output === 0 && input === 0)); assert.ok(graph.split.links.some(([target, output, input]) => target === graph.player && output === 1 && input === 1)); assert.ok(graph.split.links.some(([target, output, input]) => target === graph.rivalSynth && output === 2 && input === 0));
assert.ok(graph.player.links.some(([target]) => target === graph.playerSynth)); assert.ok(graph.playerSynth.links.some(([target]) => target === graph.eqLow)); assert.ok(graph.rivalSynth.links.some(([target]) => target === graph.rivalGain)); assert.ok(graph.rivalGain.links.some(([target]) => target === graph.panner)); assert.equal(graph.playerSynth.gain.value, 1); assert.equal(graph.rivalSynth.gain.value, 1); assert.equal(graph.sample, undefined); assert.equal(graph.rivalSample, undefined);
for (const gap of [0, 50, -50, 500]) { graph.setRival(gap); assert.equal(graph.panner.positionZ.value, -gap); assert.equal(graph.playerSynth.gain.value, 1); assert.equal(graph.rivalSynth.gain.value, 1); }

const legacyBases = [21,22,22,66,66,99,28,29,73,106,92,112,32,80,32,30,63,79,77,65,76,93,99,101,86,75,21,94,105,103,104,40,96,97,98,72,107,75,22,113,109,45,85,82,100,59,60,61,62,88,102,81,64,91,35,34,67,48,47,38,37,78,76,108,31,95,110,111,39,108];
assert.equal(x.fo_build_count(), 231); for (const [i, base] of legacyBases.entries()) assert.equal(x.fo_build_base(i), base, `legacy build ${i}`); for (let i = 70; i < 201; i++) assert.equal(x.fo_build_base(i), 114 + i - 70, `stock build ${i}`);
const files = await readdir(new URL('samples/', root)); for (const file of ['recorded', 'recordings.json', 'recordings-report.json', 'prepare-recordings.py', 'CREDITS.md']) assert.ok(!files.includes(file), `${file} must not ship`);
const manifest = JSON.parse(await readFile(new URL('samples/manifest.json', root), 'utf8'));
assert.equal(manifest.type, 'procedural'); assert.equal(Object.keys(manifest.families).length, 8); for (const field of ['packs', 'engines', 'builds', 'credits', 'recordedGain']) assert.equal(manifest[field], undefined);
assert.deepEqual((await readdir(new URL('samples/packs/', root))).sort(), Object.keys(manifest.families).sort());
for (const [family, cfg] of Object.entries(manifest.families)) {
  let total = 0; assert.equal(Object.keys(cfg.states).length, 6); assert.deepEqual((await readdir(new URL(`samples/packs/${family}/`, root))).sort(), Object.keys(cfg.states).map((k) => `${k}.ogg`).sort());
  for (const state of Object.values(cfg.states)) { assert.match(state.file, new RegExp(`^packs/${family}/`)); const path = new URL(`samples/${state.file}`, root), data = await readFile(path); total += (await stat(path)).size; assert.ok(data.length > 15000 && data.length < 35000); const head = data.indexOf('OpusHead'); assert.ok(head >= 0); assert.equal(data[head + 9], 1, 'mono Opus'); }
  assert.ok(total < 200000, `${family} exceeds 200 KB`); console.log(`${family}: ${total} bytes (legacy procedural)`);
}
console.log('AUDIO TEST OK: 245 engines, 231 builds, synth-only playback, split/rival, component layers, load tone, lift/BOV, master and procedural archive integrity');
