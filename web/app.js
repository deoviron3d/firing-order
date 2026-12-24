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

import { WASI, File, OpenFile, ConsoleStdout } from './vendor/wasi-shim/index.js';

const $ = (id) => document.getElementById(id);
const els = {
  engineBtn: $('engineBtn'), picker: $('picker'), pickerGrid: $('pickerGrid'), pageInfo: $('pageInfo'),
  nowasm: $('nowasm'), rpmbar: $('rpmbar'), rpm: $('rpm'),
  speed: $('speed'), gear: $('gear'), autoBtn: $('autoBtn'), tracBtn: $('tracBtn'), crackleBtn: $('crackleBtn'),
  ignBtn: $('ignBtn'), vol: $('vol'), startBtn: $('startBtn'),
  prevEng: $('prevEng'), nextEng: $('nextEng'), gbLabel: $('gbLabel'), muteBtn: $('muteBtn'),
};

let ex = null;                 // wasm exports
let actx = null;
let redline = 6500;
const pedals = { gas: 0, brake: 0, clutch: 0 };
const pedalPtrs = { gas: new Set(), brake: new Set(), clutch: new Set() };
let autoOn = true, tracOn = true, muted = false, crackleOn = true;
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

  const count = ex.fo_count();
  for (let i = 0; i < count; i++) names.push(readCString(ex.fo_name(i)));
  selectEngine(count > 32 ? 32 : 0);      // start on the Hellcat
  els.startBtn.disabled = false;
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
  els.gbLabel.textContent = gb < 0 ? 'AIRCRAFT PROPELLER'
    : gears === 1 ? 'SINGLE SPEED'
    : `${gears}-SPEED ${GB_NAMES[gb] || 'MANUAL'}${gb === 0 ? ' — ROW IT YOURSELF' : ''}`;
  pendingL.length = 0; pendingR.length = 0;
}

function stepEngine(d) {
  if (!ex) return;
  const n = ex.fo_count();
  selectEngine((currentIdx + d + n) % n);
}

function updateHud() {
  const rpm = ex.fo_rpm();
  els.rpmbar.style.width = Math.min(100, (100 * rpm) / (redline * 1.08)) + '%';
  els.rpm.innerHTML = `<b>${Math.round(rpm)}</b>`;
  els.speed.innerHTML = `<b>${Math.round(ex.fo_kmh())}</b>`;
  const g = ex.fo_gear();
  els.gear.innerHTML = `<b>${g === 0 ? 'N' : g}</b>`;
}

function startAudio() {
  actx = new (window.AudioContext || window.webkitAudioContext)();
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
    ex.fo_pedals(pedals.gas, pedals.brake, pedals.clutch);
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
    if (now - lastHud > 120) { lastHud = now; updateHud(); }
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
  if (!ex) return;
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

const keyMap = { KeyW: 'gas', ArrowUp: 'gas', KeyS: 'brake', ArrowDown: 'brake', KeyV: 'clutch' };
const pedalEls = { gas: $('pGas'), brake: $('pBrake'), clutch: $('pClutch') };
window.addEventListener('keydown', (e) => {
  if (keyMap[e.code]) { pedals[keyMap[e.code]] = 1; pedalEls[keyMap[e.code]].classList.add('down'); e.preventDefault(); }
  else if (e.code === 'KeyX' && ex) ex.fo_shift(1);
  else if (e.code === 'KeyZ' && ex) ex.fo_shift(-1);
  else if (e.code === 'KeyE' && ex) ex.fo_ignite();
  else if (e.code === 'KeyG') setAuto(!autoOn);
  else if (e.code === 'KeyT') setTrac(!tracOn);
  else if (e.code === 'KeyK') els.crackleBtn.click();
  else if (e.code === 'Space') e.preventDefault();
});
window.addEventListener('keyup', (e) => {
  if (keyMap[e.code]) { pedals[keyMap[e.code]] = 0; pedalEls[keyMap[e.code]].classList.remove('down'); }
});

initWasm().catch(() => { els.nowasm.hidden = false; });
