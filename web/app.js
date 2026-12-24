// Firing Order — browser host. Loads firing-order-core.wasm (the engine
// simulation compiled from engine-core.hpp via web/main.cpp), runs it on the
// main thread through a ScriptProcessorNode, and wires up touch pedals.
// ScriptProcessor is deprecated but works everywhere including mobile Safari;
// moving the render loop to an AudioWorklet is a follow-up (see README.md).

import { WASI, File, OpenFile, ConsoleStdout } from './vendor/wasi-shim/index.js';

const $ = (id) => document.getElementById(id);
const els = {
  engine: $('engine'), nowasm: $('nowasm'), rpmbar: $('rpmbar'), rpm: $('rpm'),
  speed: $('speed'), gear: $('gear'), autoBtn: $('autoBtn'), tracBtn: $('tracBtn'),
  ignBtn: $('ignBtn'), vol: $('vol'), startBtn: $('startBtn'),
};

let ex = null;                 // wasm exports
let actx = null;
let redline = 6500;
const pedals = { gas: 0, brake: 0, clutch: 0 };
let autoOn = true, tracOn = true;
const pendingL = [], pendingR = [];   // rendered 48 kHz samples waiting to play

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
  for (let i = 0; i < count; i++) {
    const opt = document.createElement('option');
    opt.value = i;
    opt.textContent = `${i + 1}. ${readCString(ex.fo_name(i))}`;
    els.engine.appendChild(opt);
  }
  els.engine.value = count > 32 ? 32 : 0;      // start on the Hellcat
  selectEngine(Number(els.engine.value));
  els.startBtn.disabled = false;
}

function selectEngine(i) {
  ex.fo_select(i);
  ex.fo_set_auto(autoOn ? 1 : 0);
  ex.fo_set_traction(tracOn ? 1 : 0);
  redline = ex.fo_redline() || 6500;
  pendingL.length = 0; pendingR.length = 0;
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
  const node = actx.createScriptProcessor(4096, 0, 2);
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
  els.startBtn.textContent = 'Sound on — hold the pedals';
  els.startBtn.disabled = true;
}

// --- controls ---------------------------------------------------------------
function bindPedal(id, key) {
  const el = $(id);
  const on = (e) => { e.preventDefault(); try { el.setPointerCapture(e.pointerId); } catch (_) {} pedals[key] = 1; el.classList.add('down'); };
  const off = () => { pedals[key] = 0; el.classList.remove('down'); };
  el.addEventListener('pointerdown', on);
  el.addEventListener('pointerup', off);
  el.addEventListener('pointercancel', off);
  el.addEventListener('lostpointercapture', off);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
}
bindPedal('pGas', 'gas');
bindPedal('pBrake', 'brake');
bindPedal('pClutch', 'clutch');

$('shiftUp').addEventListener('pointerdown', (e) => { e.preventDefault(); if (ex) ex.fo_shift(1); });
$('shiftDown').addEventListener('pointerdown', (e) => { e.preventDefault(); if (ex) ex.fo_shift(-1); });

function setAuto(on) { autoOn = on; els.autoBtn.classList.toggle('on', on); if (ex) ex.fo_set_auto(on ? 1 : 0); }
function setTrac(on) { tracOn = on; els.tracBtn.classList.toggle('on', on); if (ex) ex.fo_set_traction(on ? 1 : 0); }
els.autoBtn.addEventListener('click', () => setAuto(!autoOn));
els.tracBtn.addEventListener('click', () => setTrac(!tracOn));
els.ignBtn.addEventListener('click', () => { if (ex) ex.fo_ignite(); });
els.vol.addEventListener('input', () => { if (ex) ex.fo_set_volume((Number(els.vol.value) / 100) * 1.2); });
els.engine.addEventListener('change', () => { if (ex) selectEngine(Number(els.engine.value)); });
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
  else if (e.code === 'Space') e.preventDefault();
});
window.addEventListener('keyup', (e) => {
  if (keyMap[e.code]) { pedals[keyMap[e.code]] = 0; pedalEls[keyMap[e.code]].classList.remove('down'); }
});

initWasm().catch(() => { els.nowasm.hidden = false; });
