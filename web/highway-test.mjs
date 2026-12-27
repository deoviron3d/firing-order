import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { WASI } from 'node:wasi';
import { FoEngineRenderer } from './audio-dsp.js';
import { ROWS, drawRoad, statusLine, scoreLine } from './highway.js';

const root = new URL('./', import.meta.url), wasi = new WASI({ version: 'preview1', args: [], env: {} });
const { instance } = await WebAssembly.instantiate(await readFile(new URL('firing-order-core.wasm', root)), { wasi_snapshot_preview1: wasi.wasiImport }); instance.exports._initialize(); const x = instance.exports;

const car = (lane, metres, kind = 0, flags = 0) => [lane, lane, metres, 90, 0, 4, 0, kind, flags];
const snap = { cars: [car(0, 21, 1), car(2, -14, 3), car(1, 35, 0, 4), car(1, 500)], meLat: 1, flash: 0, status: [0, 0, 0, 0, 0, 0, 0, 0], score: 1234.6, combo: 1, near: 2, crashes: 0 };
const road = drawRoad(snap).split('\n');
assert.equal(road.length, ROWS); assert.ok(road.every((r) => r.length === road[0].length && r.length <= 32));
for (const t of ['[TT]', '[PO]', '<[##]', '/ME\\']) assert.ok(road.some((r) => r.includes(t)), t);
assert.equal(scoreLine(snap), 'SCORE 1235 · x2 · NEAR 2 · CRASH 0'); assert.match(statusLine({ ...snap, status: [1, 0, 0, 0, 2.2, 0, 0, 0] }), /GO in 3/);

const r = new FoEngineRenderer(x, 48000, 128), L = new Float32Array(128), R = new Float32Array(128);
const run = (s) => { let e = 0; for (let i = 0; i < s * 375; i++) { r.render(L, R, null, 128); for (const v of L) { assert.ok(Number.isFinite(v)); e += v * v; } } return e; };
x.fo_select(0); x.fo_set_auto(1); x.fo_set_volume(0); assert.equal(r.road(), null);
x.fo_traffic_on(1, 7); x.fo_shift(1); x.fo_pedals(0.7, 0, 0);
assert.ok(run(8) > 0, 'traffic is heard with your engine muted');
let s = r.road(); assert.ok(s.cars.length >= 8, `cars ${s.cars.length}`); assert.ok(x.fo_kmh() > 20); assert.equal(Math.round(s.meLat), 1);
x.fo_traffic_steer(-1); x.fo_traffic_steer(1); run(1); x.fo_traffic_steer(1); run(1); s = r.road();
assert.ok(s.meLat >= 0 && s.meLat <= 2); assert.ok(s.crashes > 0 || Math.round(s.meLat) === 2, 'lane change or side-swipe');
x.fo_traffic_on(0, 0); assert.equal(r.road(), null);
console.log('HIGHWAY TEST OK: road text, live traffic sound, lane changes');
