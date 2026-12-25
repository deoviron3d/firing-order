import { MICS, SPACES, clamp, familyFor, sampleWeights, loopBuffer, makeImpulse, FoMaster } from './audio-dsp.js';
import { cachedFetch, cacheImpulse, readImpulse } from './cache.js';

const stateNames = ['idle', 'low', 'mid', 'high', 'full', 'lift'];
const aliases = { full: ['full', 'full-load', 'full_load', 'load'], lift: ['lift', 'lift-off', 'lift_off', 'overrun'] };
const value = (obj, key) => { for (const k of aliases[key] || [key]) if (obj && obj[k] !== undefined) return obj[k]; return null; };
const file = (entry) => typeof entry === 'string' ? entry : entry && entry.file;
const ref = (entry, fallback) => typeof entry === 'object' && entry && Number.isFinite(entry.ref) ? entry.ref : fallback;
const level = (entry) => typeof entry === 'object' && entry && Number.isFinite(entry.level) ? entry.level : 1;

export class SamplePlayer {
  constructor(ctx, destination, status = () => {}) {
    this.ctx = ctx; this.destination = destination; this.status = status; this.manifest = null; this.cache = new Map();
    this.current = null; this.token = 0; this.selected = null;
  }
  async loadManifest() {
    if (!this.manifest) this.manifest = cachedFetch('samples/manifest.json').then((r) => { if (!r.ok) throw new Error('no manifest'); return r.json(); }).catch(() => null);
    return this.manifest;
  }
  async select(index, name, t, build = null) {
    const token = ++this.token, family = familyFor(name, t), key = build === null ? `engine:${index}` : `build:${build}`;
    this.selected = { index, name, family, key, build };
    if (this.current && this.current.key === key) return;
    this.stop();
    this.status('SYNTH · loading texture');
    const manifest = await this.loadManifest(); if (token !== this.token) return;
    if (!manifest) { this.status(family ? 'SYNTH ONLY · texture unavailable' : 'SYNTH ONLY'); return; }
    const explicit = (build !== null && manifest.builds && manifest.builds[String(build)]) || (manifest.engines && manifest.engines[String(index)]);
    let cfg = explicit;
    if (typeof cfg === 'string') cfg = manifest.families && manifest.families[cfg];
    if (cfg && cfg.family) cfg = { ...(manifest.families && manifest.families[cfg.family] || {}), ...cfg };
    if (!cfg && family) cfg = manifest.families && manifest.families[family];
    if (!cfg) { this.status('SYNTH ONLY · no family pack'); return; }
    const own = explicit && typeof explicit === 'object' ? explicit : null;
    const packKey = (own && own.id) || (own && Object.keys(own).some((k) => k !== 'family') ? key : cfg.id || family);
    if (!this.cache.has(packKey)) this.cache.set(packKey, this.loadPack(cfg, manifest.gain || 0.14));
    const pack = await this.cache.get(packKey); if (token !== this.token) return;
    if (!pack || !Object.keys(pack.states).length) { this.status('SYNTH ONLY · texture unavailable'); return; }
    const out = this.ctx.createGain(); out.gain.value = 0;
    if (this.destination.numberOfInputs === 2) { out.connect(this.destination, 0, 0); out.connect(this.destination, 0, 1); }
    else out.connect(this.destination);
    const nodes = {};
    for (const [k, state] of Object.entries(pack.states)) {
      const src = this.ctx.createBufferSource(), gain = this.ctx.createGain(); src.buffer = state.buffer; src.loop = true; gain.gain.value = 0;
      src.connect(gain); gain.connect(out); src.start(); nodes[k] = { src, gain, ref: state.ref, level: state.level };
    }
    out.gain.setTargetAtTime(pack.gain, this.ctx.currentTime, 0.08);
    this.current = { key, out, nodes, family, packKey, gain: pack.gain }; this.status(`SYNTH + ${packKey.toUpperCase()} TEXTURE`);
  }
  async loadPack(cfg, globalGain) {
    const states = {}, jobs = [];
    for (const state of stateNames) {
      const entry = value(cfg.states || cfg, state), path = file(entry); if (!path) continue;
      jobs.push((async () => {
        try {
          const url = new URL(path.startsWith('samples/') || path.startsWith('/') || /^[a-z]+:/i.test(path) ? path : `samples/${path}`, document.baseURI);
          const r = await cachedFetch(url); if (!r.ok) throw new Error('sample ' + r.status);
          const decoded = await this.ctx.decodeAudioData(await r.arrayBuffer());
          states[state] = { buffer: loopBuffer(this.ctx, decoded), ref: ref(entry, cfg.ref || 3000), level: level(entry) };
        } catch (_) { /* one bad file never takes down the synth */ }
      })());
    }
    await Promise.all(jobs); return { states, gain: Number.isFinite(cfg.gain) ? cfg.gain : globalGain };
  }
  tick(t, lift = 0) {
    if (!this.current) return;
    const weights = sampleWeights(t.rpm || 0, t.throttle || 0, t.idle || 800, t.redline || 6500, lift), now = this.ctx.currentTime;
    for (const [k, n] of Object.entries(this.current.nodes)) {
      const rate = clamp((t.rpm || 0) / n.ref, 0.35, 2.4);
      const running = (t.running !== 0 && t.running !== false) || t.starter > 0;
      n.src.playbackRate.setTargetAtTime(rate, now, 0.075); n.gain.gain.setTargetAtTime((running ? weights[k] || 0 : 0) * n.level, now, 0.10);
    }
  }
  budget(level) { if (this.current) this.current.out.gain.setTargetAtTime(this.current.gain * [0, 0.35, 0.7, 1][Math.max(0, Math.min(3, level))], this.ctx.currentTime, 0.12); }
  stop() {
    const old = this.current; this.current = null; if (!old) return;
    old.out.gain.setTargetAtTime(0, this.ctx.currentTime, 0.04);
    setTimeout(() => { for (const n of Object.values(old.nodes)) { try { n.src.stop(); } catch (_) {} n.src.disconnect(); n.gain.disconnect(); } old.out.disconnect(); }, 180);
  }
}

export class FoGraph {
  constructor(ctx, source, master) {
    this.ctx = ctx; this.source = source; this.master = master; this.mic = 'exhaust'; this.space = 'open'; this.wet = 0.65; this.impulses = new Map();
    this.split = ctx.createChannelSplitter(3); this.player = ctx.createChannelMerger(2); this.sample = ctx.createChannelMerger(2);
    this.eqLow = ctx.createBiquadFilter(); this.eqLow.type = 'lowshelf'; this.eqLow.frequency.value = 140;
    this.eqMid = ctx.createBiquadFilter(); this.eqMid.type = 'peaking'; this.eqMid.frequency.value = 1100; this.eqMid.Q.value = 0.75;
    this.eqHigh = ctx.createBiquadFilter(); this.eqHigh.type = 'highshelf'; this.eqHigh.frequency.value = 4500;
    this.dry = ctx.createGain(); this.send = ctx.createGain(); this.wetGain = ctx.createGain(); this.mix = ctx.createGain();
    this.convolver = ctx.createConvolver(); this.convolver.normalize = false;
    this.rivalGain = ctx.createGain(); this.rivalGain.gain.value = 0.9; this.rivalSend = ctx.createGain(); this.rivalSend.gain.value = 0.35;
    this.panner = ctx.createPanner(); this.panner.panningModel = 'HRTF'; this.panner.distanceModel = 'inverse'; this.panner.refDistance = 8; this.panner.maxDistance = 600; this.panner.rolloffFactor = 0.75; this.panner.coneInnerAngle = 360; this.panner.coneOuterAngle = 360;
    if (this.panner.positionX) { this.panner.positionX.value = 4; this.panner.positionY.value = 0.8; this.panner.positionZ.value = 0; } else if (this.panner.setPosition) this.panner.setPosition(4, 0.8, 0);
    if (ctx.listener) {
      if (ctx.listener.positionX) { ctx.listener.positionX.value = 0; ctx.listener.positionY.value = 0; ctx.listener.positionZ.value = 0; } else if (ctx.listener.setPosition) ctx.listener.setPosition(0, 0, 0);
      if (ctx.listener.forwardX) { ctx.listener.forwardX.value = 0; ctx.listener.forwardY.value = 0; ctx.listener.forwardZ.value = -1; ctx.listener.upX.value = 0; ctx.listener.upY.value = 1; ctx.listener.upZ.value = 0; } else if (ctx.listener.setOrientation) ctx.listener.setOrientation(0, 0, -1, 0, 1, 0);
      if ('dopplerFactor' in ctx.listener) { try { ctx.listener.dopplerFactor = 0; } catch (_) {} } // C ABI already applies Doppler; avoid double pitch shift
    }
    if (source.channelCount > 0) { try { source.channelCount = 3; source.channelCountMode = 'explicit'; source.channelInterpretation = 'discrete'; } catch (_) {} }
    this.split.channelCount = 3; this.split.channelCountMode = 'explicit'; this.split.channelInterpretation = 'discrete';
    source.connect(this.split); this.split.connect(this.player, 0, 0); this.split.connect(this.player, 1, 1); this.split.connect(this.rivalGain, 2, 0);
    this.rivalGain.connect(this.panner); this.panner.connect(this.mix); this.panner.connect(this.rivalSend); this.rivalSend.connect(this.convolver);
    this.player.connect(this.eqLow); this.sample.connect(this.eqLow); this.eqLow.connect(this.eqMid); this.eqMid.connect(this.eqHigh);
    this.eqHigh.connect(this.dry); this.dry.connect(this.mix); this.eqHigh.connect(this.send); this.send.connect(this.convolver); this.convolver.connect(this.wetGain); this.wetGain.connect(this.mix);
    this.mix.connect(master); master.connect(ctx.destination);
    this.setMic(this.mic); this.setSpace(this.space); this.setWet(this.wet);
  }
  sampleInput() { return this.sample; }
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
  setRival(gap) {
    if (!Number.isFinite(gap)) return; const now = this.ctx.currentTime;
    const x = 4 + 1.5 * Math.exp(-Math.abs(gap) / 10);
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
