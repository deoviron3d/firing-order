import { FoEngineRenderer, FoMaster, makeImpulse, wavBlob } from './audio-dsp.js';

export function drivebyFrame(t, seconds = 10) {
  const z = 190 - 380 * t / seconds, dist = Math.hypot(z, 6), toward = 38 * z / dist;
  return { z, dist, pitch: 343 / (343 - toward), cutoff: Math.max(1600, Math.min(18000, 18000 / (1 + dist / 45) * (z < 0 ? 0.82 : 1))), absorption: -Math.min(18, dist * 0.065 * (z < 0 ? 1.1 : 1)), pan: 6 / dist, gain: 1 / (1 + 0.9 * Math.max(0, dist - 6) / 6) };
}

export async function renderDriveby(index, bytes, progress = () => {}, exhaust = 0) {
  const stub = () => 0, imports = new Proxy({}, { get: () => stub });
  const { instance } = await WebAssembly.instantiate(bytes, { wasi_snapshot_preview1: imports, env: imports });
  if (instance.exports._initialize) instance.exports._initialize();
  const x = instance.exports; if (index < 0 && x.fo_build_select) x.fo_build_select(-index - 1); else x.fo_select(index); x.fo_set_auto(1); x.fo_set_traction(1); x.fo_set_crackle(1); x.fo_set_valve(1); x.fo_set_volume(0.85); x.fo_set_mic(0); if (x.fo_street_set) { x.fo_street_set(22, exhaust); }
  if (x.fo_gears() > 1 && !x.fo_propeller()) x.fo_shift(1);
  const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext; if (!Offline) throw new Error('Offline audio unavailable');
  const rate = 48000, seconds = 10, frames = rate * seconds, sourceFrames = frames + rate, ctx = new Offline(2, frames, rate), mono = ctx.createBuffer(1, sourceFrames, rate), data = mono.getChannelData(0);
  const renderer = new FoEngineRenderer(x, rate, 512); renderer.config('roadside', null, true);
  const l = new Float32Array(2048), r = new Float32Array(2048), rival = new Float32Array(2048);
  for (let p = 0; p < sourceFrames; p += l.length) {
    const t = p / rate, gas = t < 1.2 ? 0 : t < 5.5 ? 0.35 + 0.65 * (t - 1.2) / 4.3 : t < 7.5 ? 0.8 : 0.2;
    x.fo_pedals(gas, 0, 0); renderer.render(l, r, rival, Math.min(l.length, sourceFrames - p));
    for (let i = 0; i < l.length && p + i < sourceFrames; i++) data[p + i] = (l[i] + r[i]) * 0.5;
    if (p % (2048 * 24) === 0) { progress(Math.min(0.6, p / sourceFrames * 0.6)); await new Promise((r) => setTimeout(r, 0)); }
  }
  const source = ctx.createBufferSource(); source.buffer = mono;
  const panner = ctx.createPanner(); panner.panningModel = 'HRTF'; panner.distanceModel = 'inverse'; panner.refDistance = 6; panner.maxDistance = 220; panner.rolloffFactor = 0.9;
  const spatial = !!(panner.positionX && panner.positionZ); if (spatial) { panner.positionX.value = 6; panner.positionY.value = 1; panner.positionZ.setValueAtTime(190, 0); } else if (panner.setPosition) panner.setPosition(6, 1, 0);
  if (ctx.listener) {
    if (ctx.listener.positionX) { ctx.listener.positionX.value = 0; ctx.listener.positionY.value = 0; ctx.listener.positionZ.value = 0; } else if (ctx.listener.setPosition) ctx.listener.setPosition(0, 0, 0);
    if (ctx.listener.forwardX) { ctx.listener.forwardX.value = 0; ctx.listener.forwardY.value = 0; ctx.listener.forwardZ.value = -1; ctx.listener.upX.value = 0; ctx.listener.upY.value = 1; ctx.listener.upZ.value = 0; } else if (ctx.listener.setOrientation) ctx.listener.setOrientation(0, 0, -1, 0, 1, 0);
    if ('dopplerFactor' in ctx.listener) { try { ctx.listener.dopplerFactor = 0; } catch (_) {} }
  }
  const air = ctx.createBiquadFilter(); air.type = 'lowpass'; air.Q.value = 0.65;
  const absorption = ctx.createBiquadFilter(); absorption.type = 'highshelf'; absorption.frequency.value = 4000;
  const distance = ctx.createGain(), pan = !spatial && ctx.createStereoPanner ? ctx.createStereoPanner() : null;
  for (let i = 0; i <= 100; i++) {
    const t = i / 10, f = drivebyFrame(t, seconds);
    const schedule = (param, value) => { if (i === 0) param.setValueAtTime(value, t); else param.linearRampToValueAtTime(value, t); };
    schedule(source.playbackRate, f.pitch); schedule(air.frequency, f.cutoff); schedule(absorption.gain, f.absorption);
    if (spatial) schedule(panner.positionZ, f.z); else { schedule(distance.gain, f.gain); if (pan) schedule(pan.pan, f.pan); }
  }
  const dry = ctx.createGain(), wet = ctx.createGain(), conv = ctx.createConvolver(); dry.gain.value = 0.95; wet.gain.value = 0.08; conv.normalize = false; conv.buffer = makeImpulse(ctx, 'open');
  source.connect(air); air.connect(absorption); absorption.connect(spatial ? panner : distance);
  if (spatial) { panner.connect(dry); panner.connect(conv); } else if (pan) { distance.connect(pan); pan.connect(dry); pan.connect(conv); } else { distance.connect(dry); distance.connect(conv); }
  conv.connect(wet); dry.connect(ctx.destination); wet.connect(ctx.destination); source.start();
  progress(0.7); const rendered = await ctx.startRendering(), outL = rendered.getChannelData(0), outR = rendered.getChannelData(1), master = new FoMaster(rate);
  master.process(outL, outR, outL, outR); progress(1);
  return wavBlob([[outL, outR]], rate);
}
