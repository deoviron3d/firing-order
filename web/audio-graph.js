import { MICS, SPACES, clamp, makeImpulse, FoMaster } from './audio-dsp.js';
import { cacheImpulse, readImpulse } from './cache.js';

export const RIVAL_LEVELS = [1.5, 2, 1, 0.5, 0], RIVAL_DEFAULT = RIVAL_LEVELS[0], RIVAL_BASE_GAIN = 0.9;
export const rivalGain = (level = RIVAL_DEFAULT) => RIVAL_BASE_GAIN * clamp(Number.isFinite(level) ? level : RIVAL_DEFAULT, 0, 2);
export function mixRivalStereo(left, right, rival, level = RIVAL_DEFAULT, gap = 0, scale = 1) {
  const g = Number.isFinite(gap) ? gap : 0, distance = Math.min(1, 8 / Math.hypot(g, 4)), gain = rivalGain(level) * distance * (Number.isFinite(scale) ? scale : 1);
  const l = gain * (g >= 0 ? 0.45 : 0.18), r = gain * (g >= 0 ? 0.95 : 1);
  for (let i = 0; i < rival.length; i++) { left[i] += rival[i] * l; right[i] += rival[i] * r; }
}

export class FoGraph {
  constructor(ctx, source, master) {
    this.ctx = ctx; this.source = source; this.master = master; this.mic = 'exhaust'; this.space = 'open'; this.wet = 0.65; this.impulses = new Map();
    this.split = ctx.createChannelSplitter(3); this.player = ctx.createChannelMerger(2); this.playerSynth = ctx.createGain(); this.playerSynth.gain.value = 1; this.rivalSynth = ctx.createGain(); this.rivalSynth.gain.value = 1;
    this.eqLow = ctx.createBiquadFilter(); this.eqLow.type = 'lowshelf'; this.eqLow.frequency.value = 140;
    this.eqMid = ctx.createBiquadFilter(); this.eqMid.type = 'peaking'; this.eqMid.frequency.value = 1100; this.eqMid.Q.value = 0.75;
    this.eqHigh = ctx.createBiquadFilter(); this.eqHigh.type = 'highshelf'; this.eqHigh.frequency.value = 4500;
    this.dry = ctx.createGain(); this.send = ctx.createGain(); this.wetGain = ctx.createGain(); this.mix = ctx.createGain();
    this.convolver = ctx.createConvolver(); this.convolver.normalize = false;
    this.rivalGain = ctx.createGain(); this.rivalGain.gain.value = rivalGain(); this.rivalSend = ctx.createGain(); this.rivalSend.gain.value = 0.35;
    this.panner = ctx.createPanner(); this.panner.panningModel = 'HRTF'; this.panner.distanceModel = 'inverse'; this.panner.refDistance = 8; this.panner.maxDistance = 600; this.panner.rolloffFactor = 0.75; this.panner.coneInnerAngle = 360; this.panner.coneOuterAngle = 360;
    if (this.panner.positionX) { this.panner.positionX.value = 4; this.panner.positionY.value = 0.8; this.panner.positionZ.value = 0; } else if (this.panner.setPosition) this.panner.setPosition(4, 0.8, 0);
    if (ctx.listener) {
      if (ctx.listener.positionX) { ctx.listener.positionX.value = 0; ctx.listener.positionY.value = 0; ctx.listener.positionZ.value = 0; } else if (ctx.listener.setPosition) ctx.listener.setPosition(0, 0, 0);
      if (ctx.listener.forwardX) { ctx.listener.forwardX.value = 0; ctx.listener.forwardY.value = 0; ctx.listener.forwardZ.value = -1; ctx.listener.upX.value = 0; ctx.listener.upY.value = 1; ctx.listener.upZ.value = 0; } else if (ctx.listener.setOrientation) ctx.listener.setOrientation(0, 0, -1, 0, 1, 0);
      if ('dopplerFactor' in ctx.listener) { try { ctx.listener.dopplerFactor = 0; } catch (_) {} } // C ABI already applies Doppler; avoid double pitch shift
    }
    if (source.channelCount > 0) { try { source.channelCount = 3; source.channelCountMode = 'explicit'; source.channelInterpretation = 'discrete'; } catch (_) {} }
    this.split.channelCount = 3; this.split.channelCountMode = 'explicit'; this.split.channelInterpretation = 'discrete';
    source.connect(this.split); this.split.connect(this.player, 0, 0); this.split.connect(this.player, 1, 1); this.split.connect(this.rivalSynth, 2, 0); this.rivalSynth.connect(this.rivalGain);
    this.rivalGain.connect(this.panner); this.panner.connect(this.mix); this.panner.connect(this.rivalSend); this.rivalSend.connect(this.convolver);
    this.player.connect(this.playerSynth); this.playerSynth.connect(this.eqLow); this.eqLow.connect(this.eqMid); this.eqMid.connect(this.eqHigh);
    this.eqHigh.connect(this.dry); this.dry.connect(this.mix); this.eqHigh.connect(this.send); this.send.connect(this.convolver); this.convolver.connect(this.wetGain); this.wetGain.connect(this.mix);
    this.mix.connect(master); master.connect(ctx.destination);
    this.setMic(this.mic); this.setSpace(this.space); this.setWet(this.wet);
  }
  setMic(mic) {
    if (!MICS[mic]) return; this.mic = mic; const m = MICS[mic], now = this.ctx.currentTime;
    this.eqLow.gain.setTargetAtTime(m.low, now, 0.08); this.eqMid.gain.setTargetAtTime(m.mid, now, 0.08); this.eqHigh.gain.setTargetAtTime(m.high, now, 0.08); this.updateWet();
  }
  setSpace(space) {
    if (!SPACES[space]) return; this.space = space;
    if (!this.impulses.has(space)) this.impulses.set(space, makeImpulse(this.ctx, space));
    const impulse = this.impulses.get(space); this.convolver.buffer = impulse; this.updateWet();
    readImpulse(space, this.ctx.sampleRate).then((data) => {
      if (!data || data.length !== impulse.length * 2) { cacheImpulse(space, this.ctx.sampleRate, impulse); return; }
      const b = this.ctx.createBuffer(2, impulse.length, this.ctx.sampleRate); b.getChannelData(0).set(data.subarray(0, impulse.length)); b.getChannelData(1).set(data.subarray(impulse.length));
      if (this.space === space) this.convolver.buffer = b; this.impulses.set(space, b);
    });
  }
  setWet(wet) { this.wet = clamp(wet); this.updateWet(); }
  updateWet() {
    const cfg = SPACES[this.space], mic = MICS[this.mic], amount = cfg.wet * mic.wet * this.wet, now = this.ctx.currentTime;
    this.send.gain.setTargetAtTime(1, now, 0.08); this.wetGain.gain.setTargetAtTime(amount, now, 0.08); this.dry.gain.setTargetAtTime(1 - amount * 0.15, now, 0.08);
  }
  setRivalLevel(level) { if (Number.isFinite(level)) this.rivalGain.gain.setTargetAtTime(rivalGain(level), this.ctx.currentTime, 0.08); }
  setRival(gap) {
    if (!Number.isFinite(gap)) return; const now = this.ctx.currentTime, x = 4 + 1.5 * Math.exp(-Math.abs(gap) / 10);
    this.rivalSend.gain.setTargetAtTime(0.35 + 0.65 * Math.min(1, Math.abs(gap) / 60), now, 0.08);   // far away you hear more room than car
    if (this.panner.positionX) { this.panner.positionX.setTargetAtTime(x, now, 0.08); this.panner.positionZ.setTargetAtTime(-gap, now, 0.08); } else if (this.panner.setPosition) this.panner.setPosition(x, 0.8, -gap);
  }
}

export function createFallbackMaster(ctx, onRecord, onStats, onDone = () => {}) {
  const node = ctx.createScriptProcessor(256, 2, 2), master = new FoMaster(ctx.sampleRate);
  node.channelCount = 2; node.channelCountMode = 'explicit';
  let recording = false, chunksL = [], chunksR = [], count = 0, blocks = 0;
  node.port = { postMessage: (m) => { if (m.t === 'record') { recording = !!m.v; if (!recording) { flush(); onDone(); } } } };
  const flush = () => { if (!count) return; const l = new Float32Array(count), r = new Float32Array(count); let p = 0; for (let i = 0; i < chunksL.length; i++) { l.set(chunksL[i], p); r.set(chunksR[i], p); p += chunksL[i].length; } onRecord(l, r); chunksL = []; chunksR = []; count = 0; };
  node.onaudioprocess = (e) => {
    const input = e.inputBuffer, out = e.outputBuffer, l = input.getChannelData(0), r = input.getChannelData(1);
    master.process(l, r, out.getChannelData(0), out.getChannelData(1));
    if (recording) { chunksL.push(out.getChannelData(0).slice()); chunksR.push(out.getChannelData(1).slice()); count += out.length; if (count >= 4096) flush(); }
    if (++blocks >= 12) { blocks = 0; onStats(master.peak); master.peak = 0; }
  };
  return node;
}
