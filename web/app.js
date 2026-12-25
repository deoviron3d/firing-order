// Firing Order — browser host. Loads firing-order-core.wasm (the engine
// simulation compiled from engine-core.hpp via web/main.cpp), runs it on the
// main thread through a ScriptProcessorNode, and wires up touch pedals.
// ScriptProcessor is deprecated but works everywhere including mobile Safari;
// moving the render loop to an AudioWorklet is a follow-up (see README.md).
//
// Touch: every control uses Pointer Events with capture, so several fingers
// can hold GAS, BRAKE and the gear buttons at the same time. Holding a gear
// button repeats the shift. Pedals track each pointer separately, so lifting
// one finger does not cancel another finger still holding the same pedal.
//
// The simulation only advances when fo_render() is called, so whatever drives
// that call also drives the dashboard: an animation frame loop steps it while
// there is no audio, and the audio callback steps it (and marks the time) once
// the sound is running. That is why the gauges move before you tap Start sound.

import { WASI, File, OpenFile, ConsoleStdout } from './vendor/wasi-shim/index.js';
import { createCluster } from './gauges.js';

const $ = (id) => document.getElementById(id);
const els = {
  engineBtn: $('engineBtn'), picker: $('picker'), pickerGrid: $('pickerGrid'), pageInfo: $('pageInfo'),
  nowasm: $('nowasm'), dash: $('dash'),
  autoBtn: $('autoBtn'), tracBtn: $('tracBtn'), crackleBtn: $('crackleBtn'),
  ignBtn: $('ignBtn'), vol: $('vol'), startBtn: $('startBtn'),
  raceBtn: $('raceBtn'), racePanel: $('racePanel'), raceInfo: $('raceInfo'),
  raceGo: $('raceGo'), raceAgain: $('raceAgain'), raceNew: $('raceNew'), raceExit: $('raceExit'),
  prevEng: $('prevEng'), nextEng: $('nextEng'), gbLabel: $('gbLabel'), muteBtn: $('muteBtn'),
  pickerBack: $('pickerBack'), pickerHandle: $('pickerHandle'),
  raceTrack: $('raceTrack'), trackYou: $('trackYou'), trackRival: $('trackRival'),
  trafficBtn: $('trafficBtn'), trafficPanel: $('trafficPanel'), road: $('road'), trafficInfo: $('trafficInfo'),
};
const cluster = createCluster(els.dash);

let ex = null;                 // wasm exports
let actx = null;
let redline = 6500;
const pedals = { gas: 0, brake: 0, clutch: 0 };
const pedalPtrs = { gas: new Set(), brake: new Set(), clutch: new Set() };
const pedalEls = { gas: $('pGas'), brake: $('pBrake'), clutch: $('pClutch') };
const shown = { gas: 0, brake: 0, clutch: 0 };   // eased pedal travel for the UI
let autoOn = true, tracOn = true, muted = false, crackleOn = true;
let race = null, forceBrake = false;   // head-to-head race state (see raceTick below)
let trafficOn = false, trafBuf = 0, trafStats = 0, trafStatus = 0, trafInfoAt = 0;   // traffic around you (see paintTraffic)
const pendingL = [], pendingR = [];   // rendered 48 kHz samples waiting to play
const GB_NAMES = ['MANUAL', 'AUTOMATIC', 'DCT', 'SEQUENTIAL'];
let names = [], currentIdx = 32, pickerPage = 0;
const PAGE = 12;   // cars per picker page

function readCString(ptr) {
  const mem = new Uint8Array(ex.memory.buffer);
  let end = ptr;
  while (mem[end]) end++;
  return new TextDecoder().decode(mem.subarray(ptr, end));
}

async function initWasm() {
  const res = await fetch('firing-order-core.wasm');
  if (!res.ok) throw new Error('firing-order-core.wasm not found');
  const bytes = await res.arrayBuffer();
  const wasi = new WASI([], [], [new OpenFile(new File([])), new ConsoleStdout(), new ConsoleStdout()]);
  const { instance } = await WebAssembly.instantiate(bytes, { wasi_snapshot_preview1: wasi.wasiImport });
  wasi.initialize(instance);
  ex = instance.exports;
  trafBuf = ex.malloc(9 * 4 * 64);            // room for 64 cars, 9 floats each
  trafStats = ex.malloc(4 * 4);
  trafStatus = ex.malloc(8 * 4);

  const count = ex.fo_count();
  for (let i = 0; i < count; i++) names.push(readCString(ex.fo_name(i)));
  selectEngine(count > 32 ? 32 : 0);      // start on the Hellcat
  els.startBtn.disabled = false;
  requestAnimationFrame(frame);           // start stepping the sim + painting the dials
}

function selectEngine(i) {
  currentIdx = i;
  els.engineBtn.textContent = `${i + 1}. ${names[i] || ''}`;
  ex.fo_select(i);
  const gb = ex.fo_gearbox ? ex.fo_gearbox() : 0;      // -1 propeller, 0 manual, 1 auto, 2 DCT, 3 sequential
  const gears = ex.fo_gears ? ex.fo_gears() : 0;
  setAuto(gb > 0);                                     // row it yourself only in the manual cars
  ex.fo_set_traction(tracOn ? 1 : 0);
  ex.fo_set_crackle(crackleOn ? 1 : 0);
  redline = ex.fo_redline() || 6500;
  cluster.setEngine({ redline, gears });
  els.gbLabel.textContent = gb < 0 ? 'AIRCRAFT PROPELLER'
    : gears === 1 ? 'SINGLE SPEED'
    : `${gears}-SPEED ${GB_NAMES[gb] || 'MANUAL'}${gb === 0 ? ' — ROW IT YOURSELF' : ''}`;
  pendingL.length = 0; pendingR.length = 0;
}

function stepEngine(d) {
  if (!ex || raceBusy()) return;
  const n = ex.fo_count();
  selectEngine((currentIdx + d + n) % n);
}

// --- the frame loop --------------------------------------------------------
// fo_render() is what advances the simulation, and until the sound starts there
// is no audio callback to call it. So this loop feeds the engine itself (into a
// scratch buffer it throws away) whenever the audio graph has not rendered in
// the last quarter second, and always repaints the instruments. Without it the
// dashboard sat frozen at zero RPM until you tapped Start sound — and went dead
// again whenever iOS suspended the audio.
let lastFrame = 0, lastAudio = 0, pumpBuf = null, pumpCarry = 0;

function pumpSim(dt) {
  if (performance.now() - lastAudio < 250) return;    // the audio callback has this
  if (!pumpBuf) pumpBuf = ex.malloc(2048 * 2 * 4);
  pumpCarry = Math.min(2048, pumpCarry + dt * 48000);
  const n = Math.floor(pumpCarry);
  if (n < 1) return;
  pumpCarry -= n;
  ex.fo_pedals(pedals.gas, forceBrake ? 1 : pedals.brake, pedals.clutch);
  ex.fo_render(pumpBuf, n);                           // sound discarded, state advanced
}

function paintPedals(dt) {
  const k = 1 - Math.exp(-dt / 0.05);                 // ease the travel bars
  for (const key of ['clutch', 'brake', 'gas']) {
    const target = key === 'brake' && forceBrake ? 1 : pedals[key];
    shown[key] += (target - shown[key]) * k;
    if (Math.abs(target - shown[key]) < 0.002) shown[key] = target;
    const el = pedalEls[key], pct = Math.round(shown[key] * 100);
    el.style.setProperty('--p', shown[key].toFixed(3));
    const label = `${pct}%`;
    if (el.dataset.pct !== label) { el.dataset.pct = label; el.querySelector('.pct').textContent = label; }
  }
}

function frame(now) {
  const dt = lastFrame ? Math.min(0.25, Math.max(0, (now - lastFrame) / 1000)) : 0;
  lastFrame = now;
  if (ex) {
    pumpSim(dt);
    raceTick();
    if (trafficOn) paintTraffic(now, dt);
    cluster.update({
      now, rpm: ex.fo_rpm(), kmh: ex.fo_kmh(), gear: ex.fo_gear(),
      limiter: ex.fo_rpm() >= redline * 0.985,
    });
    paintPedals(dt);
  }
  requestAnimationFrame(frame);
}

function startAudio() {
  actx = new (window.AudioContext || window.webkitAudioContext)();
  const scratch = ex.malloc(2048 * 2 * 4);
  const ratio = 48000 / actx.sampleRate;       // the core renders at 48 kHz
  // 2048-sample blocks (not 4096) keep pedal-to-sound latency low on phones;
  // the render-ahead loop below is unchanged.
  const node = actx.createScriptProcessor(2048, 0, 2);
  node.onaudioprocess = (ev) => {
    const outL = ev.outputBuffer.getChannelData(0);
    const outR = ev.outputBuffer.getChannelData(1);
    const N = outL.length;
    lastAudio = performance.now();     // the sim advances here while sound plays
    ex.fo_pedals(pedals.gas, forceBrake ? 1 : pedals.brake, pedals.clutch);
    while (pendingL.length < Math.ceil(N * ratio) + 2) {
      ex.fo_render(scratch, 2048);
      const f = new Float32Array(ex.memory.buffer, scratch, 4096);
      for (let i = 0; i < f.length; i += 2) { pendingL.push(f[i]); pendingR.push(f[i + 1]); }
    }
    for (let i = 0; i < N; i++) {
      const p = i * ratio, j = Math.floor(p), fr = p - j;
      outL[i] = pendingL[j] * (1 - fr) + pendingL[j + 1] * fr;
      outR[i] = pendingR[j] * (1 - fr) + pendingR[j + 1] * fr;
    }
    const drop = Math.floor(N * ratio);
    pendingL.splice(0, drop); pendingR.splice(0, drop);
  };
  node.connect(actx.destination);
  els.startBtn.hidden = true;      // reclaim the space for the pedals
}

function resumeAudio() { if (actx && actx.state !== 'running') actx.resume().catch(() => {}); }
document.addEventListener('pointerdown', resumeAudio, { capture: true });   // iOS interruptions etc.
document.addEventListener('visibilitychange', () => { if (!document.hidden) resumeAudio(); });

// --- controls ---------------------------------------------------------------
function bindPedal(id, key) {
  const el = $(id);
  const press = (e) => {
    e.preventDefault();
    try { el.setPointerCapture(e.pointerId); } catch (_) {}
    pedalPtrs[key].add(e.pointerId);
    pedals[key] = 1;
    el.classList.add('down');
    resumeAudio();
  };
  const release = (e) => {
    pedalPtrs[key].delete(e.pointerId);
    if (pedalPtrs[key].size === 0) { pedals[key] = 0; el.classList.remove('down'); }
  };
  el.addEventListener('pointerdown', press);
  el.addEventListener('pointerup', release);
  el.addEventListener('pointercancel', release);
  el.addEventListener('lostpointercapture', release);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
}
bindPedal('pGas', 'gas');
bindPedal('pBrake', 'brake');
bindPedal('pClutch', 'clutch');

function bindShift(id, dir) {
  const el = $(id);
  let delay = null, repeat = null;
  const stop = () => { clearTimeout(delay); clearInterval(repeat); delay = repeat = null; el.classList.remove('down'); };
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    try { el.setPointerCapture(e.pointerId); } catch (_) {}
    stop();
    el.classList.add('down');
    if (navigator.vibrate) navigator.vibrate(8);
    if (ex) ex.fo_shift(dir);
    resumeAudio();
    delay = setTimeout(() => { repeat = setInterval(() => { if (ex) ex.fo_shift(dir); }, 200); }, 380);   // hold to run through the gears
  });
  for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(t, stop);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
}
bindShift('shiftUp', 1);
bindShift('shiftDown', -1);

function setAuto(on) { autoOn = on; els.autoBtn.classList.toggle('on', on); if (ex) ex.fo_set_auto(on ? 1 : 0); }
function setTrac(on) { tracOn = on; els.tracBtn.classList.toggle('on', on); if (ex) ex.fo_set_traction(on ? 1 : 0); }
els.autoBtn.addEventListener('click', () => setAuto(!autoOn));
els.tracBtn.addEventListener('click', () => setTrac(!tracOn));
els.crackleBtn.addEventListener('click', () => { crackleOn = !crackleOn; els.crackleBtn.classList.toggle('on', crackleOn); if (ex) ex.fo_set_crackle(crackleOn ? 1 : 0); });
els.ignBtn.addEventListener('click', () => { if (ex) ex.fo_ignite(); });
els.muteBtn.addEventListener('click', () => {
  muted = !muted;
  els.muteBtn.classList.toggle('on', muted);
  els.muteBtn.setAttribute('aria-pressed', String(muted));
  if (ex) ex.fo_set_volume(muted ? 0 : (Number(els.vol.value) / 100) * 1.2);
});
els.vol.addEventListener('input', () => { if (ex && !muted) ex.fo_set_volume((Number(els.vol.value) / 100) * 1.2); });
els.engineBtn.addEventListener('click', openPicker);
$('pickerClose').addEventListener('click', closePicker);
$('pagePrev').addEventListener('click', () => { pickerPage = Math.max(0, pickerPage - 1); renderPicker(); });
$('pageNext').addEventListener('click', () => { pickerPage = Math.min(pageCount() - 1, pickerPage + 1); renderPicker(); });

function pageCount() { return Math.max(1, Math.ceil(names.length / PAGE)); }
function openPicker() {
  if (!ex || raceBusy()) return;
  pickerPage = Math.floor(currentIdx / PAGE);
  renderPicker();
  els.pickerBack.hidden = false;
  els.picker.hidden = false;
}
function closePicker() { els.picker.hidden = true; els.pickerBack.hidden = true; }
els.pickerBack.addEventListener('click', closePicker);
// swipe the sheet down by its handle to dismiss it
(() => {
  let y0 = null;
  els.pickerHandle.addEventListener('pointerdown', (e) => { y0 = e.clientY; });
  els.pickerHandle.addEventListener('pointerup', (e) => { if (y0 !== null && e.clientY - y0 > 40) closePicker(); y0 = null; });
  els.pickerHandle.addEventListener('pointercancel', () => { y0 = null; });
})();
function renderPicker() {
  const grid = els.pickerGrid;
  grid.innerHTML = '';
  const start = pickerPage * PAGE;
  names.slice(start, start + PAGE).forEach((nm, k) => {
    const idx = start + k;
    const b = document.createElement('button');
    b.className = 'carbtn' + (idx === currentIdx ? ' sel' : '');
    b.textContent = `${idx + 1}. ${nm}`;
    b.addEventListener('click', () => { selectEngine(idx); closePicker(); });
    grid.appendChild(b);
  });
  els.pageInfo.textContent = `${pickerPage + 1} / ${pageCount()}`;
}
els.prevEng.addEventListener('click', () => stepEngine(-1));
els.nextEng.addEventListener('click', () => stepEngine(1));
els.startBtn.addEventListener('click', () => { if (ex && !actx) { startAudio(); actx.resume(); } });

// No keyboard controls: this is a touch-first UI and every function has a button
// (pedals, shift, ignition and the gear/traction/crackle toggles above).

// --- head-to-head race ------------------------------------------------------
// Staging lights, your car in the left ear, the rival in the right. All buttons.
const raceLamps = [...document.querySelectorAll('#raceLights .lamp')];
function raceBusy() { return race && (race.phase === 'staging' || race.phase === 'run'); }
// the progress rail under the cluster: both cars slide toward the flag at the right
function paintTrack() {
  if (!race) return;
  const pct = (d) => Math.max(0, Math.min(100, (d / race.dist) * 100)) + '%';
  els.raceTrack.hidden = false;
  els.trackYou.style.left = pct(race.distP);
  els.trackRival.style.left = pct(race.distA);
}
function setLamps(n, cls) {
  raceLamps.forEach((el, i) => {
    el.classList.toggle('red', cls === 'red' && i === 3);
    el.classList.toggle('on', cls === 'red' ? i === 3 : (cls === 'green' ? i === 3 : (i <= n && i < 3)));
  });
}
function pickRival() {
  for (let t = 0; t < 200; ++t) {
    const i = Math.floor(Math.random() * names.length);
    if (i !== currentIdx && ex.fo_raceable(i)) return i;
  }
  return (currentIdx + 1) % names.length;
}
function raceShowBtns(go, again, nw, dists) {
  els.raceGo.hidden = !go; els.raceAgain.hidden = !again; els.raceNew.hidden = !nw;
  document.querySelectorAll('.rdist').forEach(b => b.hidden = !dists);
}
function raceSetup() {
  race = { phase: 'setup', dist: 402, aiIdx: pickRival(), last: performance.now() };
  els.racePanel.hidden = false;
  els.raceTrack.hidden = true;                 // the rail only earns its place once cars move
  els.raceBtn.classList.add('on');
  document.body.classList.add('racing');
  setLamps(-1);
  raceShowBtns(true, false, false, true);
  els.raceInfo.textContent = `You: ${names[currentIdx]}  vs  ${names[race.aiIdx]} — hold BRAKE + GAS at the lights`;
}
function raceExit() {
  if (ex) { ex.fo_race_stop(); ex.fo_set_drag(1); }
  forceBrake = false; race = null;
  els.racePanel.hidden = true;
  els.raceTrack.hidden = true;
  els.raceBtn.classList.remove('on');
  document.body.classList.remove('racing');
}
function raceBegin() {
  if (!ex) return;
  // START RACE is itself the gesture browsers want, so bring the sound up here
  // instead of making anyone find the Start sound button first.
  if (!actx) {
    try { startAudio(); actx.resume(); } catch (_) { els.raceInfo.textContent = 'Could not open an audio device — the race runs silent'; }
  }
  selectEngine(currentIdx);                    // a clean standing start in your own car
  ex.fo_race_start(race.aiIdx);
  if (ex.fo_gear() === 0) ex.fo_shift(1);
  if (ex.fo_rpm() < 60) ex.fo_ignite();
  race.phase = 'staging'; race.t0 = performance.now(); race.last = race.t0;
  race.lights = 0; race.greenAt = 0; race.distP = 0; race.distA = 0; race.etP = 0; race.etA = 0;
  race.react = 0.18 + Math.random() * 0.35; race.aiLaunched = false;
  race.wasBrake = false; race.pDraft = false; race.aDraft = false; race.movedP = false; race.reactP = 0;
  race.blipT = 0; race.blipThr = 0.7;
  forceBrake = true;
  setLamps(-1);
  raceShowBtns(false, false, false, false);
  els.raceInfo.textContent = 'Hold BRAKE + floor the GAS… release BRAKE at green!';
}
function raceFalseStart() {
  race.phase = 'false'; forceBrake = false;
  ex.fo_ai_pedals(0, 1, 0);
  setLamps(3, 'red');
  ex.fo_beep(220, 0.35);
  els.raceInfo.textContent = 'FALSE START — BRAKE comes off only at green. Again?';
  raceShowBtns(false, true, true, false);
}
function raceFinish() {
  race.phase = 'done'; forceBrake = false;
  const win = race.etP < race.etA;
  ex.fo_ai_pedals(0.2, 0, 0);
  ex.fo_beep(win ? 659 : 440, 0.18); ex.fo_thump(0.3);
  setTimeout(() => ex && ex.fo_beep(win ? 880 : 330, 0.24), 160);
  const photo = Math.abs(race.etP - race.etA) < 0.1 ? ' · PHOTO FINISH' : '';
  els.raceInfo.textContent = `${win ? 'YOU WIN' : 'RIVAL WINS'} — you ${race.etP.toFixed(2)} s · rival ${race.etA.toFixed(2)} s · reaction ${race.reactP.toFixed(2)} s${photo}`;
  raceShowBtns(false, true, true, false);
}
function raceTick() {
  if (!race || !ex || race.phase === 'setup' || race.phase === 'done' || race.phase === 'false') return;
  const now = performance.now();
  const dt = Math.min(0.1, Math.max(0, (now - race.last) / 1000)); race.last = now;
  if (race.phase === 'staging') {
    const te = (now - race.t0) / 1000;
    const want = te >= 3.0 ? 4 : te >= 2.2 ? 3 : te >= 1.4 ? 2 : te >= 0.6 ? 1 : 0;
    if (want > race.lights) {
      race.lights = want;
      if (want < 4) { ex.fo_beep(440, 0.15); ex.fo_thump(0.22); setLamps(want - 1); }
      else {
        ex.fo_beep(880, 0.4); ex.fo_thump(0.42); setLamps(3, 'green');
        race.phase = 'run'; race.greenAt = now; forceBrake = false;
        els.raceInfo.textContent = 'GO!';
      }
    }
    if (race.phase !== 'staging') return;
    if (now > race.blipT) { race.blipThr = 0.48 + Math.random() * 0.47; race.blipT = now + 450 + Math.random() * 850; }
    ex.fo_ai_pedals(race.blipThr, 1, 0);
    if (pedals.brake) race.wasBrake = true;
    if (te > 0.4 && pedals.gas > 0.4 && !pedals.brake && (race.wasBrake || te > 0.9)) raceFalseStart();
    return;
  }
  // racing: launch the rival after a human-ish reaction, row his gears for him
  if (!race.aiLaunched && now >= race.greenAt + race.react * 1000) { race.aiLaunched = true; ex.fo_ai_pedals(1, 0, 0); }
  if (race.aiLaunched) {
    ex.fo_ai_pedals(1, 0, 0);
    const g = ex.fo_ai_gear(), gr = ex.fo_ai_gears();
    if (g > 0 && g < gr && ex.fo_ai_rpm() > ex.fo_ai_redline() * 0.97) ex.fo_ai_shift(1);
  }
  const kmhP = ex.fo_kmh(), kmhA = ex.fo_ai_kmh();
  race.distP += kmhP / 3.6 * dt; race.distA += kmhA / 3.6 * dt;
  const gap = race.distA - race.distP;
  ex.fo_race_gap(gap);
  paintTrack();
  const pDraft = gap > 1.5 && gap < 20 && kmhP > 70, aDraft = gap < -1.5 && gap > -20 && kmhA > 70;
  ex.fo_set_drag(pDraft ? 0.8 : 1); ex.fo_ai_set_drag(aDraft ? 0.8 : 1);
  if (race.pDraft && !pDraft && kmhP > 70 && gap < 2) ex.fo_whoosh();
  if (race.aDraft && !aDraft && kmhA > 70 && gap > -2) ex.fo_whoosh();
  race.pDraft = pDraft; race.aDraft = aDraft;
  if (!race.movedP && kmhP > 1) { race.movedP = true; race.reactP = (now - race.greenAt) / 1000; }
  if (!race.etP && race.distP >= race.dist) race.etP = (now - race.greenAt) / 1000;
  if (!race.etA && race.distA >= race.dist) race.etA = (now - race.greenAt) / 1000;
  els.raceInfo.textContent = `${gap > 0 ? '▼ rival ahead' : '▲ you ahead'} ${Math.abs(gap).toFixed(0)} m · ${((now - race.greenAt) / 1000).toFixed(2)} s${pDraft ? ' · SLIPSTREAM' : ''}`;
  if (race.etP && race.etA) raceFinish();
}
els.raceBtn.addEventListener('click', () => {
  if (!ex) return;
  if (race) raceExit(); else raceSetup();
});
document.querySelectorAll('.rdist').forEach(b => b.addEventListener('click', () => {
  if (!race) return;
  race.dist = parseFloat(b.dataset.dist);
  document.querySelectorAll('.rdist').forEach(x => x.classList.toggle('on', x === b));
}));
els.raceGo.addEventListener('click', () => { if (race && race.phase === 'setup') raceBegin(); });
els.raceAgain.addEventListener('click', () => { if (race) raceBegin(); });
els.raceNew.addEventListener('click', () => { if (race) { race.aiIdx = pickRival(); raceBegin(); } });
els.raceExit.addEventListener('click', raceExit);

// --- traffic around you -----------------------------------------------------
// The cars come from the same C++ model as the terminal (engine-core.hpp, section 8):
// fo_traffic_step() moves them at your current speed and mixes their engines into
// the sound. This only paints the road from above and keeps the readout up to date.
const roadCtx = els.road.getContext('2d');
const CAR_COL = '#9aa8bd', TRUCK_COL = '#7d8f6a', SPORT_COL = '#d4dcea', BRAKE_COL = '#ff5a52';
const RACE_COL = '#ff8a1e', POLICE_COL = '#3d7bff', YOU_COL = '#ffb000';

function setTraffic(on) {
  if (!ex) return;
  trafficOn = on;
  els.trafficBtn.classList.toggle('on', on);
  els.trafficBtn.setAttribute('aria-pressed', String(on));
  els.trafficPanel.hidden = !on;
  ex.fo_traffic_on(on ? 1 : 0, Math.floor(Math.random() * 0x7fffffff));   // a new road each time
}
els.trafficBtn.addEventListener('click', () => setTraffic(!trafficOn));

function fitRoad() {                                  // match the canvas to its box, sharp on phones
  const d = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(1, Math.round(els.road.clientWidth * d));
  const h = Math.max(1, Math.round(els.road.clientHeight * d));
  if (els.road.width !== w || els.road.height !== h) { els.road.width = w; els.road.height = h; }
  return { w, h };
}

function paintTraffic(now, dt) {
  ex.fo_traffic_step(dt);
  const { w, h } = fitRoad(), c = roadCtx;
  const yMe = h * 0.74, px = h * 0.62 / 100;          // 100 m ahead reaches the top, 40 m behind the bottom
  const yOf = (m) => yMe - m * px;
  const laneW = w / 3, carW = laneW * 0.52, carH = Math.max(12, h * 0.085);
  const box = (cx, cy, col) => { c.fillStyle = col; c.fillRect(cx - carW / 2, cy - carH / 2, carW, carH); };

  c.fillStyle = '#0a0e13'; c.fillRect(0, 0, w, h);
  c.setLineDash([h * 0.04, h * 0.04]);
  c.strokeStyle = 'rgba(200, 215, 235, .28)'; c.lineWidth = Math.max(1, h * 0.006);
  for (const x of [laneW, 2 * laneW]) { c.beginPath(); c.moveTo(x, 0); c.lineTo(x, h); c.stroke(); }
  c.setLineDash([]);
  c.strokeStyle = 'rgba(255, 255, 255, .35)'; c.lineWidth = Math.max(2, h * 0.01);
  c.strokeRect(1, 1, w - 2, h - 2);

  const n = ex.fo_traffic_count();
  const flashOn = Math.floor(now / 250) % 2 === 0;    // police bar flips red and blue
  for (let i = 0; i < n; i++) {
    ex.fo_traffic_car(i, trafBuf);
    // lane, lat, metres, km/h, accel, cyl, braking, kind (0 car, 1 truck, 2 sport, 3 police), flags (1 racing you, 2 lights)
    const f = new Float32Array(ex.memory.buffer, trafBuf, 9);
    if (f[2] < -40 || f[2] > 110) continue;
    const cx = (f[1] + 0.5) * laneW, cy = yOf(f[2]), kind = f[7], racing = (f[8] & 1) !== 0, lights = (f[8] & 2) !== 0;
    let col = f[6] ? BRAKE_COL : kind === 1 ? TRUCK_COL : kind === 2 ? SPORT_COL : CAR_COL;
    if (kind === 3) col = POLICE_COL;
    if (racing) col = RACE_COL;
    box(cx, cy, col);
    if (lights) {                                     // light bar across the roof
      c.fillStyle = flashOn ? '#ff3b30' : '#3d7bff';
      c.fillRect(cx - carW / 2, cy - carH / 2, carW, Math.max(2, carH * 0.18));
    }
  }
  box(1.5 * laneW, yOf(0), YOU_COL);                  // you, in the middle lane

  ex.fo_traffic_stats(trafStats);
  const st = new Float32Array(ex.memory.buffer, trafStats, 4);   // crashes, metres driven, your km/h, CRASH seconds left
  ex.fo_traffic_status(trafStatus);
  const ss = new Float32Array(ex.memory.buffer, trafStatus, 8);  // race, result, metres me, metres rival, GO, police, stopped, fines
  c.textAlign = 'center';
  if (st[3] > 0) {
    c.fillStyle = '#ff5a52';
    c.font = `800 ${Math.round(h * 0.075)}px system-ui, sans-serif`;
    c.fillText('CRASH', w / 2, h * 0.14);
  }
  if (ss[5] === 2) {                                  // pulled over: stop the car
    c.fillStyle = POLICE_COL;
    c.font = `800 ${Math.round(h * 0.06)}px system-ui, sans-serif`;
    c.fillText('PULL OVER', w / 2, h * 0.14);
  }
  if (now - trafInfoAt > 200) {
    trafInfoAt = now;
    const crashes = Math.round(st[0]), fines = Math.round(ss[7]);
    const race = ss[0] === 1 ? `RACE: GO in ${Math.ceil(ss[4])}`
      : ss[0] === 2 ? `RACE: you ${Math.round(ss[2])} m, rival ${Math.round(ss[3])} m`
      : ss[0] === 3 ? `RACE: ${ss[1] === 1 ? 'you won' : ss[1] === 2 ? 'you lost' : 'called off'}` : '';
    const police = ['', 'POLICE: behind you', 'POLICE: pulled you over', 'POLICE: leaving'][ss[5]] || '';
    els.trafficInfo.textContent = [`${Math.round(st[2])} km/h · ${n} cars · ${crashes} crash${crashes === 1 ? '' : 'es'}`
      + ` · ${(st[1] / 1000).toFixed(2)} km · ${fines} fine${fines === 1 ? '' : 's'}`, race, police]
      .filter(Boolean).join('   ');
  }
}

initWasm().catch(() => { els.nowasm.hidden = false; });
