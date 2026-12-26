import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { WASI } from 'node:wasi';
import { FoEngineRenderer } from './audio-dsp.js';
import { StreetRace, KEYS, LADDER, ladderRival, formatSplits, raceRule, raceTarget, isStanding, isTimed } from './street.js';
import { cleanHabits, rivalLine, practiceWords } from './habits.js';
import { StreetAudio, VoiceBudget, Crackle2x, HEADER, DATA, RING } from './street-audio.js';

const root = new URL('./', import.meta.url), wasi = new WASI({ version: 'preview1', args: [], env: {} });
const bytes = await readFile(new URL('firing-order-core.wasm', root));
const { instance } = await WebAssembly.instantiate(bytes, { wasi_snapshot_preview1: wasi.wasiImport }); instance.exports._initialize(); const x = instance.exports;
const str = (p) => { const m = new Uint8Array(x.memory.buffer); let e = p; while (m[e]) e++; return new TextDecoder().decode(m.subarray(p, e)); };
assert.equal(x.fo_count(), 259); assert.equal(x.fo_build_count(), 269);
const buildNames = new Set(), categories = new Set();
for (let i = 0; i < x.fo_build_count(); i++) { const name = str(x.fo_build_name(i)); assert.ok(name.length); assert.ok(!buildNames.has(name), name); buildNames.add(name); assert.ok(x.fo_build_base(i) >= 0 && x.fo_build_base(i) < 259); assert.ok(x.fo_build_category(i) >= 0 && x.fo_build_category(i) <= 11); categories.add(x.fo_build_category(i)); assert.ok(x.fo_build_tier(i) >= 1 && x.fo_build_tier(i) <= 4); assert.ok(x.fo_build_drive(i) >= 0 && x.fo_build_drive(i) <= 2); assert.ok(x.fo_build_mass(i) > 300); assert.equal(x.fo_raceable(-i - 1), 1, name); }
assert.equal(categories.size, 12); assert.equal(x.fo_build_category(269), -1); assert.equal(x.fo_build_tier(-1), 0); assert.equal(x.fo_build_drive(269), -1); assert.equal(x.fo_build_mass(269), 0);
assert.match(str(x.fo_build_name(0)), /Supra/); assert.match(str(x.fo_build_name(33)), /Ace/); assert.match(str(x.fo_build_name(34)), /Accord/); assert.match(str(x.fo_build_name(35)), /Silvia/); assert.match(str(x.fo_build_name(68)), /Falcon/); assert.match(str(x.fo_build_name(69)), /Holden/); assert.match(str(x.fo_build_name(201)), /Turbo K20/); assert.match(str(x.fo_build_name(230)), /RB26 Swap/); assert.match(str(x.fo_build_name(231)), /Lexus LFA/);   // saved tunes go by number
const ptr = x.malloc(128 * 8), ai = x.malloc(128 * 4), layers = x.malloc(128 * 12), wave = x.malloc(2048 * 4);
const render = (n = 1) => { for (let i = 0; i < n; i++) x.fo_render_split(ptr, ai, layers, 128); };
const reset = (i = 32, build = false) => { for (let k = 0; k <= KEYS.misfire; k++) x.fo_street_set(k, 0); x.fo_street_set(KEYS.mode, 1); if (build) x.fo_build_select(i); else x.fo_select(i); x.fo_set_auto(0); x.fo_set_traction(0); x.fo_set_volume(0.7); };
for (let i = 0; i < x.fo_build_count(); i++) {
  reset(i, true); render(120); const out = new Float32Array(x.memory.buffer, ptr, 256);
  assert.ok(x.fo_redline() > 0 && x.fo_cylinders() > 0, `build ${i} spec`); assert.ok(out.every(Number.isFinite) && out.some((v) => v !== 0), `build ${i} sound`);
  assert.equal(x.fo_spec_info(0), 1, `build ${i} physical`); assert.ok(x.fo_spec_info(3) > 0 && x.fo_spec_info(5) > 0 && x.fo_spec_info(23) > 0, `build ${i} power/torque/displacement`); assert.equal(x.fo_spec_info(20), x.fo_gears()); assert.ok(x.fo_ratio(1) > 0 && x.fo_ratio(x.fo_gears()) > 0 && x.fo_final_ratio(1) > 0, `build ${i} ratios`);
  const scale = x.fo_spec_info(27); assert.ok(scale >= 1); assert.ok(Math.abs(x.fo_spec_info(28) - x.fo_spec_info(3) * scale) < 0.01); assert.ok(Math.abs(x.fo_spec_info(29) - x.fo_spec_info(5) * scale) < 0.01);
  assert.equal(x.fo_curve_count(), 5, `build ${i} torque curve`); for (let p = 0; p < 5; p++) { assert.ok(x.fo_curve(p, 1) > 0); assert.ok(Math.abs(x.fo_curve(p, 2) - x.fo_curve(p, 1) * scale) < 0.01); if (p) assert.ok(x.fo_curve(p, 0) > x.fo_curve(p - 1, 0), `build ${i} curve order`); }
}
const near = (a, b) => assert.ok(Math.abs(a - b) < 0.001, `${a} != ${b}`);
reset(0); assert.equal(x.fo_spec_info(0), 0); assert.equal(x.fo_curve_count(), 0); assert.equal(x.fo_spec_info(27), 1); reset(93); assert.equal(x.fo_spec_info(0), 1); near(x.fo_spec_info(3), 250); near(x.fo_spec_info(5), 350);
reset(3, true); near(x.fo_final_ratio(1), 3.700); near(x.fo_spec_info(9), 1.260); assert.equal(x.fo_spec_info(30), 1); near(x.fo_ratio(1), 4.056);
reset(28, true); near(x.fo_final_ratio(1), 4.929); near(x.fo_spec_info(9), 1.090); assert.equal(x.fo_spec_info(30), 1); assert.equal(x.fo_bov(), 3); reset(105); assert.equal(x.fo_spec_info(30), 1); assert.equal(x.fo_bov(), 3);
reset(29, true); near(x.fo_final_ratio(1), 4.89); near(x.fo_final_ratio(2), 3.94); near(x.fo_final_ratio(5), 4.89); near(x.fo_spec_info(9), 1.06); near(x.fo_spec_info(8), 2.17); assert.equal(x.fo_spec_info(30), 1); near(x.fo_spec_info(3), 610); reset(103); near(x.fo_final_ratio(7), 3.94); assert.equal(x.fo_spec_info(30), 1); near(x.fo_spec_info(8), 2.17);
reset(30, true); near(x.fo_ratio(1), 3.133); near(x.fo_final_ratio(1), 4.458); near(x.fo_final_ratio(2), 3.588); reset(104); near(x.fo_final_ratio(7), 3.588);
reset(45, true); near(x.fo_final_ratio(4), 3.941); near(x.fo_final_ratio(5), 3.350); near(x.fo_ratio(6), 0.902); assert.equal(x.fo_curve(4, 0), x.fo_spec_info(4)); assert.equal(x.fo_curve(4, 0), x.fo_spec_info(26)); reset(47, true); near(x.fo_spec_info(4), 6250); reset(59, true); near(x.fo_final_ratio(4), 4.77); near(x.fo_final_ratio(5), 3.44);
for (const i of [20, 62]) { reset(i, true); assert.equal(str(x.fo_spec_text(4)), 'DQ500 7DCT'); near(x.fo_final_ratio(1), 4.059); near(x.fo_final_ratio(2), 3.450); }
reset(24, true); near(x.fo_ratio(6), 0.763); near(x.fo_final_ratio(6), 4.100); near(x.fo_spec_info(9), 1.208); assert.equal(x.fo_spec_info(30), 0); reset(41, true); assert.equal(str(x.fo_spec_text(0)), 'C32B'); near(x.fo_spec_info(3), 290); near(x.fo_spec_info(5), 304);
reset(53, true); assert.equal(x.fo_spec_info(22), 0); near(x.fo_spec_info(11), 8); near(x.fo_spec_info(12), 0.55); assert.equal(x.fo_street_get(31), 0); reset(66, true); assert.equal(x.fo_spec_info(22), 0);
reset(32, true); assert.equal(x.fo_gearbox(), 1); near(x.fo_spec_info(14), 1700); near(x.fo_spec_info(3), 360); near(x.fo_spec_info(5), 881); reset(67, true); assert.equal(x.fo_gearbox(), 1); near(x.fo_spec_info(14), 1800); near(x.fo_spec_info(3), 400); near(x.fo_spec_info(5), 1085);
reset(61, true); assert.equal(str(x.fo_spec_text(1)), '1-5-4-2-6-3-7-8'); const info = x.malloc(8 * 12); assert.equal(x.fo_cylinder_info(info, 8), 8); assert.deepEqual([...new Float32Array(x.memory.buffer, info, 24)].filter((_, i) => i % 3 === 2), [0, 1, 0, 0, 1, 0, 1, 1]);
reset(0, true); assert.ok(x.fo_spec_info(27) > 1); assert.equal(x.fo_curve(0, 1) < x.fo_curve(0, 2), true);
reset(0, true); x.fo_pulse_wave(wave, 2048); const w0 = new Float32Array(x.memory.buffer, wave, 2048).slice(); assert.ok(w0.some((v) => Math.abs(v) > 0.01));
reset(13, true); x.fo_pulse_wave(wave, 2048); const w1 = new Float32Array(x.memory.buffer, wave, 2048).slice(); assert.ok(w0.some((v, i) => Math.abs(v - w1[i]) > 0.01));
reset(35, true); x.fo_pulse_wave(wave, 2048); const s15 = new Float32Array(x.memory.buffer, wave, 2048).slice(); reset(36, true); x.fo_pulse_wave(wave, 2048); const sx180 = new Float32Array(x.memory.buffer, wave, 2048); assert.ok(s15.some((v, i) => Math.abs(v - sx180[i]) > 0.001), 'same-base new builds have distinct exhausts');
reset(60); const nativeBoost = x.fo_boost_max(); reset(46, true); assert.ok(x.fo_boost_max() > nativeBoost, 'new blower tune must not alter native boost'); assert.equal(x.fo_build_drive(45), 2); assert.equal(x.fo_build_category(68), 5); reset(64, true); assert.equal(x.fo_gearbox(), 1);

reset(0, true); x.fo_street_set(KEYS.two, 1); x.fo_street_set(KEYS.launch, 3000); x.fo_shift(1); x.fo_pedals(1, 1, 0); render(1100);
assert.ok(x.fo_rpm() > 2300 && x.fo_rpm() < 3400, `two-step RPM ${x.fo_rpm()}`); assert.equal(x.fo_street_get(1), 1); assert.ok(x.fo_street_get(12) >= 0); x.fo_pedals(1, 0, 0); render(500); assert.equal(x.fo_street_get(1), 0); assert.ok(x.fo_kmh() > 1);

reset(32); x.fo_street_set(KEYS.two, 0); x.fo_street_set(KEYS.burnout, 1); x.fo_street_set(KEYS.surface, 1); x.fo_street_set(KEYS.tire, 2); x.fo_shift(1); x.fo_pedals(1, 1, 0); render(1300);
assert.equal(x.fo_street_get(1), 0); assert.ok(x.fo_street_get(3) > 0.005, `heat ${x.fo_street_get(3)}`); assert.ok(Math.abs(x.fo_street_get(21)) > 0.08, `slip ${x.fo_street_get(21)}`); assert.ok(x.fo_kmh() < 15); x.fo_pedals(0, 1, 0); render(300); assert.ok(x.fo_street_get(5) < 0.8);

reset(0, true); x.fo_street_set(KEYS.brakeBoost, 1); x.fo_shift(1); x.fo_pedals(1, 0, 0); render(850); x.fo_pedals(1, 1, 0); render(350); assert.equal(x.fo_street_get(20), 1); assert.ok(x.fo_boost() > 0.1);
reset(0, true); x.fo_street_set(KEYS.rollAls, 1); x.fo_street_set(KEYS.rollRpm, 3500); x.fo_shift(1); x.fo_pedals(1, 0, 0); render(850); const speed = x.fo_kmh(); x.fo_pedals(1, 1, 0); render(400); assert.equal(x.fo_street_get(13), 1); assert.ok(Math.abs(x.fo_kmh() - speed) < 25);

reset(0, true); x.fo_street_set(KEYS.nosArm, 1); x.fo_street_set(KEYS.nosSpray, 1); x.fo_shift(1); x.fo_pedals(1, 0, 0); render(700); assert.equal(x.fo_street_get(10), 1); assert.ok(x.fo_street_get(9) < 0.99); x.fo_street_set(KEYS.nosSpray, 0); x.fo_street_set(KEYS.nosPurge, 1); render(100); assert.equal(x.fo_street_get(11), 1); x.fo_street_set(KEYS.refill, 1); assert.equal(x.fo_street_get(9), 1);

const dig = new StreetRace({ random: () => 0.01 }); dig.start(0); dig.tick(0.2, {}, {}, { brake: 1 }); assert.equal(dig.pre, true); dig.tick(0.4, {}, {}, { brake: 1 }); assert.equal(dig.staged, true); dig.tick(0.7, {}, {}, { brake: 1 }); assert.equal(dig.lights, 1); dig.tick(3.1, {}, {}, { brake: 1 }); assert.equal(dig.phase, 'run'); dig.release(3.2, 1); assert.ok(dig.reactP > 0);
const foul = new StreetRace({ random: () => 0.01 }); foul.start(0); foul.tick(0.2, {}, {}, { brake: 1 }); foul.tick(0.4, {}, {}, { brake: 1 }); foul.release(0.5, 1); assert.equal(foul.phase, 'false');
const shifts = new StreetRace({ random: () => 0.01 }); shifts.start(0); shifts.tick(3.1, {}, {}); const car = (rpm, shifting, limiter = 0) => ({ kmh: 90, rpm, redline: 7000, shifting, limiter });
for (const [t, rpm, on, lim] of [[4, 6700, 0], [4.1, 6700, 1], [4.4, 5000, 0], [4.5, 5000, 1], [4.8, 7000, 0, 1], [4.9, 6900, 1]]) shifts.tick(t, car(rpm, on, lim), {}, { up: true });
assert.equal(shifts.shifts, 3); assert.equal(shifts.perfect, 1); assert.deepEqual(shifts.events.filter((e) => e.type === 'shift').map((e) => e.value), ['PERFECT SHIFT', 'SHORT SHIFT', 'LATE SHIFT']);
shifts.tick(5.2, car(6700, 0), {}, {}); shifts.tick(5.3, car(6700, 1), {}, {}); assert.equal(shifts.shifts, 3);
reset(32); x.fo_shift(1); x.fo_set_line(1, 0); x.fo_pedals(1, 1, 0); render(900); assert.equal(x.fo_kmh(), 0); x.fo_set_line(0, 0); x.fo_pedals(1, 0, 0); render(500); assert.ok(x.fo_kmh() > 5);
// the rival: a driver in the core, given only the clock and the distance left
const drag = (car, skill, seed) => {
  reset(car); x.fo_race_start(car); x.fo_rival_meet(skill, seed); const react = x.fo_rival_react(), top = x.fo_ai_gears(); let since = -2.5 - react, dist = 0, creep = 0, gears = 0, last = 1;
  while (dist < 402 && since < 40) { x.fo_rival_drive(1, since, 402 - dist); render(12); since += 12 * 128 / 48000; const v = x.fo_ai_kmh() / 3.6; dist += v * 12 * 128 / 48000; if (since < 0) creep = Math.max(creep, v); const g = x.fo_ai_gear(); if (g > last && g <= top) { gears++; last = g; } }
  const out = { react, et: since, creep, gears, fault: x.fo_ai_get(23) }; x.fo_race_stop(); return out;
};
const pro = drag(32, 1, 5); assert.equal(pro.creep, 0, 'the rival creeps on the line'); assert.ok(pro.et > 8 && pro.et < 14, `rival ET ${pro.et}`); assert.ok(pro.gears >= 2);
x.fo_race_start(32); let pros = 0, rookies = 0; for (let i = 1; i <= 200; i++) { x.fo_rival_meet(1, i * 7919); pros += x.fo_rival_react(); x.fo_rival_meet(0, i * 7919); rookies += x.fo_rival_react(); } assert.ok(pros / 200 < 0.12 && rookies / 200 > 0.25, `reactions ${pros / 200} ${rookies / 200}`); x.fo_race_stop();
// practice: every car he tries again is never slower than what he knew, and a damaged memory is tidied
x.fo_rival_know(NaN, 9, -9, 1e9, -5); assert.deepEqual([0, 2, 3, 4].map((k) => +x.fo_rival_habit(k).toFixed(2)), [1, -0.12, 99, 0]); x.fo_rival_know(1, 0, 0, 0, 0);
x.fo_practice_car(13); x.fo_practice_start(5); let known = 0; for (let run = 1; run <= 3; run++) { while (!x.fo_practice_step(0.5)); const best = x.fo_practice_get(3); assert.equal(x.fo_practice_get(4), run); assert.ok(best > 8 && best < 14 && (!known || best <= known), `practice ${best} after ${known}`); known = best; x.fo_practice_car(13); } x.fo_race_stop();
x.fo_rival_know(1.2, 0, 0, 11, 4); x.fo_rival_learn(1); assert.equal(x.fo_rival_habit(4), 5);
assert.deepEqual(cleanHabits({ launch: 'x', runs: 3 }), { launch: 1, shift: 0, feet: 0, best: 0, runs: 3 }); assert.equal(rivalLine(cleanHabits(null)), 'RIVAL · new to this car'); assert.equal(rivalLine({ runs: 14, best: 11.214 }, practiceWords(0, 3400.2)), 'RIVAL · 14 runs · best 11.21 s · learning: launch 3400 rpm');
const cheat = new StreetRace({ random: () => 0.01 }); cheat.start(0); cheat.react = -0.1; assert.ok(cheat.since(3) > 0 && cheat.since(2) < 0); cheat.tick(3.1, {}, {}); for (let i = 1; i <= 100; i++) cheat.tick(3.1 + i * 0.1, { kmh: 170 }, { kmh: 200, fault: 4 }); assert.equal(cheat.phase, 'done'); assert.equal(cheat.winner, 'player'); assert.ok(cheat.events.some((e) => e.value === 'RED LIGHT'));
const splits = new StreetRace({ random: () => 0.01 }); splits.start(0); splits.tick(3.1, {}, {}, {}); for (let i = 1; i <= 100; i++) splits.tick(3.1 + i * 0.1, { kmh: 180 }, { kmh: 175 }); assert.deepEqual(Object.keys(splits.splits).sort(), ['1000', '330', '60', '660']); assert.ok(splits.trap > 0); assert.match(formatSplits(splits.splits), /60′/);
const roll = new StreetRace({ mode: 'roll40', random: () => 0.01 }); roll.start(0); roll.tick(0.5, { kmh: 150 }, { kmh: 64.4 }); assert.equal(roll.honks, 0); assert.ok(roll.rollPedals(150, 1, 0).brake > 0); for (const t of [1, 1.1, 1.8, 2.5, 3.2]) roll.tick(t, { kmh: 64.4 }, { kmh: 64.4 }); assert.equal(roll.honks, 3); assert.equal(roll.phase, 'run');
const timer = new StreetRace({ mode: 'roll130', random: () => 0.01 }); timer.start(0); for (const t of [1, 1.1, 1.8, 2.5, 3.2]) timer.tick(t, { kmh: 96.6 }, { kmh: 96.6 }); timer.tick(3.3, { kmh: 96.6 }, { kmh: 96.6 }); timer.tick(4, { kmh: 96.6 }, { kmh: 209.3 }); assert.equal(timer.phase, 'run'); assert.equal(timer.timerEnd, null); assert.ok(timer.timerA > 0); timer.tick(5, { kmh: 209.3 }, { kmh: 209.3 }); assert.equal(timer.phase, 'done'); assert.equal(timer.winner, 'rival'); assert.ok(timer.etP > timer.etA);
const sprint = new StreetRace({ mode: 'sprint', random: () => 0.01 }); assert.equal(isStanding('sprint'), true); assert.equal(isTimed('sprint'), true); sprint.start(0); sprint.tick(0.2, {}, {}, { brake: 1 }); sprint.tick(0.4, {}, {}, { brake: 1 }); sprint.release(0.5, 1); assert.equal(sprint.phase, 'false'); sprint.start(0); sprint.tick(3.1, {}, {}, { brake: 1 }); assert.equal(sprint.phase, 'run'); assert.equal(sprint.timerStart, 3.1); assert.equal(sprint.timerStartA, 3.1); sprint.tick(3.2, {}, {}); sprint.tick(4.1, { kmh: 96.6 }, {}); assert.equal(sprint.phase, 'run'); assert.ok(sprint.etP > 0); assert.equal(sprint.timerEndA, null); sprint.tick(4.2, { kmh: 96.6 }, { kmh: 96.6 }); assert.equal(sprint.phase, 'done'); assert.equal(sprint.winner, 'player'); assert.ok(sprint.etA > sprint.etP);
const metric = new StreetRace({ mode: 'sprint200', random: () => 0.01 }); assert.equal(raceTarget('sprint200'), 100); assert.equal(raceRule('sprint200').end, 200); metric.start(0); metric.tick(1, { kmh: 96.6 }, { kmh: 96.6 }); assert.equal(metric.honks, 0); for (const t of [1.1, 1.8, 2.5, 3.2, 3.3]) metric.tick(t, { kmh: 100 }, { kmh: 100 }); assert.equal(metric.phase, 'run'); assert.deepEqual(metric.rollPedals(100, 0, 0), null); assert.deepEqual(metric.progress(), { player: 0, rival: 0 }); metric.tick(4, { kmh: 150 }, { kmh: 100 }); assert.equal(metric.progress().player, 0.5); metric.tick(4.2, { kmh: 200 }, { kmh: 100 }); assert.equal(metric.phase, 'run'); metric.tick(4.3, { kmh: 150 }, { kmh: 100 }); assert.equal(metric.progress().player, 1); metric.tick(4.4, { kmh: 200 }, { kmh: 200 }); assert.equal(metric.phase, 'done'); assert.equal(metric.winner, 'player');
const timeout = new StreetRace({ mode: 'sprint', random: () => 0.01 }); timeout.start(0); timeout.tick(3.1, {}, {}); timeout.tick(48.2, {}, {}); assert.equal(timeout.phase, 'done'); assert.equal(timeout.winner, 'draw'); assert.equal(timeout.timedOutP, true); assert.equal(timeout.timedOutA, true);
assert.notEqual(ladderRival(1, 32), 32); assert.notEqual(ladderRival(2, 80), 80); assert.equal(ladderRival(LADDER.length, -1), LADDER[0]); assert.equal(LADDER.length, 12);

const budget = new VoiceBudget(); for (let i = 0; i < 40; i++) budget.sample(10, 128); assert.ok(budget.level < 3); assert.equal(budget.gain('rattle'), 0); const street = new StreetAudio(); street.budget.level = 0; street.process([new Float32Array(1), new Float32Array(1)], 0, { webMode: 1, rpm: 2400, kmh: 50, pedal: 0.2 }, 'cabin', false); assert.ok(street.gains.rattle > 0.99); assert.ok(Number.isFinite(new Crackle2x().process(0.5)));

const threadBytes = await readFile(new URL('street-dsp.wasm', root)), module = await WebAssembly.compile(threadBytes), memory = new WebAssembly.Memory({ initial: 16, maximum: 16, shared: true });
const a = (await WebAssembly.instantiate(module, { env: { memory } })).exports, b = (await WebAssembly.instantiate(module, { env: { memory } })).exports;
assert.equal(a.fo_thread_ready(), 0); assert.equal(b.fo_thread_ready(), 1); a.fo_layer(DATA, 128, 0, 25, 0.8, 1, 1); b.fo_layer(DATA + RING * 4, 128, 1, 25, 1, 0, 2); assert.ok(new Float32Array(memory.buffer, DATA, 128).some((v) => v !== 0)); assert.ok(new Float32Array(memory.buffer, DATA + RING * 4, 128).some((v) => v !== 0));
{
  const { RaceLog } = await import('./log.js'), store = new Map(); globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  store.set('fo-races', '{"broken":1}'); const log = new RaceLog(); assert.equal(log.text(), '');
  assert.equal(log.time('a', 'dig/402', 12), null); assert.ok(Math.abs(log.time('a', 'dig/402', 12.5) - 0.5) < 1e-9); assert.ok(log.time('a', 'dig/402', 11.5) < 0); assert.equal(new RaceLog().best['a/dig/402'], 11.5);
  for (let i = 0; i < 7; i++) log.add('me', `r${i}`, 'WIN', '12.00 s'); assert.equal(new RaceLog().races.length, 5); assert.equal(new RaceLog().races[0].rival, 'r6'); log.star('a'); assert.ok(new RaceLog().stars.has('a')); log.star('a'); assert.ok(!new RaceLog().stars.has('a'));
}
console.log('STREET TEST OK: 269 builds, metadata, SIMD waves, two-step, burnout, brake/rolling ALS, nitrous, staging/foul, splits, roll honks, independent speed timers, ladder and threaded layers');
