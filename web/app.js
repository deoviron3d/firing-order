// Firing Order — browser host. Loads firing-order-core.wasm (the engine
// simulation compiled from engine-core.hpp via web/main.cpp) and wires up
// touch pedals. Sound renders on an AudioWorklet (worklet.js) when the
// browser has one, with a ScriptProcessorNode fallback for engines without.
//
// Touch: every control uses Pointer Events with capture, so several fingers
// can hold GAS, BRAKE and the gear buttons at the same time. Holding a gear
// button repeats the shift. Pedals track each pointer separately, so lifting
// one finger does not cancel another finger still holding the same pedal.

import { WASI, File, OpenFile, ConsoleStdout } from './vendor/wasi-shim/index.js';

const $ = (id) => document.getElementById(id);
const els = {
  engineBtn: $('engineBtn'), picker: $('picker'), pickerGrid: $('pickerGrid'), pageInfo: $('pageInfo'),
  nowasm: $('nowasm'), rpmbar: $('rpmbar'), rpm: $('rpm'),
  speed: $('speed'), gear: $('gear'), autoBtn: $('autoBtn'), tracBtn: $('tracBtn'), crackleBtn: $('crackleBtn'),
  ignBtn: $('ignBtn'), vol: $('vol'), startBtn: $('startBtn'),
  raceBtn: $('raceBtn'), racePanel: $('racePanel'), raceInfo: $('raceInfo'),
  raceGo: $('raceGo'), raceAgain: $('raceAgain'), raceNew: $('raceNew'), raceExit: $('raceExit'),
  prevEng: $('prevEng'), nextEng: $('nextEng'), gbLabel: $('gbLabel'), muteBtn: $('muteBtn'), valveBtn: $('valveBtn'),
};

let ex = null;                 // wasm exports
let actx = null;
let redline = 6500;
const pedals = { gas: 0, brake: 0, clutch: 0 };
const pedalPtrs = { gas: new Set(), brake: new Set(), clutch: new Set() };
let autoOn = true, tracOn = true, muted = false, crackleOn = true;
let race = null, forceBrake = false;   // head-to-head race state (see raceTick below)
let workletNode = null, workletOk = false, uiTimer = null;
let telem = { rpm: 0, kmh: 0, gear: 0, aiRpm: 0, aiKmh: 0, aiGear: 0, aiRedline: 0, aiGears: 0, valve: 1 };
let valveMode = 1;   // exhaust valve: 0 shut, 1 open, 2 automatic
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

function ctl(m) { if (workletOk && workletNode) workletNode.port.postMessage(m); }
function ctlShift(d) { if (workletOk) ctl({ t: 'shift', d }); else if (ex) ex.fo_shift(d); }
function ctlIgnite() { if (workletOk) ctl({ t: 'ignite' }); else if (ex) ex.fo_ignite(); }
function ctlSet(k, v) {   // k: auto, trac, crackle, valve, volume
  if (workletOk) { ctl({ t: k, v }); return; }
  if (!ex) return;
  if (k === 'auto') ex.fo_set_auto(v); else if (k === 'trac') ex.fo_set_traction(v);
  else if (k === 'crackle') ex.fo_set_crackle(v); else if (k === 'valve') ex.fo_set_valve(v);
  else if (k === 'volume') ex.fo_set_volume(v);
}
function ctlAiPedals(g, b, c) { if (workletOk) ctl({ t: 'aiPedals', g, b, c }); else if (ex) ex.fo_ai_pedals(g, b, c); }
function ctlAiShift(d) { if (workletOk) ctl({ t: 'aiShift', d }); else if (ex) ex.fo_ai_shift(d); }
function ctlBeep(hz, s) { if (workletOk) ctl({ t: 'beep', hz, s }); else if (ex) ex.fo_beep(hz, s); }
function ctlThump(v) { if (workletOk) ctl({ t: 'thump', v }); else if (ex) ex.fo_thump(v); }
function ctlWhoosh() { if (workletOk) ctl({ t: 'whoosh' }); else if (ex) ex.fo_whoosh(); }
const aiRpmNow = () => workletOk ? telem.aiRpm : (ex ? ex.fo_ai_rpm() : 0);
const aiKmhNow = () => workletOk ? telem.aiKmh : (ex ? ex.fo_ai_kmh() : 0);
const aiGearNow = () => workletOk ? telem.aiGear : (ex ? ex.fo_ai_gear() : 0);
const aiGearsNow = () => workletOk ? telem.aiGears : (ex ? ex.fo_ai_gears() : 0);
const aiRedlineNow = () => workletOk ? telem.aiRedline : (ex ? ex.fo_ai_redline() : 0);

async function initWasm() {
  const res = await fetch('firing-order-core.wasm');
  if (!res.ok) throw new Error('firing-order-core.wasm not found');
  const bytes = await res.arrayBuffer();
  const wasi = new WASI([], [], [new OpenFile(new File([])), new ConsoleStdout(), new ConsoleStdout()]);
  const { instance } = await WebAssembly.instantiate(bytes, { wasi_snapshot_preview1: wasi.wasiImport });
  wasi.initialize(instance);
  ex = instance.exports;

  const count = ex.fo_count();
  for (let i = 0; i < count; i++) names.push(readCString(ex.fo_name(i)));
  selectEngine(count > 32 ? 32 : 0);      // start on the Hellcat
  els.startBtn.disabled = false;
}

function selectEngine(i) {
  currentIdx = i;
  els.engineBtn.textContent = `${i + 1}. ${names[i] || ''}`;
  ex.fo_select(i);
  if (workletOk) ctl({ t: 'select', i });
  const gb = ex.fo_gearbox ? ex.fo_gearbox() : 0;      // -1 propeller, 0 manual, 1 auto, 2 DCT, 3 sequential
  const gears = ex.fo_gears ? ex.fo_gears() : 0;
  setAuto(gb > 0);                                     // row it yourself only in the manual cars
  ex.fo_set_traction(tracOn ? 1 : 0);
  ex.fo_set_crackle(crackleOn ? 1 : 0);
  ctlSet('valve', valveMode);
  redline = ex.fo_redline() || 6500;
  els.gbLabel.textContent = gb < 0 ? 'AIRCRAFT PROPELLER'
    : gears === 1 ? 'SINGLE SPEED'
    : `${gears}-SPEED ${GB_NAMES[gb] || 'MANUAL'}${gb === 0 ? ' — ROW IT YOURSELF' : ''}`;
  pendingL.length = 0; pendingR.length = 0;
  sampleStop(); if (actx) sampleStart();
}

function stepEngine(d) {
  if (!ex || raceBusy()) return;
  const n = ex.fo_count();
  selectEngine((currentIdx + d + n) % n);
}

function updateHud() {
  const rpm = workletOk ? telem.rpm : ex.fo_rpm();
  els.rpmbar.style.width = Math.min(100, (100 * rpm) / (redline * 1.08)) + '%';
  els.rpm.innerHTML = `<b>${Math.round(rpm)}</b>`;
  els.speed.innerHTML = `<b>${Math.round(workletOk ? telem.kmh : ex.fo_kmh())}</b>`;
  const g = workletOk ? telem.gear : ex.fo_gear();
  els.gear.innerHTML = `<b>${g === 0 ? 'N' : g}</b>`;
  valveLabel();
}

async function startAudio() {
  actx = new (window.AudioContext || window.webkitAudioContext)();
  if (navigator.wakeLock) navigator.wakeLock.request('screen').catch(() => {});
  if (actx.audioWorklet) {
    try {
      await actx.audioWorklet.addModule('worklet.js');
      const node = new AudioWorkletNode(actx, 'fo-processor', { numberOfOutputs: 1, outputChannelCount: [2] });
      const ok = await new Promise((res) => {
        const to = setTimeout(() => res(false), 4000);
        node.port.onmessage = (e) => {
          if (e.data.t === 'ready') { clearTimeout(to); res(true); }
          else if (e.data.t === 'telemetry') { const { t: _t, ...rest } = e.data; telem = { ...telem, ...rest }; }
          else if (e.data.t === 'error') { clearTimeout(to); res(false); }
        };
      });
      if (ok) {
        workletNode = node; workletOk = true;
        node.port.postMessage({ t: 'select', i: currentIdx });
        ctlSet('auto', autoOn ? 1 : 0); ctlSet('trac', tracOn ? 1 : 0);
        ctlSet('crackle', crackleOn ? 1 : 0); ctlSet('valve', valveMode);
        ctlSet('volume', muted ? 0 : (Number(els.vol.value) / 100) * 1.2);
        node.connect(actx.destination);
        uiTimer = setInterval(() => {
          raceTick();
          ctl({ t: 'pedals', g: pedals.gas, b: forceBrake ? 1 : pedals.brake, c: pedals.clutch });
          updateHud(); sampleTick();
        }, 33);
        sampleStart();
        els.startBtn.hidden = true;      // reclaim the space for the pedals
        return;
      }
      node.disconnect();
    } catch (e) { /* no worklet here: fall through to the ScriptProcessor path */ }
  }
  // ScriptProcessor fallback (older engines): renders on the main thread.
  const scratch = ex.malloc(2048 * 2 * 4);
  const ratio = 48000 / actx.sampleRate;       // the core renders at 48 kHz
  // 2048-sample blocks (not 4096) keep pedal-to-sound latency low on phones;
  // the render-ahead loop below is unchanged.
  const node = actx.createScriptProcessor(2048, 0, 2);
  let lastHud = 0;
  node.onaudioprocess = (ev) => {
    const outL = ev.outputBuffer.getChannelData(0);
    const outR = ev.outputBuffer.getChannelData(1);
    const N = outL.length;
    raceTick();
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
    const now = performance.now();
    if (now - lastHud > 120) { lastHud = now; updateHud(); sampleTick(); }
  };
  node.connect(actx.destination);
  els.startBtn.hidden = true;      // reclaim the space for the pedals
  sampleStart();
}

function resumeAudio() { if (actx && actx.state !== 'running') actx.resume().catch(() => {}); }
document.addEventListener('pointerdown', resumeAudio, { capture: true });   // iOS interruptions etc.
document.addEventListener('visibilitychange', () => { if (!document.hidden) { resumeAudio(); if (navigator.wakeLock && actx) navigator.wakeLock.request('screen').catch(() => {}); } });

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
    ctlShift(dir);
    resumeAudio();
    delay = setTimeout(() => { repeat = setInterval(() => { ctlShift(dir); }, 200); }, 380);   // hold to run through the gears
  });
  for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(t, stop);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
}
bindShift('shiftUp', 1);
bindShift('shiftDown', -1);

function setAuto(on) { autoOn = on; els.autoBtn.classList.toggle('on', on); ctlSet('auto', on ? 1 : 0); }
function setTrac(on) { tracOn = on; els.tracBtn.classList.toggle('on', on); ctlSet('trac', on ? 1 : 0); }
els.autoBtn.addEventListener('click', () => setAuto(!autoOn));
els.tracBtn.addEventListener('click', () => setTrac(!tracOn));
els.crackleBtn.addEventListener('click', () => { crackleOn = !crackleOn; els.crackleBtn.classList.toggle('on', crackleOn); ctlSet('crackle', crackleOn ? 1 : 0); });
function valveLabel() {
  const openNow = workletOk ? telem.valve : (ex && ex.fo_valve ? ex.fo_valve() : 1);
  els.valveBtn.textContent = valveMode === 2 ? `VALVE AUTO${openNow ? ' · OPEN' : ' · SHUT'}` : valveMode === 1 ? 'VALVE OPEN' : 'VALVE SHUT';
  els.valveBtn.classList.toggle('on', valveMode !== 0);
}
els.valveBtn.addEventListener('click', () => { valveMode = valveMode === 1 ? 0 : valveMode === 0 ? 2 : 1; ctlSet('valve', valveMode); valveLabel(); });
els.ignBtn.addEventListener('click', () => ctlIgnite());
els.muteBtn.addEventListener('click', () => {
  muted = !muted;
  els.muteBtn.classList.toggle('on', muted);
  els.muteBtn.setAttribute('aria-pressed', String(muted));
  ctlSet('volume', muted ? 0 : (Number(els.vol.value) / 100) * 1.2);
});
els.vol.addEventListener('input', () => { if (!muted) ctlSet('volume', (Number(els.vol.value) / 100) * 1.2); });
els.engineBtn.addEventListener('click', openPicker);
$('pickerClose').addEventListener('click', closePicker);
$('pagePrev').addEventListener('click', () => { pickerPage = Math.max(0, pickerPage - 1); renderPicker(); });
$('pageNext').addEventListener('click', () => { pickerPage = Math.min(pageCount() - 1, pickerPage + 1); renderPicker(); });

function pageCount() { return Math.max(1, Math.ceil(names.length / PAGE)); }
function openPicker() {
  if (!ex || raceBusy()) return;
  pickerPage = Math.floor(currentIdx / PAGE);
  renderPicker();
  els.picker.hidden = false;
}
function closePicker() { els.picker.hidden = true; }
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
  els.raceBtn.classList.add('on');
  setLamps(-1);
  raceShowBtns(true, false, false, true);
  els.raceInfo.textContent = `You: ${names[currentIdx]}  vs  ${names[race.aiIdx]} — hold BRAKE + GAS at the lights`;
}
function raceExit() {
  if (workletOk) { ctl({ t: 'raceStop' }); ctl({ t: 'drag', v: 1 }); } else if (ex) { ex.fo_race_stop(); ex.fo_set_drag(1); }
  forceBrake = false; race = null;
  els.racePanel.hidden = true;
  els.raceBtn.classList.remove('on');
}
function raceBegin() {
  if (!ex) return;
  if (!actx) { els.raceInfo.textContent = 'Tap ▶ Start sound first, then START RACE'; return; }
  selectEngine(currentIdx);                    // a clean standing start in your own car
  if (workletOk) { ctl({ t: 'raceStart', i: race.aiIdx }); ctlShift(1); }   // select just put us in neutral; its start() already fired the engine
  else { ex.fo_race_start(race.aiIdx); if (ex.fo_gear() === 0) ex.fo_shift(1); if (ex.fo_rpm() < 60) ex.fo_ignite(); }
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
  ctlAiPedals(0, 1, 0);
  setLamps(3, 'red');
  ctlBeep(220, 0.35);
  els.raceInfo.textContent = 'FALSE START — BRAKE comes off only at green. Again?';
  raceShowBtns(false, true, true, false);
}
function raceFinish() {
  race.phase = 'done'; forceBrake = false;
  const win = race.etP < race.etA;
  ctlAiPedals(0.2, 0, 0);
  ctlBeep(win ? 659 : 440, 0.18); ctlThump(0.3);
  setTimeout(() => ex && ctlBeep(win ? 880 : 330, 0.24), 160);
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
      if (want < 4) { ctlBeep(440, 0.15); ctlThump(0.22); setLamps(want - 1); }
      else {
        ctlBeep(880, 0.4); ctlThump(0.42); setLamps(3, 'green');
        race.phase = 'run'; race.greenAt = now; forceBrake = false;
        els.raceInfo.textContent = 'GO!';
      }
    }
    if (race.phase !== 'staging') return;
    if (now > race.blipT) { race.blipThr = 0.48 + Math.random() * 0.47; race.blipT = now + 450 + Math.random() * 850; }
    ctlAiPedals(race.blipThr, 1, 0);
    if (pedals.brake) race.wasBrake = true;
    if (te > 0.4 && pedals.gas > 0.4 && !pedals.brake && (race.wasBrake || te > 0.9)) raceFalseStart();
    return;
  }
  // racing: launch the rival after a human-ish reaction, row his gears for him
  if (!race.aiLaunched && now >= race.greenAt + race.react * 1000) { race.aiLaunched = true; ctlAiPedals(1, 0, 0); }
  if (race.aiLaunched) {
    ctlAiPedals(1, 0, 0);
    const g = aiGearNow(), gr = aiGearsNow();
    if (g > 0 && g < gr && aiRpmNow() > aiRedlineNow() * 0.97) ctlAiShift(1);
  }
  const kmhP = workletOk ? telem.kmh : ex.fo_kmh(), kmhA = aiKmhNow();
  race.distP += kmhP / 3.6 * dt; race.distA += kmhA / 3.6 * dt;
  const gap = race.distA - race.distP;
  if (workletOk) ctl({ t: 'gap', v: gap }); else if (ex) ex.fo_race_gap(gap);
  const pDraft = gap > 1.5 && gap < 20 && kmhP > 70, aDraft = gap < -1.5 && gap > -20 && kmhA > 70;
  if (workletOk) { ctl({ t: 'drag', v: pDraft ? 0.8 : 1 }); ctl({ t: 'aiDrag', v: aDraft ? 0.8 : 1 }); } else { ex.fo_set_drag(pDraft ? 0.8 : 1); ex.fo_ai_set_drag(aDraft ? 0.8 : 1); }
  if (race.pDraft && !pDraft && kmhP > 70 && gap < 2) ctlWhoosh();
  if (race.aDraft && !aDraft && kmhA > 70 && gap > -2) ctlWhoosh();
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

// --- optional recorded-texture pack (see samples/README.md) -------------------
// Dormant unless a pack is dropped into web/samples/: loops for the selected
// car, pitched by rpm and faded by throttle, mixed UNDER the live synth,
// which always runs. Only recordings you made or hold a licence to ship.
let samplePack = null, sampleNodes = null;
async function initSamplePack() {
  try {
    const r = await fetch('samples/manifest.json');
    if (!r.ok) return;
    samplePack = await r.json();
  } catch (e) { /* no pack: synth only */ }
}
async function sampleStart() {
  if (!samplePack || !actx || sampleNodes) return;
  const cfg = samplePack.engines && samplePack.engines[String(currentIdx)];
  if (!cfg) return;
  let out = null;
  try {
    const load = async (f) => { const r = await fetch(f); if (!r.ok) throw new Error('sample ' + f); return await actx.decodeAudioData(await r.arrayBuffer()); };
    out = actx.createGain(); out.gain.value = samplePack.gain || 0.4; out.connect(actx.destination);
    const mk = async (f) => {
      if (!f) return null;
      const src = actx.createBufferSource(); src.buffer = await load(f); src.loop = true;
      const g = actx.createGain(); g.gain.value = 0; src.connect(g); g.connect(out); src.start();
      return { src, g };
    };
    sampleNodes = { idle: await mk(cfg.idle), load: await mk(cfg.load), ref: cfg.ref || 3000 };
  } catch (e) { sampleNodes = null; if (out) out.disconnect(); }
}
function sampleStop() {
  if (!sampleNodes) return;
  ['idle', 'load'].forEach((k) => { const n = sampleNodes[k]; if (n) { try { n.src.stop(); } catch (e) {} } });
  sampleNodes = null;
}
function sampleTick() {
  if (!sampleNodes || !actx) return;
  const rpm = workletOk ? telem.rpm : (ex ? ex.fo_rpm() : 0);
  const rate = Math.min(2.5, Math.max(0.25, rpm / sampleNodes.ref));
  const loadAmt = Math.min(1, pedals.gas + 0.3 * Math.max(0, rpm / redline - 0.3));
  if (sampleNodes.idle) { sampleNodes.idle.src.playbackRate.value = rate; sampleNodes.idle.g.gain.value = 0.5 * (1 - loadAmt); }
  if (sampleNodes.load) { sampleNodes.load.src.playbackRate.value = rate; sampleNodes.load.g.gain.value = 0.8 * loadAmt; }
}

initSamplePack();
initWasm().catch(() => { els.nowasm.hidden = false; });
