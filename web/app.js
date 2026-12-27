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
import { FoGraph, createFallbackMaster, RIVAL_LEVELS, RIVAL_DEFAULT, mixRivalStereo } from './audio-graph.js';
import { FoEngineRenderer, LiftTracker, LAYER_DEFAULTS, telemetry, wavBlob } from './audio-dsp.js';
import { cachedFetch, offlineReady } from './cache.js';
import { StreetThreads, simdSupported } from './street-threads.js';
import { StreetRace, KEYS, GET, MODES, TIRES, EXHAUSTS, SURFACES, LADDER, ladderRival, raceName, formatSplits, raceRule, raceTarget, isStanding, isTimed } from './street.js';
import { drawRoad, statusLine, scoreLine } from './highway.js';
import { FiringHaptics } from './haptics.js';
import { TunePage } from './tune.js';
import * as garage from './garage.js';

const $ = (id) => document.getElementById(id);
const els = {
  engineBtn: $('engineBtn'), picker: $('picker'), pickerGrid: $('pickerGrid'), pageInfo: $('pageInfo'),
  nowasm: $('nowasm'), rpmbar: $('rpmbar'), rpm: $('rpm'),
  speed: $('speed'), gear: $('gear'), autoBtn: $('autoBtn'), tracBtn: $('tracBtn'), crackleBtn: $('crackleBtn'),
  ignBtn: $('ignBtn'), vol: $('vol'), startBtn: $('startBtn'),
  raceBtn: $('raceBtn'), racePanel: $('racePanel'), raceInfo: $('raceInfo'),
  raceGo: $('raceGo'), raceAgain: $('raceAgain'), raceNew: $('raceNew'), raceExit: $('raceExit'), raceChute: $('raceChute'), raceShutdown: $('raceShutdown'), raceStage: $('raceStage'), raceHonk: $('raceHonk'), raceSplits: $('raceSplits'), raceLive: $('raceLive'), raceRival: $('raceRival'), raceProgress: $('raceProgress'), racePlayerBar: $('racePlayerBar'), raceAiBar: $('raceAiBar'), racePlayerProgress: $('racePlayerProgress'), raceAiProgress: $('raceAiProgress'),
  roadBtn: $('roadBtn'), roadPanel: $('roadPanel'), road: $('road'), roadStatus: $('roadStatus'), roadScore: $('roadScore'), laneL: $('laneL'), laneR: $('laneR'),
  streetBtn: $('streetBtn'), streetPanel: $('streetPanel'), twoStepBtn: $('twoStepBtn'), launchDown: $('launchDown'), launchUp: $('launchUp'), launchValue: $('launchValue'),
  transbrakeBtn: $('transbrakeBtn'), gearBoostBtn: $('gearBoostBtn'), alsBtn: $('alsBtn'), rollAlsBtn: $('rollAlsBtn'), rollRpmDown: $('rollRpmDown'), rollRpmUp: $('rollRpmUp'), rollRpmValue: $('rollRpmValue'), brakeBoostBtn: $('brakeBoostBtn'), windowBtn: $('windowBtn'),
  tireBtn: $('tireBtn'), surfaceBtn: $('surfaceBtn'), cornerBtn: $('cornerBtn'), chuteBtn: $('chuteBtn'), nosArmBtn: $('nosArmBtn'), nosSprayBtn: $('nosSprayBtn'), nosPurgeBtn: $('nosPurgeBtn'), nosRefillBtn: $('nosRefillBtn'), misfireBtn: $('misfireBtn'), feelReadout: $('feelReadout'), streetReadout: $('streetReadout'),
  buildToggle: $('buildToggle'), pickerTitle: $('pickerTitle'), pickerSearch: $('pickerSearch'), pickerFilters: $('pickerFilters'), pickerRandom: $('pickerRandom'), pickerFaves: $('pickerFaves'), faveBtn: $('faveBtn'), revShowBtn: $('revShowBtn'), shareBtn: $('shareBtn'), preBeam: $('preBeam'), stageBeam: $('stageBeam'), flame: $('twoStepFlame'),
  prevEng: $('prevEng'), nextEng: $('nextEng'), gbLabel: $('gbLabel'), muteBtn: $('muteBtn'), valveBtn: $('valveBtn'), exhaustBtn: $('exhaustBtn'), exhaustSetup: $('exhaustSetup'),
  audioBtn: $('audioBtn'), audioPanel: $('audioPanel'), tuneBtn: $('tuneBtn'), tunePanel: $('tunePanel'), wetValue: $('wetValue'), wetDown: $('wetDown'), wetUp: $('wetUp'),
  audioStatus: $('audioStatus'), perfStatus: $('perfStatus'), recordBtn: $('recordBtn'), drivebyBtn: $('drivebyBtn'), recordStatus: $('recordStatus'), mobileStatus: $('mobileStatus'), workspace: $('workspace'), shiftLamp: $('shiftLamp'), specReadout: $('specReadout'),
};

let ex = null, wasmBytes = null;  // main-thread names/specs; bytes are copied to the worklet
let tunePage = null;
let actx = null, graph = null, masterNode = null, fallbackRenderer = null, starting = false;
let redline = 6500;
const pedals = { gas: 0, brake: 0, clutch: 0 };
const pedalPtrs = { gas: new Set(), brake: new Set(), clutch: new Set() };
let autoBefore = true;   // AUTO GEARBOX as it was before SHIFTER opened
let autoOn = true, tracOn = true, muted = false, crackleOn = true;
let race = null, forceBrake = false;   // head-to-head race state (see raceTick below)
let workletNode = null, workletOk = false, uiTimer = null, threads = null;
const street = { mode: 1, two: 0, launch: 3500, als: 0, rollAls: 0, rollRpm: 3500, brakeBoost: 0, transbrake: 0, gearBoost: 0, nosArm: 0, nosSpray: 0, nosPurge: 0, surface: 0, tire: 0, chute: 0, window: 0, burnout: 0, corner: 0, misfire: 0, exhaust: 0 };
let exhaustKit = 5;   // the kit the EXHAUST KIT button fits, 1-6
let pickerBuilds = false, pickerRival = false, pickerFilter = -1, pickerSearch = '', builds = [], buildInfo = [], ladder = 0, customRival = null, raceMode = 'dig', raceDistance = 402.336;
const BUILD_CATEGORIES = ['JDM', 'US', 'EURO', 'SLEEPER', 'DIESEL', 'AUS'], BUILD_TIERS = ['', 'STREET', 'TUNED', 'BUILT', 'EXTREME'], DRIVES = ['RWD', 'FWD', 'AWD'];
const haptics = new FiringHaptics(typeof navigator.vibrate === 'function' ? navigator.vibrate.bind(navigator) : null);
let telem = { rpm: 0, kmh: 0, gear: 0, aiRpm: 0, aiKmh: 0, aiGear: 0, aiRedline: 0, aiGears: 0, valve: 1 };
let valveMode = 1;   // exhaust valve: 0 shut, 1 open, 2 automatic
let mic = 'exhaust', space = 'open', wet = 0.65, layerGains = { ...LAYER_DEFAULTS }, rivalLevel = RIVAL_DEFAULT;
let recording = false, recordPending = false, recordChunks = [], recordFrames = 0, recordTimer = null, recordStopTimer = null, recordName = '';
let faves = new Set(Object.values(garage.load('faves', []))), bests = garage.load('bests', {}), pickerFaves = false, show = null, saveTimer = null;
const liftTracker = new LiftTracker(), rivalLiftTracker = new LiftTracker();
const mobileLayout = window.matchMedia('(max-width: 700px), (max-height: 520px) and (pointer: coarse)');
function viewportHeight() { const v = window.visualViewport, zoomed = !!v && v.scale > 1.05; document.documentElement.classList.toggle('zoomed', zoomed); document.documentElement.style.setProperty('--app-height', `${v && !zoomed ? v.height : window.innerHeight}px`); panelHints(); }
viewportHeight(); window.addEventListener('resize', viewportHeight); if (window.visualViewport) window.visualViewport.addEventListener('resize', viewportHeight);
function panelScroll(panel) {
  if (!mobileLayout.matches || !panel) return;
  const top = panel.getBoundingClientRect().top - els.workspace.getBoundingClientRect().top + els.workspace.scrollTop;
  els.workspace.scrollTop = top;
}
function panelHome() { if (mobileLayout.matches) els.workspace.scrollTop = 0; }
function panelHints() { if (!mobileLayout.matches) return; for (const panel of [els.audioPanel, els.streetPanel, els.racePanel, els.tunePanel, els.roadPanel]) if (!panel.hidden) panel.dataset.scrollable = String(panel.scrollHeight > els.workspace.clientHeight); }
function setPanel(button, panel, open) { panel.hidden = !open; button.classList.toggle('on', open); button.setAttribute('aria-expanded', String(open)); els.workspace.classList.toggle('has-panel', !els.audioPanel.hidden || !els.streetPanel.hidden || !els.racePanel.hidden || !els.tunePanel.hidden || !els.roadPanel.hidden); if (open) { panelScroll(panel); panelHints(); } else panelHome(); }
// --- highway traffic: the core moves the cars; this draws them ----------------
let roadOn = false, roadSeen = null;
function drawHighway() {
  const s = workletOk ? telem.road : (fallbackRenderer ? fallbackRenderer.road() : null);
  if (!s || s === roadSeen) return; roadSeen = s;
  putText(els.road, drawRoad(s)); putText(els.roadStatus, statusLine(s)); putText(els.roadScore, scoreLine(s));
  els.roadStatus.classList.toggle('alert', s.flash > 0 || s.status[5] === 2);
}
function setHighway(on) {
  if (on === roadOn) return; roadOn = on; roadSeen = null; telem.road = null;
  els.workspace.scrollTop = 0;
  if (on) { for (const [btn, panel] of [[els.audioBtn, els.audioPanel], [els.streetBtn, els.streetPanel], [els.tuneBtn, els.tunePanel]]) setPanel(btn, panel, false); }
  const seed = (Date.now() >>> 0) || 1;
  if (workletOk) ctl({ t: 'traffic', on: on ? 1 : 0, seed }); else if (ex) ex.fo_traffic_on(on ? 1 : 0, seed);
  setPanel(els.roadBtn, els.roadPanel, on); panelHome();
}
function steer(d) { if (!roadOn) return; if (workletOk) ctl({ t: 'steer', d }); else ex.fo_traffic_steer(d); }
els.roadBtn.addEventListener('click', async () => {
  if (roadOn) { setHighway(false); return; } if (!ex) return;
  if (!actx) await startAudio(); if (!actx) return;
  if (race) raceExit(); stopShow(); setHighway(true);
  if ((workletOk ? telem.gear : ex.fo_gear()) === 0 && autoOn) { if (workletOk) ctl({ t: 'shift', d: 1 }); else ex.fo_shift(1); }
});
for (const [el, d] of [[els.laneL, -1], [els.laneR, 1]]) {
  el.addEventListener('pointerdown', (e) => { e.preventDefault(); steer(d); });   // on touch down, so it works with GAS held
  el.addEventListener('click', (e) => { if (e.detail === 0) steer(d); });         // keyboard activation
}
function recordStatus(text) { els.recordStatus.textContent = text; els.mobileStatus.textContent = text; panelHints(); }
function raceLive(text) { els.raceLive.textContent = text; }
const GB_NAMES = ['MANUAL', 'AUTOMATIC', 'DCT', 'SEQUENTIAL', 'CVT'];
let names = [], currentIdx = 32, pickerPage = 0;
const PAGE = 12;   // cars per picker page

function readCString(ptr) {
  const mem = new Uint8Array(ex.memory.buffer);
  let end = ptr;
  while (mem[end]) end++;
  return new TextDecoder().decode(mem.subarray(ptr, end));
}

function ctl(m) { if (workletOk && workletNode) workletNode.port.postMessage(m); }
function ctlStreet(k, v) { if (workletOk) ctl({ t: 'street', k, v }); if (ex && ex.fo_street_set) ex.fo_street_set(k, v); }
function sendPedals() { const g = show ? show.gas : pedals.gas, b = forceBrake ? 1 : pedals.brake, c = show ? 1 : pedals.clutch; if (workletOk) ctl({ t: 'pedals', g, b, c }); else if (ex) ex.fo_pedals(g, b, c); }
function ctlShift(d) { if (workletOk) ctl({ t: 'shift', d }); else if (ex) ex.fo_shift(d); }
function ctlIgnite() { if (workletOk) ctl({ t: 'ignite' }); else if (ex) ex.fo_ignite(); }
function ctlSet(k, v) {
  if (workletOk) ctl({ t: k, v });
  if (!ex) return;
  if (k === 'auto') ex.fo_set_auto(v); else if (k === 'trac') ex.fo_set_traction(v);
  else if (k === 'crackle') { ex.fo_set_crackle(v); if (fallbackRenderer) fallbackRenderer.config(null, null, !!v); }
  else if (k === 'valve') ex.fo_set_valve(v); else if (k === 'volume') ex.fo_set_volume(v);
  else if (k === 'mic') { if (ex.fo_set_mic) ex.fo_set_mic(v === 'intake' ? 1 : v === 'cabin' ? 2 : 0); if (fallbackRenderer) fallbackRenderer.config(v); }
  else if (k === 'layers' && fallbackRenderer) fallbackRenderer.config(null, v);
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
  let path = simdSupported() ? 'firing-order-core-simd.wasm' : 'firing-order-core.wasm';
  let res = await cachedFetch(path); if (!res.ok && path.includes('simd')) { path = 'firing-order-core.wasm'; res = await cachedFetch(path); }
  if (!res.ok) throw new Error('firing-order-core.wasm not found');
  wasmBytes = await res.arrayBuffer();
  const wasi = new WASI([], [], [new OpenFile(new File([])), new ConsoleStdout(), new ConsoleStdout()]);
  const { instance } = await WebAssembly.instantiate(wasmBytes, { wasi_snapshot_preview1: wasi.wasiImport });
  wasi.initialize(instance);
  ex = instance.exports;

  const count = ex.fo_count();
  for (let i = 0; i < count; i++) names.push(readCString(ex.fo_name(i)));
  if (ex.fo_build_count) for (let i = 0; i < ex.fo_build_count(); i++) { builds.push(readCString(ex.fo_build_name(i))); buildInfo.push({ category: ex.fo_build_category ? ex.fo_build_category(i) : 0, tier: ex.fo_build_tier ? ex.fo_build_tier(i) : 2, drive: ex.fo_build_drive ? ex.fo_build_drive(i) : 0, mass: ex.fo_build_mass ? ex.fo_build_mass(i) : 0 }); }
  for (const [k, v] of Object.entries(street)) ctlStreet(KEYS[k], v);
  tunePage = new TunePage({ ex, read: readCString, send: (k, v) => { if (workletOk) ctl({ t: 'tune', k, v }); if (ex && ex.fo_tune_set) ex.fo_tune_set(k, v); }, audio: (k, v) => { if (k === 40) { mic = ['exhaust', 'intake', 'cabin'][Math.round(v)] || 'exhaust'; ctlSet('mic', mic); if (graph) graph.setMic(mic); } if (k === 41) { wet = v; if (graph) graph.setWet(wet); els.wetValue.textContent = `${Math.round(wet * 100)}%`; } if (k === 42) { rivalLevel = v; if (graph) graph.setRivalLevel(v); } } });
  const shared = garage.carIndex(location.hash, names, builds), last = garage.carIndex(restoreSettings().car, names, builds);
  selectEngine(shared ?? last ?? (count > 32 ? 32 : 0));      // a shared link, else the last car, else the Hellcat
  if (shared !== null) history.replaceState(null, '', location.pathname + location.search);
  els.startBtn.disabled = false; offlineReady(path).then((ok) => { els.audioStatus.dataset.offline = String(ok); });
}

function selectEngine(i, preserveTune = false) {
  stopShow(); const previous = currentIdx; currentIdx = i; haptics.reset(); faveSync();
  const title = i < 0 ? builds[-i - 1] : names[i];
  els.engineBtn.textContent = i < 0 ? `STREET · ${title || ''}` : `${i + 1}. ${title || ''}`;
  els.engineBtn.title = title || ''; els.engineBtn.setAttribute('aria-label', `Choose engine: ${title || ''}`);
  if (i < 0 && ex.fo_build_select) ex.fo_build_select(-i - 1); else ex.fo_select(i);
  if (fallbackRenderer) fallbackRenderer.reset();
  if (workletOk) ctl({ t: 'tune', reset: true });
  if (workletOk) ctl({ t: 'select', i });
  if (tunePage) tunePage.select(i, preserveTune && previous === i);
  const gb = ex.fo_gearbox ? ex.fo_gearbox() : 0;      // -1 propeller, 0 manual, 1 auto, 2 DCT, 3 sequential
  const gears = ex.fo_gears ? ex.fo_gears() : 0;
  autoBefore = gb > 0; setAuto(gb > 0 && $('shifter').hidden);   // row it yourself only in the manual cars
  ex.fo_set_traction(tracOn ? 1 : 0); ex.fo_set_crackle(crackleOn ? 1 : 0);
  if (ex.fo_set_mic) ex.fo_set_mic(mic === 'intake' ? 1 : mic === 'cabin' ? 2 : 0);
  ctlSet('valve', valveMode); ex.fo_set_valve(valveMode); ex.fo_set_volume(muted ? 0 : (Number(els.vol.value) / 100) * 1.2);
  ctlSet('volume', muted ? 0 : (Number(els.vol.value) / 100) * 1.2); ctlSet('mic', mic); ctlSet('layers', layerGains);
  if (workletOk) { ctl({ t: 'pedals', g: pedals.gas, b: forceBrake ? 1 : pedals.brake, c: pedals.clutch }); ctlSet('trac', tracOn ? 1 : 0); ctlSet('crackle', crackleOn ? 1 : 0); }
  else ex.fo_pedals(pedals.gas, forceBrake ? 1 : pedals.brake, pedals.clutch);
  redline = ex.fo_redline() || 6500;
  if (street.launch > redline * 0.95) { street.launch = Math.max(1500, Math.floor(redline * 0.95 / 100) * 100); ctlStreet(KEYS.launch, street.launch); els.launchValue.textContent = `${street.launch} RPM`; els.twoStepBtn.textContent = `TWO-STEP ${street.launch}`; }
  if (street.rollRpm > redline * 0.95) { street.rollRpm = Math.max(1500, Math.floor(redline * 0.95 / 100) * 100); ctlStreet(KEYS.rollRpm, street.rollRpm); els.rollRpmValue.textContent = `${street.rollRpm} RPM`; }
  els.transbrakeBtn.disabled = gb !== 1;
  els.exhaustBtn.disabled = !ex.fo_street_get(GET.exhaustFits); els.exhaustBtn.title = els.exhaustBtn.disabled ? 'This engine keeps its own pipes' : 'Fit or remove the exhaust kit';
  els.alsBtn.disabled = ex.fo_blown() !== 1 || !!ex.fo_diesel(); els.alsBtn.title = els.alsBtn.disabled ? 'Needs a petrol turbo engine' : 'Bangs and holds boost when you lift';
  const ignition = !!(ex.fo_running() || (ex.fo_street_get && ex.fo_street_get(16))); els.ignBtn.classList.toggle('on', ignition); els.ignBtn.setAttribute('aria-pressed', String(ignition));
  els.gbLabel.textContent = gb < 0 ? 'AIRCRAFT PROPELLER'
    : gears === 1 ? 'SINGLE SPEED'
    : `${gears}-SPEED ${GB_NAMES[gb] || 'MANUAL'}${gb === 0 ? ' — ROW IT YOURSELF' : ''}`;
  if (ex.fo_spec_text && ex.fo_spec_info) {
    const code = readCString(ex.fo_spec_text(0)), gearbox = readCString(ex.fo_spec_text(4)), firing = readCString(ex.fo_spec_text(1));
    const ratios = Array.from({ length: gears }, (_, n) => ex.fo_ratio(n + 1)).filter((r) => r > 0);
    const final = ex.fo_spec_info(7), tire = ex.fo_spec_info(8), transfer = ex.fo_spec_info(9), power = ex.fo_spec_info(3), torque = ex.fo_spec_info(5), scale = ex.fo_spec_info(27) || 1;
    const finals = ex.fo_final_ratio ? Array.from({ length: gears }, (_, n) => ex.fo_final_ratio(n + 1)).filter((r) => r > 0) : [];
    const uniqueFinals = [...new Set(finals.map((r) => r.toFixed(3)))];
    const finalText = uniqueFinals.length > 1 ? uniqueFinals.join('/') : final ? final.toFixed(3) : '';
    const transferText = transfer && Math.abs(transfer - 1) > 0.001 ? `TRANSFER ${transfer.toFixed(3)}${ex.fo_spec_info(30) ? ' IN FD' : ''}` : '';
    const stock = scale > 1.001 ? 'STOCK ' : '';
    els.specReadout.textContent = [code || title, firing ? `FIRING ${firing}` : '', gearbox, ratios.length ? `RATIOS ${ratios.map((r) => r.toFixed(3)).join('/')}` : '', finalText ? `FD ${finalText}` : '', transferText, tire ? `TIRE ${tire.toFixed(2)} m` : '', power ? `${stock}${Math.round(power)} HP` : '', torque ? `${Math.round(torque)} Nm` : '', scale > 1.001 ? `MODEL ×${scale.toFixed(2)}` : ''].filter(Boolean).join(' · ');
    els.specReadout.title = [els.specReadout.textContent, finals.length > 1 && uniqueFinals.length > 1 ? `FINAL BY GEAR ${finals.map((r, n) => `${n + 1}:${r.toFixed(3)}`).join(' ')}` : '', scale > 1.001 && power && torque ? `MODEL ${Math.round(ex.fo_spec_info(28))} HP / ${Math.round(ex.fo_spec_info(29))} Nm` : '', readCString(ex.fo_spec_text(2)), readCString(ex.fo_spec_text(3))].filter(Boolean).join(' · ');
    els.specReadout.dataset.scale = scale.toFixed(3);
  } else els.specReadout.textContent = '';
  if (threads) { threads.configure(ex.fo_cylinders()); threads.setTelemetry(telemetry(ex)); }
  if (race && race.phase === 'setup') { if (race.aiIdx === i) { if (customRival === i) customRival = null; race.aiIdx = pickRival(); } raceMatchup(); }
}

function stepEngine(d) {
  if (!ex || raceBusy()) return;
  if (currentIdx < 0) { const n = builds.length, p = -currentIdx - 1; selectEngine(-((p + d + n) % n) - 1); }
  else { const n = names.length; selectEngine((currentIdx + d + n) % n); }
}

const hudCache = new Map(); let hudTick = 0;
function setText(el, text) { if (hudCache.get(el) !== text) { hudCache.set(el, text); const n = el.firstChild && el.firstChild.firstChild; if (n) n.data = text; else el.innerHTML = `<b>${text}</b>`; } }
function setData(el, key, value) { const v = String(value), k = el.id + ':' + key; if (hudCache.get(k) !== v) { hudCache.set(k, v); el.dataset[key] = v; } }
function putText(el, text) { if (el.textContent !== text) el.textContent = text; }   // for text other code also writes
function putAttr(el, name, v) { if (el.getAttribute(name) !== v) el.setAttribute(name, v); }

function updateHud() {
  const rpm = workletOk ? telem.rpm : ex.fo_rpm();
  els.rpmbar.style.transform = `scaleX(${Math.min(1, rpm / (redline * 1.08))})`;
  setText(els.rpm, Math.round(rpm));
  setText(els.speed, Math.round(workletOk ? telem.kmh : ex.fo_kmh()));
  const g = workletOk ? telem.gear : ex.fo_gear();
  setText(els.gear, g === 0 ? 'N' : g); shifterSync(g, rpm);
  const t = workletOk ? telem : (fallbackRenderer ? fallbackRenderer.telemetry() : telemetry(ex, race ? race.gap || 0 : 0));
  const shift = g > 0 && g < (ex.fo_gears ? ex.fo_gears() : 0) && rpm >= redline * (ex.fo_spec_info && ex.fo_spec_info(0) ? ex.fo_spec_info(15) - 0.04 : 0.93);
  els.shiftLamp.classList.toggle('on', shift); putAttr(els.shiftLamp, 'aria-hidden', String(!shift)); setData($('dash'), 'shift', shift);
  if (roadOn) drawHighway();
  if (++hudTick % 4) { if (threads) threads.setTelemetry(t); return; }  // datasets/readouts ~8 Hz, meters every tick
  setData($('dash'), 'limiterTarget', String(Math.round(t.limiterTarget || 0))); setData($('dash'), 'cutCount', String(t.cutCount || 0)); setData($('dash'), 'cutRate', String(t.cutRate || 0)); setData($('dash'), 'converterSlip', (t.converterSlip || 0).toFixed(3)); setData($('dash'), 'shiftProgress', (t.shiftProgress || 0).toFixed(3)); setData($('dash'), 'rattle', (t.rattle || 0).toFixed(3)); setData($('dash'), 'drone', (t.drone || 0).toFixed(3));
  setData($('dash'), 'throttle', (t.throttle || 0).toFixed(3)); setData($('dash'), 'boost', (t.boost || 0).toFixed(3));
  setData(els.racePanel, 'aiRpm', String(Math.round(t.aiRpm || 0))); setData(els.racePanel, 'gap', String(t.gap || 0)); raceHud();
  setData($('dash'), 'heat', (t.heat || 0).toFixed(3)); setData($('dash'), 'grip', (t.grip || 0).toFixed(3)); setData($('dash'), 'smoke', (t.smoke || 0).toFixed(3)); setData($('dash'), 'slip', (t.slip || 0).toFixed(3));
  setData($('dash'), 'launch', String(!!t.launch)); setData($('dash'), 'limiter', String(!!t.limiter)); setData($('dash'), 'flame', (t.flame || 0).toFixed(3)); setData($('dash'), 'rolling', String(!!t.rolling)); setData($('dash'), 'pressure', (t.pressure || 0).toFixed(3)); setData($('dash'), 'wheelie', (t.wheelie || 0).toFixed(3)); setData($('dash'), 'weight', (t.weight || 0).toFixed(3)); setData($('dash'), 'als', String(!!t.als)); setData($('dash'), 'spray', String(!!t.spray)); setData($('dash'), 'purge', String(!!t.purge)); setData($('dash'), 'deact', String(!!t.deact)); setData($('dash'), 'starter', String(!!t.starter));
  els.flame.classList.toggle('on', (t.flame || 0) > 0.08 && crackleOn); putText(els.streetReadout, `HEAT ${Math.round((t.heat || 0) * 100)}% · GRIP ${(t.grip || 0).toFixed(2)} · SMOKE ${Math.round((t.smoke || 0) * 100)}% · N₂O ${Math.round((t.pressure || 0) * 100)}%${t.sideways > 0.2 ? ' · SIDEWAYS' : ''}${t.wheelie > 0.15 ? ' · WHEELIE' : ''}`);
  setData(els.audioStatus, 'cpu', (t.cpu || 0).toFixed(3)); setData(els.audioStatus, 'budget', String(t.budget ?? 0)); setData(els.audioStatus, 'simd', String(t.simd || 0)); setData(els.audioStatus, 'block', String(t.block || 0)); setData(els.audioStatus, 'threadHits', String(t.threadHits || 0)); setData(els.audioStatus, 'cylinderHits', String(t.cylinderHits || 0)); setData(els.audioStatus, 'firing', String(t.firing || 0)); setData(els.audioStatus, 'haptics', String(!!haptics.vibrate)); if (workletOk) setData(els.audioStatus, 'processed', String(t.processed || 0));
  putText(els.perfStatus, `${t.simd ? 'SIMD' : 'SCALAR'} · ${els.audioStatus.dataset.threads || 'THREADS OFF'} · ${t.block || 64}f · CPU ${(t.cpu || 0).toFixed(2)} ms · BUDGET ${t.budget ?? 3}/3 · ${els.audioStatus.dataset.offline === 'true' ? 'OFFLINE READY' : 'ONLINE'}`);
  putText(els.feelReadout, `THROTTLE ${(t.curve || 0) > 0.03 ? 'PROGRESSIVE' : (t.curve || 0) < -0.03 ? 'DIRECT' : 'LINEAR'} · HANG ${Math.round((t.revHang || 0) * 100)}% · FLY ${Number(t.inertia || 0).toFixed(2)}`);
  const ignition = !!(t.running || t.starter); els.ignBtn.classList.toggle('on', ignition); putAttr(els.ignBtn, 'aria-pressed', String(ignition));
  if (threads) threads.setTelemetry(t);
  if (tunePage && !els.tunePanel.hidden) tunePage.tick(t);
  valveLabel();
}

async function startAudio() {
  if (starting || actx) return; starting = true;
  try {
    const Audio = window.AudioContext || window.webkitAudioContext; if (!Audio) throw new Error('Web Audio unavailable');
    try { actx = new Audio({ latencyHint: 'interactive' }); } catch (_) { actx = new Audio(); } actx.resume().catch(() => {});
    if (navigator.wakeLock) navigator.wakeLock.request('screen').catch(() => {});
    let source = null;
    if (actx.audioWorklet && window.AudioWorkletNode) {
      let node = null, bootstrap = null;
      try {
        await actx.audioWorklet.addModule('worklet.js');
        node = new AudioWorkletNode(actx, 'fo-processor', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [3], channelCount: 3, channelCountMode: 'explicit', channelInterpretation: 'discrete' });
        bootstrap = actx.createGain(); bootstrap.gain.value = 0; node.connect(bootstrap); bootstrap.connect(actx.destination);
        const ok = await new Promise((res) => {
          const to = setTimeout(() => { console.warn('AudioWorklet readiness timed out'); res(false); }, 4000);
          node.port.onmessage = (e) => {
            if (e.data.t === 'init') { const copy = wasmBytes.slice(0); node.port.postMessage({ t: 'module', bytes: copy }, [copy]); }
            if (e.data.t === 'ready') { clearTimeout(to); res(true); }
            else if (e.data.t === 'telemetry') { const { t: _t, ...rest } = e.data; telem = { ...telem, ...rest }; if (graph) graph.setRival(telem.gap || 0); }
            else if (e.data.t === 'firing') haptics.handle(e.data);
            else if (e.data.t === 'error') { clearTimeout(to); console.warn('AudioWorklet core:', e.data.message || 'failed'); els.audioStatus.dataset.error = e.data.message || 'failed'; res(false); }
          };
          node.port.start();
        });
        if (ok) {
          masterNode = new AudioWorkletNode(actx, 'fo-master', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit' });
          masterNode.port.onmessage = (e) => {
            if (e.data.t === 'record') recordChunk(e.data.l, e.data.r);
            else if (e.data.t === 'recordDone') finishRecord();
            else if (e.data.t === 'stats') { els.audioStatus.dataset.peak = e.data.peak.toFixed(3); }
            else if (e.data.t === 'error') { els.audioStatus.dataset.error = e.data.message || 'master failed'; }
          };
          workletNode = node; workletOk = true; source = node; node.disconnect(bootstrap);
        } else node.disconnect();
        bootstrap.disconnect();
      } catch (e) { console.warn('AudioWorklet unavailable:', e.message); if (node) { node.disconnect(); node.port.onmessage = null; } if (bootstrap) bootstrap.disconnect(); if (masterNode) masterNode.disconnect(); workletNode = null; workletOk = false; masterNode = null; }
    }
    els.audioStatus.dataset.mode = workletOk ? 'worklet' : 'fallback';
    if (!source) {
      fallbackRenderer = new FoEngineRenderer(ex, actx.sampleRate); fallbackRenderer.config(mic, layerGains, crackleOn);
      try { source = actx.createScriptProcessor(256, 0, 3); } catch (_) { source = actx.createScriptProcessor(256, 0, 2); }
      let rival = new Float32Array(256);
      source.onaudioprocess = (ev) => {
        const out = ev.outputBuffer, l = out.getChannelData(0), r = out.getChannelData(1), t = performance.now();
        if (out.numberOfChannels > 2) fallbackRenderer.render(l, r, out.getChannelData(2), out.length);
        else { if (rival.length !== out.length) rival = new Float32Array(out.length); fallbackRenderer.render(l, r, rival, out.length); mixRivalStereo(l, r, rival, rivalLevel, race ? race.gap || 0 : 0); }
        fallbackRenderer.setCost(performance.now() - t, out.length); if (fallbackRenderer.fired) haptics.handle(fallbackRenderer.telemetry());
      };
      masterNode = createFallbackMaster(actx, recordChunk, (peak) => { els.audioStatus.dataset.peak = peak.toFixed(3); }, finishRecord);
    }
    graph = new FoGraph(actx, source, masterNode); graph.setMic(mic); graph.setSpace(space); graph.setWet(wet); graph.setRivalLevel(rivalLevel);
    audioStatus('SYNTH ONLY');
    if (workletOk) {
      ctl({ t: 'select', i: currentIdx }); ctlSet('auto', autoOn ? 1 : 0); ctlSet('trac', tracOn ? 1 : 0); ctlSet('crackle', crackleOn ? 1 : 0); ctlSet('valve', valveMode);
      ctlSet('volume', muted ? 0 : (Number(els.vol.value) / 100) * 1.2); ctlSet('mic', mic); ctlSet('layers', layerGains);
      for (const [k, v] of Object.entries(street)) ctlStreet(KEYS[k], v);
      if (tunePage) tunePage.replay();
    }
    threads = new StreetThreads((s) => { els.audioStatus.dataset.threads = s; }); threads.configure(ex.fo_cylinders()); threads.setTelemetry(telemetry(ex));
    threads.init().then((ok) => { if (ok && threads.memory) { if (workletOk) ctl({ t: 'threads', memory: threads.memory }); else if (fallbackRenderer) fallbackRenderer.setThreads(threads.memory); } });
    uiTimer = setInterval(() => {
      sendPedals(); raceTick();
      if (!workletOk) telem = fallbackRenderer ? fallbackRenderer.telemetry() : telemetry(ex, race ? race.gap || 0 : 0);
      updateHud(); audioTick();
    }, 33);
    els.startBtn.hidden = true; panelHints();
  } catch (e) {
    if (actx) actx.close().catch(() => {}); actx = null; graph = null; masterNode = null; workletNode = null; workletOk = false; fallbackRenderer = null;
    els.startBtn.hidden = false; recordStatus('Audio start failed'); throw e;
  } finally { starting = false; }
}

function resumeAudio() { if (actx && actx.state !== 'running') actx.resume().catch(() => {}); }
const momentaryReleases = [];
function clearHeld() {
  stopShow();
  for (const [key, el] of [['gas', $('pGas')], ['brake', $('pBrake')], ['clutch', $('pClutch')]]) { pedalPtrs[key].clear(); pedals[key] = 0; el.classList.remove('down'); el.setAttribute('aria-pressed', 'false'); }
  for (const release of momentaryReleases) release(); sendPedals();
}
document.addEventListener('pointerdown', resumeAudio, { capture: true });   // iOS interruptions etc.
document.addEventListener('visibilitychange', () => { if (document.hidden) clearHeld(); else { resumeAudio(); if (navigator.wakeLock && actx) navigator.wakeLock.request('screen').catch(() => {}); } });
window.addEventListener('blur', clearHeld);

// --- controls ---------------------------------------------------------------
function bindPedal(id, key) {
  const el = $(id), held = pedalPtrs[key];
  const press = (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault(); try { el.setPointerCapture(e.pointerId); } catch (_) {}
    stopShow(); held.add(e.pointerId); pedals[key] = 1; el.classList.add('down'); el.setAttribute('aria-pressed', 'true'); sendPedals(); resumeAudio();
  };
  const release = (e) => {
    if (!held.delete(e.pointerId)) return;
    if (!held.size) { pedals[key] = 0; el.classList.remove('down'); el.setAttribute('aria-pressed', 'false'); sendPedals(); if (key === 'brake' && race && race.release) race.release(performance.now() / 1000, pedals.gas); }
  };
  el.addEventListener('pointerdown', press);
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(type, release);
  el.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); press({ pointerId: -1, preventDefault() {} }); } });
  el.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); release({ pointerId: -1 }); } });
  el.addEventListener('click', (e) => { if (e.detail === 0) { press({ pointerId: -2, preventDefault() {} }); setTimeout(() => release({ pointerId: -2 }), 250); } });
  el.addEventListener('contextmenu', (e) => e.preventDefault());
}
bindPedal('pGas', 'gas');
bindPedal('pBrake', 'brake');
bindPedal('pClutch', 'clutch');

function bindShift(id, dir) {
  const el = $(id), held = new Set();
  let delay = null, repeat = null;
  const stop = () => { clearTimeout(delay); clearInterval(repeat); delay = repeat = null; el.classList.remove('down'); held.clear(); };
  const press = (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault(); try { el.setPointerCapture(e.pointerId); } catch (_) {} if (held.has(e.pointerId)) return; held.add(e.pointerId);
    if (held.size > 1) return; el.classList.add('down'); if (navigator.vibrate) navigator.vibrate(8); ctlShift(dir); resumeAudio();
    delay = setTimeout(() => { repeat = setInterval(() => { ctlShift(dir); }, 200); }, 380);
  };
  const release = (e) => { if (held.delete(e.pointerId) && !held.size) stop(); };
  el.addEventListener('pointerdown', press);
  for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(t, release);
  el.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); press({ pointerId: -1, preventDefault() {} }); } });
  el.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); release({ pointerId: -1 }); } });
  el.addEventListener('click', (e) => { if (e.detail === 0) ctlShift(dir); });
  el.addEventListener('contextmenu', (e) => e.preventDefault()); momentaryReleases.push(stop);
}
bindShift('shiftUp', 1);
bindShift('shiftDown', -1);

// --- H-pattern shifter --------------------------------------------------------
// The knob moves in 44 px columns; the engine shifts by a delta, so skips are fine.
// The engine has no reverse: R is a lever position with the gearbox in neutral.
const gate = $('shifter'), knob = $('knob'), hint = $('shiftHint'), REV = 99, NEUTRAL_X = 66, NEUTRAL_Y = 54, slots = [];
let lever = 0, wanted = 0, wantedUntil = 0, drag = null, aim = 0, warnUntil = 0, grindTimer = 0;
const slotX = (s) => s === REV ? 154 : 22 + 44 * ((s - 1) >> 1), slotY = (s) => s === REV || s % 2 === 0 ? 86 : 22;
const slotName = (s) => s === REV ? 'R' : s || 'N';
const hasSlot = (s) => { const gb = ex ? ex.fo_gearbox() : -1; return gb >= 0 && (s === REV || (s > 0 && s <= ex.fo_gears())); };
const kmhNow = () => workletOk ? telem.kmh : ex.fo_kmh();
const gearNow = () => performance.now() < wantedUntil ? wanted : (workletOk ? telem.gear : ex.fo_gear());
let seen = [], seenCar = null, seenGear = 0, seenAt = 0;   // rpm per km/h by gear, learned on the move for cars without published ratios
function learnGear(g, rpm) {
  const now = performance.now(), kmh = kmhNow(); if (seenCar !== currentIdx) { seenCar = currentIdx; seen = []; }
  if (g !== seenGear || pedals.clutch) { seenGear = g; seenAt = now; }
  if (g && now - seenAt > 600 && kmh > 15 && rpm > redline * 0.2) seen[g] = Math.min(seen[g] || Infinity, rpm / kmh);   // slip only ever reads high
}
function gearRpmAt(g) {   // crank rpm at this road speed; 0 = not known yet
  if (!ex.fo_spec_info(0)) return kmhNow() * (seenCar === currentIdx && seen[g] || 0);
  const r = ex.fo_ratio(g) * ex.fo_final_ratio(g) * (ex.fo_spec_info(30) ? 1 : ex.fo_spec_info(9) || 1);
  return kmhNow() / 3.6 * 60 / (ex.fo_spec_info(8) || 2 * Math.PI * 0.33) * r;
}
function overRevs(s, g) { return s !== REV && (s < g || g === 0) && gearRpmAt(s) > redline * (g ? 1.02 : 0.85); }   // same limits as the engine
function moveKnob(x, y, s) {
  knob.style.transform = `translate(${x}px, ${y}px)`; knob.classList.toggle('in', s > 0);
  const text = String(slotName(s)); if (knob.textContent !== text) knob.textContent = text;
}
function restKnob() {   // gears past 6th have no slot: the knob waits in neutral and shows the number
  for (const el of slots) el.classList.toggle('on', el.slot_ === lever);
  if (lever > 0 && lever <= 6 || lever === REV) moveKnob(slotX(lever), slotY(lever), lever); else { moveKnob(NEUTRAL_X, NEUTRAL_Y, 0); if (lever) knob.textContent = lever; }
}
function warn(text) { warnUntil = performance.now() + 700; hint.classList.add('bad'); setText(hint, text); }
function grind(text) {
  warn(text); gate.classList.remove('grind'); void gate.offsetWidth; gate.classList.add('grind'); if (navigator.vibrate) navigator.vibrate([20, 15, 20, 15, 20]);
  clearInterval(grindTimer); ctlThump(0.25); let n = 0;
  grindTimer = setInterval(() => { if (++n > 8) { clearInterval(grindTimer); gate.classList.remove('grind'); } else ctlBeep(n % 2 ? 170 : 235, 0.03); }, 38);
}
function engage(s) {   // 0 = neutral; true if the lever went in
  const g = gearNow(); if (s === lever) return true;
  if (s && !hasSlot(s)) return false;
  if (!pedals.clutch) { if (s) grind('CLUTCH IN'); return false; }
  if (s === REV && Math.abs(kmhNow()) > 1) { grind('R LOCKED'); return false; }
  if (s && overRevs(s, g)) { grind('OVER-REV'); return false; }
  const to = s === REV ? 0 : s; if (to !== g) { ctlShift(to - g); wanted = to; wantedUntil = performance.now() + 700; }
  lever = s; if (navigator.vibrate) navigator.vibrate(8); return true;
}
function dropKnob() { drag = null; aim = 0; knob.classList.remove('drag'); restKnob(); }
function dragKnob(e) {
  if (!drag || e.pointerId !== drag.id) return;
  const x = Math.max(22, Math.min(154, e.clientX + drag.dx)), dy = e.clientY + drag.dy - NEUTRAL_Y;
  if (Math.abs(dy) < 9) { drag.col = -1; drag.slot = 0; aim = 0; moveKnob(x, NEUTRAL_Y + dy, 0); return; }   // free along the neutral bar
  if (drag.col < 0) drag.col = Math.round((x - 22) / 44);
  const s = drag.col === 3 ? (dy > 0 ? REV : 0) : drag.col * 2 + (dy > 0 ? 2 : 1);
  if (!hasSlot(s)) { drag.col = -1; drag.slot = 0; aim = 0; moveKnob(x, NEUTRAL_Y, 0); return; }
  aim = s;
  if (Math.abs(dy) < 18) { drag.slot = 0; moveKnob(slotX(s), NEUTRAL_Y + dy, 0); return; }
  if (drag.slot === s) return;
  if (engage(s)) { drag.slot = s; restKnob(); } else dropKnob();   // the magnet takes it, or it is thrown back
}
for (const s of [1, 2, 3, 4, 5, 6, REV]) {
  const el = document.createElement('button'); el.className = 'slot'; el.slot_ = s; el.innerHTML = `<span>${slotName(s)}</span>`; el.setAttribute('aria-label', s === REV ? 'Reverse' : `Gear ${s}`);
  el.style.left = `${slotX(s) - 22}px`; el.style.top = `${slotY(s) - 22}px`; slots.push(el); gate.insertBefore(el, knob);
  el.addEventListener('click', (e) => { if (e.detail === 0) { engage(s); restKnob(); } });   // keyboard and screen readers
}
gate.addEventListener('pointerdown', (e) => {
  if (e.button || drag || !ex) return;
  e.preventDefault(); const r = gate.getBoundingClientRect(), x = e.clientX - r.left - 1, y = e.clientY - r.top - 1, seated = lever <= 6 || lever === REV ? lever : 0;
  const kx = seated ? slotX(seated) : NEUTRAL_X, ky = seated ? slotY(seated) : NEUTRAL_Y;
  if (Math.abs(x - kx) <= 22 && Math.abs(y - ky) <= (seated ? 22 : 16)) {
    try { gate.setPointerCapture(e.pointerId); } catch (_) {}
    drag = { id: e.pointerId, dx: kx - e.clientX, dy: ky - e.clientY, col: seated ? (kx - 22) / 44 : -1, slot: seated }; knob.classList.add('drag'); return;
  }
  const hit = slots.find((el) => Math.abs(x - slotX(el.slot_)) <= 22 && Math.abs(y - slotY(el.slot_)) <= 22);
  if (hit) { engage(hit.slot_); restKnob(); }
});
gate.addEventListener('pointermove', dragKnob);
gate.addEventListener('pointerup', (e) => { if (drag && e.pointerId === drag.id) { if (!drag.slot) engage(0); dropKnob(); } });   // let go in neutral: spring to the 3-4 plane
for (const t of ['pointercancel', 'lostpointercapture']) gate.addEventListener(t, (e) => { if (drag && e.pointerId === drag.id) dropKnob(); });
gate.addEventListener('mousedown', (e) => e.preventDefault());   // keep focus on a clutch held from the keyboard
gate.addEventListener('contextmenu', (e) => e.preventDefault()); momentaryReleases.push(dropKnob);
function shifterSync(g, rpm) {
  learnGear(g, rpm); if (gate.hidden) return;
  if (wantedUntil && (g === wanted || performance.now() >= wantedUntil)) wantedUntil = 0;
  if (!drag && !wantedUntil && g !== (lever === REV ? 0 : lever)) { lever = g; restKnob(); }
  if (performance.now() < warnUntil) return;
  for (const el of slots) { const off = !hasSlot(el.slot_); if (el.disabled !== off) el.disabled = off; }
  const from = gearNow(), to = aim && aim !== REV && aim !== from ? aim : from > 1 ? from - 1 : 0, need = to ? Math.round(gearRpmAt(to) / 100) * 100 : 0;
  hint.classList.toggle('bad', need > 0 && overRevs(to, from));
  setText(hint, need ? `${slotName(from)}\u2192${to} ${need} ${Math.abs(rpm - need) < 300 ? '=' : rpm < need ? '\u25b2' : '\u25bc'}` : lever === REV ? 'R' : '');
}
$('shifterBtn').addEventListener('click', () => {
  const open = gate.hidden; gate.hidden = hint.hidden = !open; $('gearRow').classList.toggle('open', open); $('shifterBtn').setAttribute('aria-expanded', String(open));
  if (open) { autoBefore = autoOn; setAuto(false); lever = ex ? gearNow() : 0; restKnob(); } else { dropKnob(); setAuto(autoBefore || autoOn); }
  panelHints();
});

function setAuto(on) { autoOn = on; els.autoBtn.classList.toggle('on', on); els.autoBtn.setAttribute('aria-pressed', String(on)); ctlSet('auto', on ? 1 : 0); }
function setTrac(on) { tracOn = on; els.tracBtn.classList.toggle('on', on); els.tracBtn.setAttribute('aria-pressed', String(on)); ctlSet('trac', on ? 1 : 0); }
els.autoBtn.addEventListener('click', () => setAuto(!autoOn));
els.tracBtn.addEventListener('click', () => setTrac(!tracOn));
function setCrackle(on) { crackleOn = on; els.crackleBtn.classList.toggle('on', on); els.crackleBtn.setAttribute('aria-pressed', String(on)); ctlSet('crackle', on ? 1 : 0); }
els.crackleBtn.addEventListener('click', () => setCrackle(!crackleOn));
function valveLabel() {
  const openNow = workletOk ? telem.valve : (ex && ex.fo_valve ? ex.fo_valve() : 1);
  putText(els.valveBtn, valveMode === 2 ? `VALVE AUTO${openNow ? ' · OPEN' : ' · SHUT'}` : valveMode === 1 ? 'VALVE OPEN' : 'VALVE SHUT');
  els.valveBtn.classList.toggle('on', valveMode !== 0); putAttr(els.valveBtn, 'aria-label', `Exhaust valve: ${valveMode === 2 ? `automatic, ${openNow ? 'open' : 'shut'}` : valveMode === 1 ? 'open' : 'shut'}`);
}
els.valveBtn.addEventListener('click', () => { valveMode = valveMode === 1 ? 0 : valveMode === 0 ? 2 : 1; ctlSet('valve', valveMode); valveLabel(); });
els.ignBtn.addEventListener('click', () => ctlIgnite());
function exhaustSync() {
  const name = EXHAUSTS[exhaustKit - 1], on = !!street.exhaust; els.exhaustBtn.classList.toggle('on', on); els.exhaustBtn.setAttribute('aria-pressed', String(on));
  els.exhaustSetup.textContent = name; els.exhaustSetup.setAttribute('aria-label', `Exhaust kit: ${name.toLowerCase()}`);
}
function setExhaust(on) { street.exhaust = on ? exhaustKit : 0; ctlStreet(KEYS.exhaust, street.exhaust); exhaustSync(); }
els.exhaustBtn.addEventListener('click', () => setExhaust(!street.exhaust));
els.exhaustSetup.addEventListener('click', () => { exhaustKit = exhaustKit % EXHAUSTS.length + 1; setExhaust(street.exhaust); });
function streetToggle(k, el) { street[k] = street[k] ? 0 : 1; ctlStreet(KEYS[k], street[k]); el.classList.toggle('on', !!street[k]); el.setAttribute('aria-pressed', String(!!street[k])); }
function launchChange(d) { street.launch = Math.max(1500, Math.min(redline * 0.95, street.launch + d)); ctlStreet(KEYS.launch, street.launch); els.launchValue.textContent = `${Math.round(street.launch)} RPM`; els.twoStepBtn.textContent = `TWO-STEP ${Math.round(street.launch)}`; }
els.twoStepBtn.addEventListener('click', () => streetToggle('two', els.twoStepBtn));
els.launchDown.addEventListener('click', () => launchChange(-100)); els.launchUp.addEventListener('click', () => launchChange(100));
function rollChange(d) { street.rollRpm = Math.max(1500, Math.min(redline * 0.95, street.rollRpm + d)); ctlStreet(KEYS.rollRpm, street.rollRpm); els.rollRpmValue.textContent = `${Math.round(street.rollRpm)} RPM`; }
els.rollRpmDown.addEventListener('click', () => rollChange(-100)); els.rollRpmUp.addEventListener('click', () => rollChange(100));
els.streetBtn.addEventListener('click', () => setHighway(false));
els.streetBtn.addEventListener('click', () => setPanel(els.streetBtn, els.streetPanel, els.streetPanel.hidden));
els.tuneBtn.addEventListener('click', () => setHighway(false));
els.tuneBtn.addEventListener('click', () => { setPanel(els.tuneBtn, els.tunePanel, els.tunePanel.hidden); if (!els.tunePanel.hidden && tunePage) tunePage.tick(telem); });
for (const [k, el] of [['als', els.alsBtn], ['rollAls', els.rollAlsBtn], ['brakeBoost', els.brakeBoostBtn], ['transbrake', els.transbrakeBtn], ['gearBoost', els.gearBoostBtn], ['window', els.windowBtn], ['chute', els.chuteBtn], ['nosArm', els.nosArmBtn], ['misfire', els.misfireBtn]]) el.addEventListener('click', () => streetToggle(k, el));
function momentary(el, k) {
  const held = new Set();
  const press = (e) => { if (e.button !== undefined && e.button !== 0) return; e.preventDefault(); try { el.setPointerCapture(e.pointerId); } catch (_) {} held.add(e.pointerId); street[k] = 1; ctlStreet(KEYS[k], 1); el.classList.add('on'); el.setAttribute('aria-pressed', 'true'); };
  const release = (e) => { if (!held.delete(e.pointerId) || held.size) return; street[k] = 0; ctlStreet(KEYS[k], 0); el.classList.remove('on'); el.setAttribute('aria-pressed', 'false'); };
  const clear = () => { held.clear(); street[k] = 0; ctlStreet(KEYS[k], 0); el.classList.remove('on'); el.setAttribute('aria-pressed', 'false'); };
  el.addEventListener('pointerdown', press); for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(type, release);
  el.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); press({ pointerId: -1, preventDefault() {} }); } });
  el.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); release({ pointerId: -1 }); } });
  el.addEventListener('click', (e) => { if (e.detail === 0) { press({ pointerId: -2, preventDefault() {} }); setTimeout(() => release({ pointerId: -2 }), 250); } });
  el.addEventListener('contextmenu', (e) => e.preventDefault()); momentaryReleases.push(clear);
}
momentary(els.nosSprayBtn, 'nosSpray'); momentary(els.nosPurgeBtn, 'nosPurge'); momentary(els.cornerBtn, 'corner');
els.nosRefillBtn.addEventListener('click', () => ctlStreet(KEYS.refill, 1));
els.tireBtn.addEventListener('click', () => { street.tire = (street.tire + 1) % TIRES.length; ctlStreet(KEYS.tire, street.tire); els.tireBtn.textContent = `TIRES: ${TIRES[street.tire]}`; });
els.surfaceBtn.addEventListener('click', () => { street.surface = (street.surface + 1) % SURFACES.length; ctlStreet(KEYS.surface, street.surface); els.surfaceBtn.textContent = `SURFACE: ${SURFACES[street.surface]}`; });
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

function pickerList() {
  const q = pickerSearch.trim().toLowerCase(), cars = () => names.map((name, i) => ({ name, i, idx: i })), street = () => builds.map((name, i) => ({ name, i, idx: -i - 1 }));
  return (pickerFaves ? [...cars(), ...street()].filter(({ idx }) => faves.has(garage.carKey(idx, names, builds))) : pickerBuilds ? street() : cars()).filter(({ name, i, idx }) =>
    (!pickerRival || (idx !== currentIdx && ex.fo_raceable(idx))) && (pickerFaves || !pickerBuilds || pickerFilter < 0 || buildInfo[i].category === pickerFilter) && (!q || name.toLowerCase().includes(q)));
}
function pageCount() { return Math.max(1, Math.ceil(pickerList().length / PAGE)); }
function showPicker(forRival = false) {
  if (!ex || (forRival ? !race || race.phase !== 'setup' : raceBusy())) return;
  pickerRival = forRival; pickerBuilds = forRival || currentIdx < 0; pickerFilter = -1; pickerFaves = false; pickerSearch = ''; els.pickerSearch.value = '';
  pickerPage = forRival ? 0 : Math.floor((currentIdx < 0 ? -currentIdx - 1 : currentIdx) / PAGE);
  renderPicker(); els.picker.hidden = false; (forRival ? els.raceRival : els.engineBtn).setAttribute('aria-expanded', 'true');
  const selected = els.pickerGrid.querySelector('.sel') || els.pickerGrid.querySelector('.carbtn') || els.pickerSearch; selected.focus({ preventScroll: true });
}
function openPicker() { showPicker(); }
function openRivalPicker() { showPicker(true); }
function closePicker() {
  if (els.picker.hidden) return; const wasRival = pickerRival; els.picker.hidden = true; pickerRival = false;
  (wasRival ? els.raceRival : els.engineBtn).setAttribute('aria-expanded', 'false');
  (wasRival && !els.raceRival.hidden ? els.raceRival : els.engineBtn).focus({ preventScroll: true });
}
document.addEventListener('keydown', (e) => {
  if (els.picker.hidden) return;
  if (e.key === 'Escape') { e.preventDefault(); closePicker(); }
  if (e.key === 'Tab') {
    const focus = [...els.picker.querySelectorAll('button:not(:disabled), input:not(:disabled)')].filter((el) => !el.hidden && el.getClientRects().length), first = focus[0], last = focus[focus.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
});
function renderPicker() {
  const grid = els.pickerGrid; grid.innerHTML = '';
  const list = pickerList(), count = pageCount(); pickerPage = Math.max(0, Math.min(pickerPage, count - 1)); const start = pickerPage * PAGE;
  list.slice(start, start + PAGE).forEach(({ name, i, idx }) => {
    const b = document.createElement('button'), selected = idx === (pickerRival ? race?.aiIdx : currentIdx);
    b.className = 'carbtn' + (selected ? ' sel' : ''); b.setAttribute('aria-pressed', String(selected)); b.setAttribute('aria-label', name); b.dataset.index = String(idx);
    const title = document.createElement('span'); title.className = 'car-name'; title.textContent = `${faves.has(garage.carKey(idx, names, builds)) ? '★ ' : ''}${i + 1}. ${name}`; b.appendChild(title);
    if (idx < 0) { const info = buildInfo[i], meta = document.createElement('span'); meta.className = 'car-meta'; meta.textContent = `${BUILD_CATEGORIES[info.category] || ''} · ${BUILD_TIERS[info.tier] || ''} · ${DRIVES[info.drive] || ''}`; b.appendChild(meta); b.title = `${name} · ${info.mass} kg · ${DRIVES[info.drive]}`; }
    b.addEventListener('click', () => { if (pickerRival) { customRival = idx; race.aiIdx = idx; raceMatchup(); } else selectEngine(idx); closePicker(); });
    grid.appendChild(b);
  });
  if (!list.length) { const empty = document.createElement('p'); empty.className = 'picker-empty'; empty.textContent = pickerFaves && !pickerSearch ? 'No favourites yet. Pick a car, then tap ☆ FAVE.' : 'No matches. Try another name or category.'; grid.appendChild(empty); }
  els.pickerTitle.textContent = pickerRival ? 'PICK A RIVAL' : pickerFaves ? 'FAVOURITES' : pickerBuilds ? 'STREET BUILDS' : 'ENGINES'; els.buildToggle.textContent = pickerBuilds ? `${names.length} ENGINES` : 'STREET BUILDS'; els.buildToggle.setAttribute('aria-pressed', String(pickerBuilds));
  els.pickerFilters.hidden = !pickerBuilds || pickerFaves; els.pickerRandom.textContent = pickerRival ? 'RANDOM RIVAL' : 'RANDOM CAR'; els.pickerFaves.classList.toggle('on', pickerFaves); els.pickerFaves.setAttribute('aria-pressed', String(pickerFaves));
  for (const b of els.pickerFilters.querySelectorAll('[data-category]')) { const on = Number(b.dataset.category) === pickerFilter; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }
  els.pageInfo.textContent = `${pickerPage + 1} / ${count} · ${list.length}`; $('pagePrev').disabled = pickerPage === 0; $('pageNext').disabled = pickerPage === count - 1;
}
els.buildToggle.addEventListener('click', () => { pickerBuilds = !pickerBuilds; pickerFaves = false; pickerFilter = -1; pickerPage = 0; renderPicker(); });
els.pickerSearch.addEventListener('input', () => { pickerSearch = els.pickerSearch.value; pickerPage = 0; renderPicker(); });
for (const b of els.pickerFilters.querySelectorAll('[data-category]')) b.addEventListener('click', () => { pickerFilter = Number(b.dataset.category); pickerPage = 0; renderPicker(); });
els.pickerFaves.addEventListener('click', () => { pickerFaves = !pickerFaves; pickerPage = 0; renderPicker(); });
els.pickerRandom.addEventListener('click', () => {
  if (!pickerRival) { const list = pickerList().filter(({ idx }) => idx !== currentIdx); if (list.length) { selectEngine(list[Math.floor(Math.random() * list.length)].idx); closePicker(); } return; }
  if (!race) return; customRival = null; race.aiIdx = pickRival(); raceMatchup(); closePicker();
});
els.prevEng.addEventListener('click', () => stepEngine(-1));
els.nextEng.addEventListener('click', () => stepEngine(1));
els.startBtn.addEventListener('click', () => { if (ex && !actx) startAudio().catch((e) => { console.error('Audio start failed:', e.stack || e.message); recordStatus('Audio start failed'); }); });
document.querySelectorAll('[data-close-panel]').forEach((b) => b.addEventListener('click', () => { if (b.dataset.closePanel === 'road') setHighway(false); else if (b.dataset.closePanel === 'race') raceExit(); else if (b.dataset.closePanel === 'street') setPanel(els.streetBtn, els.streetPanel, false); else if (b.dataset.closePanel === 'tune') setPanel(els.tuneBtn, els.tunePanel, false); else setPanel(els.audioBtn, els.audioPanel, false); }));

// --- garage: favourites, sharing, rev show and what is remembered ------------
function faveSync() { const on = faves.has(garage.carKey(currentIdx, names, builds)); putText(els.faveBtn, on ? '★ FAVE' : '☆ FAVE'); els.faveBtn.classList.toggle('on', on); els.faveBtn.setAttribute('aria-pressed', String(on)); }
els.faveBtn.addEventListener('click', () => { if (!ex) return; const k = garage.carKey(currentIdx, names, builds); if (!faves.delete(k)) faves.add(k); garage.save('faves', [...faves]); faveSync(); });
els.shareBtn.addEventListener('click', async () => {
  if (!ex) return; const url = `${location.origin}${location.pathname}#${garage.carKey(currentIdx, names, builds)}`; let text = 'LINK COPIED';
  try { if (navigator.share && mobileLayout.matches) { await navigator.share({ title: `Firing Order: ${raceName(currentIdx, names, builds)}`, url }); text = 'SHARED'; } else await navigator.clipboard.writeText(url); }
  catch (e) { if (e && e.name === 'AbortError') return; text = 'NO SHARING'; }
  els.shareBtn.textContent = text; setTimeout(() => { els.shareBtn.textContent = 'SHARE CAR'; }, 1500);
});
window.addEventListener('hashchange', () => { const i = ex ? garage.carIndex(location.hash, names, builds) : null; if (i === null || raceBusy()) return; selectEngine(i); history.replaceState(null, '', location.pathname + location.search); });
function stopShow() { if (!show) return; show.timers.forEach(clearTimeout); show = null; els.revShowBtn.classList.remove('on'); els.revShowBtn.setAttribute('aria-pressed', 'false'); sendPedals(); }
els.revShowBtn.addEventListener('click', async () => {   // clutch in, so the car stays put; any pedal takes over
  if (show) { stopShow(); return; } if (!ex || raceBusy()) return;
  if (!actx) { await startAudio(); if (show || !actx) return; }
  if ((workletOk ? telem.running : ex.fo_running()) === 0) ctlIgnite();   // not reported yet = just started
  show = { gas: 0, timers: [] }; els.revShowBtn.classList.add('on'); els.revShowBtn.setAttribute('aria-pressed', 'true');
  show.timers = garage.REV_SHOW.map(([at, gas]) => setTimeout(() => { if (!show) return; if (gas === null) stopShow(); else { show.gas = gas; sendPedals(); } }, at * 1000 + 300));
});
function saveSettings() { clearTimeout(saveTimer); saveTimer = null; if (ex) garage.save('settings', { car: garage.carKey(currentIdx, names, builds), volume: Number(els.vol.value), traction: tracOn, crackle: crackleOn, valve: valveMode, exhaust: exhaustKit, mic, space, wet, layers: layerGains, rival: rivalLevel }); }
function saveSoon() { clearTimeout(saveTimer); saveTimer = setTimeout(saveSettings, 400); }
function restoreSettings() {
  const s = garage.cleanSettings(garage.load('settings', {}), { mics: [...document.querySelectorAll('[data-mic]')].map((b) => b.dataset.mic), spaces: [...document.querySelectorAll('[data-space]')].map((b) => b.dataset.space), layers: Object.keys(LAYER_DEFAULTS), rivals: RIVAL_LEVELS });
  if (s.volume !== undefined) els.vol.value = s.volume; if (s.traction !== undefined) setTrac(s.traction); if (s.crackle !== undefined) setCrackle(s.crackle); if (s.valve !== undefined) { valveMode = s.valve; valveLabel(); }
  if (s.exhaust) { exhaustKit = s.exhaust; exhaustSync(); }   // the kit is remembered, but starts switched off
  if (s.mic) setMic(s.mic); if (s.space) setSpace(s.space); if (s.wet !== undefined) setWet(s.wet); if (s.rival !== undefined) rivalLevel = s.rival; Object.assign(layerGains, s.layers); layerLabels(); return s;
}
for (const type of ['click', 'input']) document.addEventListener(type, saveSoon);
window.addEventListener('pagehide', () => { if (saveTimer) saveSettings(); });

// No keyboard controls: this is a touch-first UI and every function has a button
// (pedals, shift, ignition and the gear/traction/crackle toggles above).

// --- head-to-head race ------------------------------------------------------
const raceLamps = [...document.querySelectorAll('#raceLights .lamp')];
function raceBusy() { return race && (race.phase === 'staging' || race.phase === 'run'); }
function setLamps(n, cls) {
  raceLamps.forEach((el, i) => { el.classList.toggle('red', cls === 'red' && i === 3); el.classList.toggle('on', cls === 'red' ? i === 3 : (cls === 'green' ? i === 3 : (i <= n && i < 3))); });
}
function pickRival() {
  if (customRival !== null && customRival !== currentIdx && ex.fo_raceable(customRival)) return customRival;
  if (ladder > 0) { const i = ladderRival(ladder - 1, currentIdx); if (ex.fo_raceable(i)) return i; }
  const useBuilds = builds.length && Math.random() >= 0.55, list = useBuilds ? builds : names;
  for (let t = 0; t < 200; ++t) { const n = Math.floor(Math.random() * list.length), i = useBuilds ? -n - 1 : n; if (i !== currentIdx && ex.fo_raceable(i)) return i; }
  for (let i = 0; i < names.length; i++) if (i !== currentIdx && ex.fo_raceable(i)) return i;
  return 0;
}
function raceMatchup() {
  if (!race) return;
  els.racePanel.dataset.ai = String(race.aiIdx); els.racePanel.dataset.ladder = String(ladder);
  const round = ladder && customRival === null ? ` · CALL OUT ${(ladder - 1) % LADDER.length + 1}/${LADDER.length}` : '';
  els.raceRival.textContent = round ? `RIVAL ${((ladder - 1) % LADDER.length) + 1}/${LADDER.length}` : 'RIVAL'; els.raceRival.title = `Choose a rival${round}`; els.raceRival.setAttribute('aria-label', `Choose rival: ${raceName(race.aiIdx, names, builds)}`);
  els.raceInfo.textContent = race.mode === 'burnout' ? 'BURNOUT — heat the tires, then lift to save.' : `You: ${raceName(currentIdx, names, builds)}  vs  ${raceName(race.aiIdx, names, builds)} — ${MODES[race.mode]}${round}`;
}
function raceShowBtns(go, again, nw, dists) {
  els.raceGo.hidden = !go; els.raceAgain.hidden = !again; els.raceNew.hidden = !nw; els.raceChute.hidden = !race || race.phase !== 'done'; els.raceShutdown.hidden = !race || race.phase !== 'done'; els.raceStage.hidden = !race || !isStanding(race.mode) || race.phase !== 'staging'; els.raceHonk.hidden = !race || isStanding(race.mode) || race.mode === 'burnout' || race.phase !== 'staging';
  els.raceRival.hidden = !race || race.phase !== 'setup' || race.mode === 'burnout'; els.raceProgress.hidden = !race || race.phase === 'setup' || race.mode === 'burnout';
  document.querySelectorAll('.rdist').forEach(b => b.hidden = !dists || raceRule(raceMode).type !== 'distance');
  document.querySelectorAll('.rmode').forEach(b => b.hidden = !dists); panelHints();
}
function raceHud() {
  setData(els.racePanel, 'phase', race ? race.phase : ''); setData(els.racePanel, 'honks', race ? race.honks : 0);
  setData(els.racePanel, 'timer', race ? race.timer || 0 : 0); setData(els.racePanel, 'timerA', race ? race.timerA || 0 : 0); setData(els.racePanel, 'winner', race?.winner || '');
}
function raceSetup() {
  setHighway(false);
  race = new StreetRace({ mode: raceMode, dist: raceDistance, now: performance.now() / 1000, level: ladder }); race.aiIdx = pickRival();
  setPanel(els.raceBtn, els.racePanel, true); els.racePanel.dataset.mode = raceMode; raceHud(); setLamps(-1); els.preBeam.classList.remove('on'); els.stageBeam.classList.remove('on'); els.raceSplits.textContent = ''; raceLive('');
  raceShowBtns(true, false, false, true); raceMatchup();
}
function raceExit() {
  if (workletOk) { ctl({ t: 'raceStop' }); ctl({ t: 'drag', v: 1 }); } else if (ex) { ex.fo_race_stop(); ex.fo_set_drag(1); }
  forceBrake = false; race = null; if (graph) graph.setRival(0); els.audioStatus.dataset.rivalState = 'OFF'; street.burnout = 0; street.chute = 0; ctlStreet(KEYS.burnout, 0); ctlStreet(KEYS.chute, 0); els.chuteBtn.classList.remove('on'); els.chuteBtn.setAttribute('aria-pressed', 'false'); els.raceChute.classList.remove('on'); els.raceChute.setAttribute('aria-pressed', 'false'); sendPedals();
  setPanel(els.raceBtn, els.racePanel, false); raceHud(); raceLive('');
}
function raceBegin() {
  if (!ex) return; if (!actx) { els.raceInfo.textContent = 'Tap ▶ Start sound first, then START RACE'; raceLive(els.raceInfo.textContent); return; }
  const ai = race.aiIdx, mode = race.mode, dist = race.dist; race = new StreetRace({ mode, dist, now: performance.now() / 1000, level: ladder }); race.aiIdx = ai;
  selectEngine(currentIdx, true); street.burnout = mode === 'burnout' ? 1 : 0; ctlStreet(KEYS.burnout, street.burnout); street.chute = 0; ctlStreet(KEYS.chute, 0); els.chuteBtn.classList.remove('on'); els.chuteBtn.setAttribute('aria-pressed', 'false'); els.raceChute.classList.remove('on'); els.raceChute.setAttribute('aria-pressed', 'false');
  if (mode !== 'burnout') { if (workletOk) { ctl({ t: 'raceStart', i: race.aiIdx, tune: tunePage ? tunePage.rival(race.aiIdx) : {} }); ctlShift(1); } else { ex.fo_race_start(race.aiIdx); if (tunePage) for (const [k, v] of Object.entries(tunePage.rival(race.aiIdx))) ex.fo_ai_tune_set(k, v); if (ex.fo_gear() === 0) ex.fo_shift(1); if (ex.fo_rpm() < 60) ex.fo_ignite(); } els.audioStatus.dataset.rivalState = 'SYNTH ONLY'; }
  else { if (workletOk) ctl({ t: 'raceStop' }); else ex.fo_race_stop(); els.audioStatus.dataset.rivalState = 'OFF'; ctlShift(1); }
  race.start(performance.now() / 1000); raceHud(); forceBrake = isStanding(mode); sendPedals(); setLamps(-1); els.preBeam.classList.remove('on'); els.stageBeam.classList.remove('on'); els.raceSplits.textContent = ''; raceProgress();
  raceShowBtns(false, false, false, false);
  els.raceInfo.textContent = isStanding(mode) ? 'Hold BRAKE + floor the GAS… release BRAKE at green!' : mode === 'burnout' ? 'Hold BRAKE + GAS — heat builds, tires spin; lift to save.' : 'Auto-roll to speed; three honks, then GO!'; raceLive(els.raceInfo.textContent);
}
function raceFalseStart() { forceBrake = true; sendPedals(); ctlAiPedals(0, 1, 0); setLamps(3, 'red'); ctlBeep(220, 0.35); els.raceInfo.textContent = 'FALSE START — BRAKE comes off only at green. Again?'; raceLive(els.raceInfo.textContent); raceShowBtns(false, true, true, false); }
function raceTime(value, timeout) { return timeout ? 'DNF' : `${value.toFixed(2)} s`; }
function raceFinish() {
  forceBrake = false; const win = race.winner === 'player', draw = race.winner === 'draw'; ctlAiPedals(0.2, 0, 0); ctlBeep(win ? 659 : 440, 0.18); ctlThump(0.3); setTimeout(() => ex && ctlBeep(win ? 880 : 330, 0.24), 160);
  const photo = !draw && Math.abs(race.etP - race.etA) < 0.1 ? ' · PHOTO FINISH' : '', outcome = draw ? 'DRAW' : win ? 'YOU WIN' : 'RIVAL WINS';
  const trap = race.trap ? ` · trap ${(race.trap / 1.609344).toFixed(1)} mph` : '';
  els.raceInfo.textContent = isTimed(race.mode) ? `${MODES[race.mode]} — ${outcome} · you ${raceTime(race.etP, race.timedOutP)} · rival ${raceTime(race.etA, race.timedOutA)}${photo}` : `${outcome} — you ${race.etP.toFixed(2)} s · rival ${race.etA.toFixed(2)} s · reaction ${race.reactP.toFixed(2)} s${trap}${photo}`;
  if (!race.timedOutP) { const b = garage.noteBest(bests, garage.bestKey(garage.carKey(currentIdx, names, builds), race.mode, race.dist), race.etP); els.raceInfo.textContent += b.isNew ? ' · NEW BEST' : ` · best ${b.best.toFixed(2)} s`; if (b.isNew) garage.save('bests', bests); }
  els.raceSplits.textContent = formatSplits(race.splits); raceLive(els.raceInfo.textContent); raceProgress(); raceShowBtns(false, true, true, false);
}
function raceProgress() {
  if (!race) return;
  const p = race.progress();
  for (const [bar, label, value] of [[els.racePlayerBar, els.racePlayerProgress, p.player], [els.raceAiBar, els.raceAiProgress, p.rival]]) { const percent = Math.round(value * 100), text = `${percent}%`; if (label.textContent === text && bar.style.transform) continue; bar.style.transform = `scaleX(${percent / 100})`; bar.parentElement.setAttribute('aria-valuenow', String(percent)); label.textContent = text; }
}
function raceEvents() {
  for (const e of race.events.splice(0)) {
    if (e.type === 'pre') els.preBeam.classList.add('on'); if (e.type === 'stage') els.stageBeam.classList.add('on');
    if (e.type === 'amber') { ctlBeep(440, 0.15); ctlThump(0.22); setLamps(e.value - 1); }
    if (e.type === 'green') { ctlBeep(880, 0.4); ctlThump(0.42); setLamps(3, 'green'); }
    if (e.type === 'go') { forceBrake = false; sendPedals(); els.raceInfo.textContent = 'GO!'; raceLive('GO!'); raceShowBtns(false, false, false, false); }
    if (e.type === 'foul') raceFalseStart(); if (e.type === 'finish') raceFinish();
    if (e.type === 'honk') { ctlBeep(180 + e.value * 20, 0.22); ctlThump(0.12); els.raceInfo.textContent = `HONK ${e.value}/3`; raceLive(els.raceInfo.textContent); }
    if (e.type === 'timer' && e.value === 'end') { raceLive(`You ${race.timer.toFixed(2)} seconds; rival still running`); }
    if (e.type === 'rival') { els.raceInfo.textContent = `RIVAL ${e.value}`; raceLive(els.raceInfo.textContent); race.rivalTextUntil = performance.now() / 1000 + 1.4; }
    raceHud();
  }
}
function raceTick() {
  if (!race || !ex || race.phase === 'setup') return;
  if (race.phase === 'done' || race.phase === 'false') { if (race.events.length) raceEvents(); return; }
  const now = performance.now() / 1000, t = workletOk ? telem : telemetry(ex, race.gap || 0), rival = { kmh: aiKmhNow(), rpm: aiRpmNow(), gear: aiGearNow(), gears: aiGearsNow(), redline: aiRedlineNow() };
  race.tick(now, t, rival, { gas: pedals.gas, brake: pedals.brake }); raceEvents(); raceProgress();
  if (race.phase === 'staging' && !isStanding(race.mode) && race.mode !== 'burnout') {
    const target = raceTarget(race.mode), auto = race.rollPedals(t.kmh || 0, pedals.gas, pedals.brake);
    if (auto) { if (workletOk) ctl({ t: 'pedals', g: auto.gas, b: auto.brake, c: 0 }); else ex.fo_pedals(auto.gas, auto.brake, 0); }
    const ai = rival.kmh || 0; ctlAiPedals(Math.max(0, Math.min(1, (target - ai) / 10)), ai > target + 2 ? Math.min(1, (ai - target) / 8) : 0, 0);
    if (rival.gear > 0 && rival.gear < rival.gears && rival.rpm > rival.redline * 0.93) ctlAiShift(1);
  } else if (race.phase === 'staging' && isStanding(race.mode)) { const a = race.rival(now - race.t0, rival.rpm, rival.redline, rival.gear, rival.gears); ctlAiPedals(a.gas, a.brake, 0); }
  if (race.phase === 'run' && race.mode !== 'burnout') {
    const action = race.rival(now - race.greenAt, rival.rpm, rival.redline, rival.gear, rival.gears); ctlAiPedals(action.gas, action.brake, 0); if (action.shift) ctlAiShift(action.shift);
    const gap = race.gap || 0; if (workletOk) ctl({ t: 'gap', v: gap }); else { ex.fo_race_gap(gap); if (fallbackRenderer) fallbackRenderer.setGap(gap); } if (graph) graph.setRival(gap);
    const pDraft = gap > 1.5 && gap < 20 && (t.kmh || 0) > 70, aDraft = gap < -1.5 && gap > -20 && (rival.kmh || 0) > 70;
    if (workletOk) { ctl({ t: 'drag', v: pDraft ? 0.8 : 1 }); ctl({ t: 'aiDrag', v: aDraft ? 0.8 : 1 }); } else { ex.fo_set_drag(pDraft ? 0.8 : 1); ex.fo_ai_set_drag(aDraft ? 0.8 : 1); }
    if (race.pDraft && !pDraft && (t.kmh || 0) > 70 && gap < 2) ctlWhoosh(); if (race.aDraft && !aDraft && (rival.kmh || 0) > 70 && gap > -2) ctlWhoosh(); race.pDraft = pDraft; race.aDraft = aDraft;
    if (!isTimed(race.mode) && (!race.rivalTextUntil || now > race.rivalTextUntil)) els.raceInfo.textContent = `${gap > 0 ? '▼ rival ahead' : '▲ you ahead'} ${Math.abs(gap).toFixed(0)} m · ${(now - race.greenAt).toFixed(2)} s${pDraft ? ' · SLIPSTREAM' : ''}`;
    if (isTimed(race.mode)) {
      const unit = race.mode === 'sprint200' ? 'km/h' : 'mph', speed = race.mode === 'sprint200' ? t.kmh || 0 : (t.kmh || 0) / 1.609344;
      const player = race.timerStart !== null ? raceTime(race.timer, race.timedOutP) : 'WAIT', ai = race.timerStartA !== null ? raceTime(race.timerA, race.timedOutA) : 'WAIT';
      els.raceInfo.textContent = `${MODES[race.mode]} · you ${player} · rival ${ai} · ${Math.round(speed)} ${unit}`;
    }
    putText(els.raceSplits, formatSplits(race.splits));
  } else if (race.phase === 'run' && race.mode === 'burnout') { els.raceInfo.textContent = `BURNOUT · ${Math.round((t.heat || 0) * 100)}% heat · ${Math.round((t.smoke || 0) * 100)}% smoke · ${Math.round((t.slip || 0) * 100)}% slip`; }
}
els.raceBtn.addEventListener('click', () => { if (!ex) return; if (race) raceExit(); else raceSetup(); });
document.querySelectorAll('.rdist').forEach(b => b.addEventListener('click', () => { if (!race || race.phase !== 'setup') return; raceDistance = parseFloat(b.dataset.dist); race.dist = raceDistance; document.querySelectorAll('.rdist').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', String(x === b)); }); }));
document.querySelectorAll('.rmode').forEach(b => b.addEventListener('click', () => { if (!race || race.phase !== 'setup') return; raceMode = b.dataset.mode; race.mode = raceMode; els.racePanel.dataset.mode = raceMode; document.querySelectorAll('.rmode').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', String(x === b)); }); raceShowBtns(true, false, false, true); raceMatchup(); }));
els.raceRival.addEventListener('click', openRivalPicker);
els.raceGo.addEventListener('click', () => { if (race && race.phase === 'setup') raceBegin(); });
els.raceAgain.addEventListener('click', () => { if (race) raceBegin(); });
els.raceNew.addEventListener('click', () => { if (race) { customRival = null; ladder++; race.aiIdx = pickRival(); raceBegin(); } });
els.raceStage.addEventListener('click', () => { if (race && race.phase === 'staging') { race.stage(); raceEvents(); } });
els.raceHonk.addEventListener('click', () => { if (race && race.phase === 'staging') { race.honk(performance.now() / 1000); raceEvents(); } });
els.raceChute.addEventListener('click', () => { if (race && race.phase === 'done') { street.chute = street.chute ? 0 : 1; ctlStreet(KEYS.chute, street.chute); els.raceChute.classList.toggle('on', !!street.chute); els.raceChute.setAttribute('aria-pressed', String(!!street.chute)); els.chuteBtn.classList.toggle('on', !!street.chute); els.chuteBtn.setAttribute('aria-pressed', String(!!street.chute)); } });
els.raceShutdown.addEventListener('click', () => { if (race && race.phase === 'done' && !race.shutdown) { race.shutdown = true; street.chute = 1; ctlStreet(KEYS.chute, 1); els.raceChute.classList.add('on'); els.raceChute.setAttribute('aria-pressed', 'true'); els.chuteBtn.classList.add('on'); els.chuteBtn.setAttribute('aria-pressed', 'true'); forceBrake = true; sendPedals(); ctlAiPedals(0, 1, 0); if (workletOk ? telem.running : ex.fo_running()) ctlIgnite(); els.raceInfo.textContent = 'SHUTDOWN — parachute + brakes'; raceLive(els.raceInfo.textContent); } });
els.raceExit.addEventListener('click', raceExit);

// --- audio positions, spaces and component diagnostics ---------------------
function audioStatus(s) {
  els.audioStatus.textContent = s; els.audioStatus.dataset.state = s;
  els.audioStatus.dataset.playerSynth = '1'; els.audioStatus.dataset.rivalSynth = '1';
  els.audioStatus.dataset.playerFit = 'synth'; els.audioStatus.dataset.rivalFit = 'synth';
  els.audioStatus.dataset.playerPack = ''; els.audioStatus.dataset.rivalPack = ''; els.audioStatus.dataset.rivalState = 'OFF';
}
function audioTick() {
  if (!actx) return;
  const t = workletOk ? telem : telemetry(ex, race ? race.gap || 0 : 0), lift = liftTracker.update(t, 0.033).lift;
  setData(els.audioStatus, 'lift', lift.toFixed(3));
  const rt = { rpm: t.aiRpm || 0, throttle: t.aiThrottle || 0, idle: t.aiIdle || 800, redline: t.aiRedline || 6500, running: !!t.raceActive && !!(t.aiRunning || t.aiRpm > 0) };
  setData(els.audioStatus, 'rivalLift', rivalLiftTracker.update(rt, 0.033).lift.toFixed(3));
}
function setMic(v) {
  mic = v; if (graph) graph.setMic(v); ctlSet('mic', v);
  document.querySelectorAll('[data-mic]').forEach((b) => { b.classList.toggle('on', b.dataset.mic === v); b.setAttribute('aria-pressed', String(b.dataset.mic === v)); });
}
function setSpace(v) {
  space = v; if (graph) graph.setSpace(v);
  document.querySelectorAll('[data-space]').forEach((b) => { b.classList.toggle('on', b.dataset.space === v); b.setAttribute('aria-pressed', String(b.dataset.space === v)); });
}
function setWet(v) { wet = Math.max(0, Math.min(1, v)); if (graph) graph.setWet(wet); els.wetValue.textContent = `${Math.round(wet * 100)}%`; }
function layerLabels() {
  document.querySelectorAll('[data-layer]').forEach((b) => { const rival = b.dataset.layer === 'rival', v = rival ? rivalLevel : layerGains[b.dataset.layer]; b.textContent = `${b.dataset.label} ${Math.round(v * 100)}%`; b.classList.toggle('on', v > 0); if (rival) b.setAttribute('aria-pressed', String(v > 0)); });
}
function setLayer(k) {
  if (k === 'rival') {
    const at = RIVAL_LEVELS.indexOf(rivalLevel); rivalLevel = RIVAL_LEVELS[(at + 1) % RIVAL_LEVELS.length];
    layerLabels(); if (graph) graph.setRivalLevel(rivalLevel); return;
  }
  const levels = [1, 0.5, 0], at = levels.indexOf(layerGains[k]); layerGains[k] = levels[(at + 1) % levels.length];
  layerLabels(); ctlSet('layers', layerGains);
}
els.audioBtn.addEventListener('click', () => setHighway(false));
els.audioBtn.addEventListener('click', () => setPanel(els.audioBtn, els.audioPanel, els.audioPanel.hidden));
document.querySelectorAll('[data-mic]').forEach((b) => b.addEventListener('click', () => setMic(b.dataset.mic)));
document.querySelectorAll('[data-space]').forEach((b) => b.addEventListener('click', () => setSpace(b.dataset.space)));
document.querySelectorAll('[data-layer]').forEach((b) => b.addEventListener('click', () => setLayer(b.dataset.layer)));
els.wetDown.addEventListener('click', () => setWet(wet - 0.1)); els.wetUp.addEventListener('click', () => setWet(wet + 0.1));

function download(blob, name) {
  const url = URL.createObjectURL(blob), a = document.createElement('a'); a.href = url; a.download = name; a.hidden = true; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000);
}
function recordChunk(l, r) {
  if (!recording && !recordPending) return;
  recordChunks.push([l, r]); recordFrames += l.length;
  if (recordFrames >= actx.sampleRate * 60) stopRecord();
}
function finishRecord() {
  if (!recordPending) return; recordPending = false; clearTimeout(recordStopTimer); els.recordBtn.disabled = false; els.recordBtn.textContent = 'RECORD WAV';
  if (recordFrames) { download(wavBlob(recordChunks, actx.sampleRate), `firing-order-${recordName.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.wav`); recordStatus(`Saved ${recordFrames / actx.sampleRate < 1 ? (recordFrames / actx.sampleRate).toFixed(2) : (recordFrames / actx.sampleRate).toFixed(1)} s WAV`); }
  else recordStatus('No audio captured');
  recordChunks = []; recordFrames = 0;
}
function stopRecord() {
  if (!recording) return; recording = false; recordPending = true; clearTimeout(recordTimer); els.recordBtn.classList.remove('on'); els.recordBtn.setAttribute('aria-pressed', 'false'); els.recordBtn.textContent = 'SAVING…'; els.recordBtn.disabled = true;
  recordStopTimer = setTimeout(finishRecord, workletOk ? 3000 : 250); if (masterNode) masterNode.port.postMessage({ t: 'record', v: false });
}
async function toggleRecord() {
  if (recordPending) return;
  if (recording) { stopRecord(); return; }
  if (!actx) { await startAudio(); }
  if (!masterNode) return;
  recordChunks = []; recordFrames = 0; recordPending = false; recording = true; recordName = raceName(currentIdx, names, builds); els.recordBtn.classList.add('on'); els.recordBtn.setAttribute('aria-pressed', 'true'); els.recordBtn.textContent = 'STOP / SAVE'; recordStatus('Recording…');
  masterNode.port.postMessage({ t: 'record', v: true }); recordTimer = setTimeout(stopRecord, 60000);
}
els.recordBtn.addEventListener('click', () => toggleRecord().catch(() => { recordStatus('Recording unavailable'); }));
els.drivebyBtn.addEventListener('click', async () => {
  if (!ex || els.drivebyBtn.disabled) return; const index = currentIdx, name = raceName(index, names, builds); els.drivebyBtn.disabled = true; els.drivebyBtn.textContent = 'RENDERING…'; recordStatus('Drive-by 0%');
  try {
    const { renderDriveby } = await import('./driveby.js'), blob = await renderDriveby(index, wasmBytes, (p) => { recordStatus(`Drive-by ${Math.round(p * 100)}%`); }, street.exhaust);
    download(blob, `firing-order-driveby-${name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.wav`); recordStatus('Saved 10 s drive-by WAV');
  } catch (_) { recordStatus('Drive-by unavailable'); }
  finally { els.drivebyBtn.disabled = false; els.drivebyBtn.textContent = 'DRIVE-BY WAV'; }
});

setMic(mic); setSpace(space); setWet(wet);
initWasm().catch(() => { els.nowasm.hidden = false; });
