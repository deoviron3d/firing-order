import { FoEngineRenderer, FoMaster, makeImpulse, wavBlob } from './audio-dsp.js';

export async function renderDriveby(index, bytes, progress = () => {}) {
  const stub = () => 0, imports = new Proxy({}, { get: () => stub });
  const { instance } = await WebAssembly.instantiate(bytes, { wasi_snapshot_preview1: imports, env: imports });
  if (instance.exports._initialize) instance.exports._initialize();
  const x = instance.exports; if (index < 0 && x.fo_build_select) x.fo_build_select(-index - 1); else x.fo_select(index); x.fo_set_auto(1); x.fo_set_traction(1); x.fo_set_crackle(1); x.fo_set_valve(1); x.fo_set_volume(0.85); x.fo_set_mic(0);
  if (x.fo_gears() > 1 && !x.fo_propeller()) x.fo_shift(1);
  const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext; if (!Offline) throw new Error('Offline audio unavailable');
  const rate = 48000, seconds = 10, frames = rate * seconds, ctx = new Offline(2, frames, rate), mono = ctx.createBuffer(1, frames, rate), data = mono.getChannelData(0);
  const renderer = new FoEngineRenderer(x, rate, 512); renderer.config('roadside', null, true);
  const l = new Float32Array(2048), r = new Float32Array(2048), rival = new Float32Array(2048);
  for (let p = 0; p < frames; p += l.length) {
    const t = p / rate, gas = t < 1.2 ? 0 : t < 5.5 ? 0.35 + 0.65 * (t - 1.2) / 4.3 : t < 7.5 ? 0.8 : 0.2;
    x.fo_pedals(gas, 0, 0); renderer.render(l, r, rival, Math.min(l.length, frames - p));
    for (let i = 0; i < l.length && p + i < frames; i++) data[p + i] = (l[i] + r[i]) * 0.5;
    if (p % (2048 * 24) === 0) { progress(Math.min(0.6, p / frames * 0.6)); await new Promise((r) => setTimeout(r, 0)); }
  }
  const source = ctx.createBufferSource(); source.buffer = mono;
  const panner = ctx.createPanner(); panner.panningModel = 'HRTF'; panner.distanceModel = 'inverse'; panner.refDistance = 6; panner.maxDistance = 220; panner.rolloffFactor = 0.9;
  if (panner.positionX) { panner.positionX.value = 6; panner.positionY.value = 1; panner.positionZ.setValueAtTime(190, 0); panner.positionZ.linearRampToValueAtTime(-190, 10); } else if (panner.setPosition) panner.setPosition(6, 1, 0);
  if (ctx.listener && 'dopplerFactor' in ctx.listener) { try { ctx.listener.dopplerFactor = 0; } catch (_) {} }
  const air = ctx.createBiquadFilter(); air.type = 'lowpass'; air.Q.value = 0.65;
  for (let i = 0; i <= 100; i++) { const t = i / 10, z = 190 - 38 * t, dist = Math.sqrt(z * z + 36), toward = 38 * z / dist; const pitch = 343 / (343 - toward), cutoff = Math.max(1600, Math.min(18000, 18000 / (1 + dist / 45) * (z < 0 ? 0.82 : 1))); source.playbackRate.setValueAtTime(pitch, t); air.frequency.setValueAtTime(cutoff, t); }
  const dry = ctx.createGain(), wet = ctx.createGain(), conv = ctx.createConvolver(); dry.gain.value = 0.95; wet.gain.value = 0.08; conv.normalize = false; conv.buffer = makeImpulse(ctx, 'open');
  source.connect(air); air.connect(panner); panner.connect(dry); panner.connect(conv); conv.connect(wet); dry.connect(ctx.destination); wet.connect(ctx.destination); source.start();
  progress(0.7); const rendered = await ctx.startRendering(), outL = rendered.getChannelData(0), outR = rendered.getChannelData(1), master = new FoMaster(rate);
  master.process(outL, outR, outL, outR); progress(1);
  return wavBlob([[outL, outR]], rate);
}
