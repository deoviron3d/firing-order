import { MICS, SPACES, clamp, familyFor, sampleWeights, recordedWeights, loopBuffer, makeImpulse, FoMaster } from './audio-dsp.js';
import { cachedFetch, cacheImpulse, readImpulse } from './cache.js';

export const RIVAL_LEVELS = [1.5, 2, 1, 0.5, 0], RIVAL_DEFAULT = RIVAL_LEVELS[0], RIVAL_BASE_GAIN = 0.9;
export const rivalGain = (level = RIVAL_DEFAULT) => RIVAL_BASE_GAIN * clamp(Number.isFinite(level) ? level : RIVAL_DEFAULT, 0, 2);
export function mixRivalStereo(left, right, rival, level = RIVAL_DEFAULT, gap = 0, scale = 1) {
  const g = Number.isFinite(gap) ? gap : 0, distance = Math.min(1, 8 / Math.hypot(g, 4)), gain = rivalGain(level) * distance * (Number.isFinite(scale) ? scale : 1);
  const l = gain * (g >= 0 ? 0.45 : 0.18), r = gain * (g >= 0 ? 0.95 : 1);
  for (let i = 0; i < rival.length; i++) { left[i] += rival[i] * l; right[i] += rival[i] * r; }
}

const stateNames = ['idle', 'low', 'mid', 'high', 'full', 'lift'];
const aliases = { full: ['full', 'full-load', 'full_load', 'load'], lift: ['lift', 'lift-off', 'lift_off', 'overrun'] };
const value = (obj, key) => { for (const k of aliases[key] || [key]) if (obj && obj[k] !== undefined) return obj[k]; return null; };
const file = (entry) => typeof entry === 'string' ? entry : entry && entry.file;
const ref = (entry, fallback) => typeof entry === 'object' && entry && Number.isFinite(entry.ref) ? entry.ref : fallback;
const level = (entry) => typeof entry === 'object' && entry && Number.isFinite(entry.level) ? entry.level : 1;
const firing = (entry) => typeof entry === 'object' && entry && Number.isFinite(entry.firing) ? entry.firing : 0;
export function synthBed(base, t = {}, lift = 0, budget = 3, coverage = 1) {
  const b = Number.isFinite(budget) ? Math.max(0, Math.min(3, budget)) : 3, cover = Number.isFinite(coverage) ? clamp(coverage) : 1;
  const available = [0, 0.35, 0.7, 1][b] * cover, bed = base + (1 - base) * (1 - available);
  const running = (t.running !== 0 && t.running !== false) || t.starter > 0;
  const event = t.starter > 0 || t.limiter || t.cut || t.shifting || t.shiftProgress > 0 || (running && lift > 0.12 && (t.rpm || 0) > (t.idle || 800) * 1.3);
  return running ? (event ? Math.max(bed, 0.9) : bed) : 1;
}

export function resolveSample(manifest, index, name, t = {}, build = null) {
  const family = familyFor(name, t), engines = manifest?.engines || {}, builds = manifest?.builds || {};
  let explicit = build !== null && builds[String(build)] !== undefined ? builds[String(build)] : engines[String(index)];
  if (explicit && typeof explicit === 'object' && Number.isInteger(explicit.engine)) { const { engine, ...overrides } = explicit; const base = engines[String(engine)]; explicit = typeof base === 'string' ? { pack: base, ...overrides } : { ...base, ...overrides }; }
  if (typeof explicit === 'string' && explicit.startsWith('engine:')) explicit = engines[explicit.slice(7)];
  if (explicit?.synth) return { family, cfg: null, fit: 'synth', note: explicit.note || '' };
  let cfg = explicit, id = null;
  if (typeof explicit === 'string') { id = explicit; cfg = manifest?.packs?.[id] || manifest?.families?.[id]; }
  if (explicit && typeof explicit === 'object' && explicit.pack) { id = explicit.pack; cfg = { ...(manifest?.packs?.[id] || {}), ...explicit }; }
  else if (explicit && typeof explicit === 'object' && explicit.family) { id = explicit.family; cfg = { ...(manifest?.families?.[id] || {}), ...explicit }; }
  if (!cfg && family) { id = family; cfg = manifest?.families?.[family]; }
  if (!cfg) return { family, cfg: null, fit: 'synth', note: '' };
  const own = explicit && typeof explicit === 'object' && Object.keys(explicit).some((k) => !['family', 'pack', 'fit', 'note', 'engine'].includes(k));
  const key = own ? (explicit.id || (build !== null ? `build:${build}` : `engine:${index}`)) : (cfg.id || id || family);
  return { family, cfg, fit: explicit?.fit || cfg.fit || (cfg.type === 'recorded' ? 'stand-in' : 'texture'), note: explicit?.note || cfg.note || '', key };
}

export class SamplePlayer {
  constructor(ctx, destination, status = () => {}, shared = {}) {
    this.ctx = ctx; this.destination = destination; this.status = status; this.manifest = shared.manifest || null; this.cache = shared.cache || new Map(); this.buffers = shared.buffers || new Map(); this.synth = shared.synth || (() => {});
    this.current = null; this.token = 0; this.selected = null; this.selection = null; this.budgetLevel = 3; this.synthLevel = 1; this.lastValve = null; this.valveUntil = 0;
  }
  async loadManifest() {
    if (!this.manifest) this.manifest = cachedFetch('samples/manifest.json').then((r) => { if (!r.ok) throw new Error('no manifest'); return r.json(); }).catch(() => null);
    return this.manifest;
  }
  async select(index, name, t = {}, build = null) {
    const token = ++this.token, family = familyFor(name, t), key = build === null ? `engine:${index}` : `build:${build}`;
    this.selected = { index, name, family, key, build };
    if (this.current && this.current.key === key) return;
    this.selection = null;
    this.lastValve = null; this.valveUntil = 0;
    this.stop(); this.setSynth(1);
    this.status('SYNTH · loading audio');
    const manifest = await this.loadManifest(); if (token !== this.token) return;
    if (!manifest) { this.status('SYNTH ONLY · audio unavailable'); return; }
    const selection = resolveSample(manifest, index, name, t, build), cfg = selection.cfg; this.selection = selection;
    if (!cfg) { this.status(selection.fit === 'synth' ? 'SYNTH ONLY' : 'SYNTH ONLY · no audio pack'); return; }
    const packKey = selection.key;
    if (!this.cache.has(packKey)) this.cache.set(packKey, this.loadPack(cfg, cfg.type === 'recorded' ? manifest.recordedGain || 1.12 : manifest.gain || 0.14));
    const pack = await this.cache.get(packKey); if (token !== this.token) return;
    if (!pack || !Object.keys(pack.states).length) { this.status('SYNTH ONLY · audio unavailable'); return; }
    const out = this.ctx.createGain(); out.gain.value = 0;
    if (this.destination.numberOfInputs === 2) { out.connect(this.destination, 0, 0); out.connect(this.destination, 0, 1); }
    else out.connect(this.destination);
    const nodes = {};
    for (const [k, state] of Object.entries(pack.states)) {
      const src = this.ctx.createBufferSource(), gain = this.ctx.createGain(); src.buffer = state.buffer; src.loop = true; gain.gain.value = 0;
      src.connect(gain); gain.connect(out); src.start(); nodes[k] = { src, gain, ref: state.ref, firing: state.firing, level: state.level };
    }
    out.gain.setTargetAtTime(pack.gain * [0, 0.35, 0.7, 1][this.budgetLevel], this.ctx.currentTime, 0.08);
    this.current = { key, out, nodes, family, packKey, gain: pack.gain, type: cfg.type || 'texture', fit: selection.fit, note: selection.note, synthGain: Number.isFinite(cfg.synthGain) ? cfg.synthGain : 0.4, pitchMin: cfg.pitchMin || 0.45, pitchMax: cfg.pitchMax || 2.4 };
    this.setSynth(cfg.type === 'recorded' ? this.current.synthGain : 1);
    const fit = selection.fit === 'stand-in' ? ' · STAND-IN' : selection.fit === 'related' ? ' · RELATED' : selection.fit === 'exact' ? ' · EXACT' : '';
    this.status(`${cfg.type === 'recorded' ? 'REAL' : 'SYNTH'} + ${packKey.toUpperCase()} ${cfg.type === 'recorded' ? 'RECORDING' : 'TEXTURE'}${fit}`);
  }
  async loadPack(cfg, globalGain) {
    const states = {}, jobs = [];
    for (const state of stateNames) {
      const entry = value(cfg.states || cfg, state), path = file(entry); if (!path) continue;
      jobs.push((async () => {
        try {
          const url = new URL(path.startsWith('samples/') || path.startsWith('/') || /^[a-z]+:/i.test(path) ? path : `samples/${path}`, document.baseURI);
          if (!this.buffers.has(url.href)) this.buffers.set(url.href, (async () => {
            const r = await cachedFetch(url); if (!r.ok) throw new Error('sample ' + r.status);
            const decoded = await this.ctx.decodeAudioData(await r.arrayBuffer());
            return cfg.seamless ? decoded : loopBuffer(this.ctx, decoded);
          })());
          const buffer = await this.buffers.get(url.href);
          states[state] = { buffer, ref: ref(entry, cfg.ref || 3000), firing: firing(entry), level: level(entry) };
        } catch (_) { /* one bad file never takes down the synth */ }
      })());
    }
    await Promise.all(jobs); return { states, gain: Number.isFinite(cfg.gain) ? cfg.gain : globalGain };
  }
  tick(t, lift = 0) {
    if (!this.current) return;
    const real = this.current.type === 'recorded', weights = real ? recordedWeights(this.current.nodes, t, lift, this.current.pitchMin, this.current.pitchMax) : sampleWeights(t.rpm || 0, t.throttle || 0, t.idle || 800, t.redline || 6500, lift), now = this.ctx.currentTime;
    if (Number.isFinite(t.valve)) { if (this.lastValve !== null && t.valve !== this.lastValve) this.valveUntil = now + 0.45; this.lastValve = t.valve; }
    if (real) this.setSynth(Math.max(synthBed(this.current.synthGain, t, lift, this.budgetLevel, Object.values(weights).reduce((a, b) => a + b, 0)), now < this.valveUntil ? 0.9 : 0));
    else this.setSynth(1);
    for (const [k, n] of Object.entries(this.current.nodes)) {
      const rate = real ? (weights.rates?.[k] || 1) : clamp((t.rpm || 0) / n.ref, 0.35, 2.4);
      const running = (t.running !== 0 && t.running !== false) || t.starter > 0;
      const cut = t.shifting || t.shiftProgress > 0 ? 0.58 : t.cut && !t.limiter ? 0.22 : t.limiter ? 0.78 : 1;
      n.src.playbackRate.setTargetAtTime(rate * (Number.isFinite(t.doppler) ? t.doppler : 1), now, 0.075); n.gain.gain.setTargetAtTime((running ? weights[k] || 0 : 0) * n.level * cut, now, 0.06);
    }
  }
  setSynth(level) { const next = Number.isFinite(level) ? clamp(level) : 1; if (Math.abs(this.synthLevel - next) < 0.01) return; this.synthLevel = next; this.synth(next); }
  budget(level) { this.budgetLevel = Math.max(0, Math.min(3, Number.isFinite(level) ? level : 3)); if (this.current) this.current.out.gain.setTargetAtTime(this.current.gain * [0, 0.35, 0.7, 1][this.budgetLevel], this.ctx.currentTime, 0.12); }
  clear() { ++this.token; this.selected = null; this.selection = null; this.stop(); }
  stop() {
    const old = this.current; this.current = null; this.setSynth(1); if (!old) return;
    old.out.gain.setTargetAtTime(0, this.ctx.currentTime, 0.04);
    setTimeout(() => { for (const n of Object.values(old.nodes)) { try { n.src.stop(); } catch (_) {} n.src.disconnect(); n.gain.disconnect(); } old.out.disconnect(); }, 180);
  }
}

export class FoGraph {
  constructor(ctx, source, master) {
    this.ctx = ctx; this.source = source; this.master = master; this.mic = 'exhaust'; this.space = 'open'; this.wet = 0.65; this.impulses = new Map();
    this.split = ctx.createChannelSplitter(3); this.player = ctx.createChannelMerger(2); this.sample = ctx.createChannelMerger(2); this.playerSynth = ctx.createGain(); this.playerSynth.gain.value = 1; this.rivalSynth = ctx.createGain(); this.rivalSynth.gain.value = 1;
    this.eqLow = ctx.createBiquadFilter(); this.eqLow.type = 'lowshelf'; this.eqLow.frequency.value = 140;
    this.eqMid = ctx.createBiquadFilter(); this.eqMid.type = 'peaking'; this.eqMid.frequency.value = 1100; this.eqMid.Q.value = 0.75;
    this.eqHigh = ctx.createBiquadFilter(); this.eqHigh.type = 'highshelf'; this.eqHigh.frequency.value = 4500;
    this.dry = ctx.createGain(); this.send = ctx.createGain(); this.wetGain = ctx.createGain(); this.mix = ctx.createGain();
    this.convolver = ctx.createConvolver(); this.convolver.normalize = false;
    this.rivalGain = ctx.createGain(); this.rivalGain.gain.value = rivalGain(); this.rivalSend = ctx.createGain(); this.rivalSend.gain.value = 0.35;
    this.rivalSample = ctx.createGain(); this.rivalSample.gain.value = 1; this.rivalAir = ctx.createBiquadFilter(); this.rivalAir.type = 'lowpass'; this.rivalAir.frequency.value = 12000; this.rivalAir.Q.value = 0.65;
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
    this.rivalSample.connect(this.rivalAir); this.rivalAir.connect(this.rivalGain);
    this.rivalGain.connect(this.panner); this.panner.connect(this.mix); this.panner.connect(this.rivalSend); this.rivalSend.connect(this.convolver);
    this.player.connect(this.playerSynth); this.playerSynth.connect(this.eqLow); this.sample.connect(this.eqLow); this.eqLow.connect(this.eqMid); this.eqMid.connect(this.eqHigh);
    this.eqHigh.connect(this.dry); this.dry.connect(this.mix); this.eqHigh.connect(this.send); this.send.connect(this.convolver); this.convolver.connect(this.wetGain); this.wetGain.connect(this.mix);
    this.mix.connect(master); master.connect(ctx.destination);
    this.setMic(this.mic); this.setSpace(this.space); this.setWet(this.wet);
  }
  sampleInput() { return this.sample; }
  rivalSampleInput() { return this.rivalSample; }
  setPlayerSynth(level) { this.playerSynth.gain.setTargetAtTime(clamp(level), this.ctx.currentTime, 0.06); }
  setRivalSynth(level) { this.rivalSynth.gain.setTargetAtTime(clamp(level), this.ctx.currentTime, 0.06); }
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
    if (!Number.isFinite(gap)) return; const now = this.ctx.currentTime, dist = Math.hypot(gap, 4);
    const x = 4 + 1.5 * Math.exp(-Math.abs(gap) / 10), fade = dist > 400 ? clamp((600 - dist) / 200) : 1;
    const cutoff = clamp(14000 * Math.pow(6 / dist, 0.45), 1200, 12000) * (gap < 0 ? 0.85 : 1);
    if (this.panner.positionX) { this.panner.positionX.setTargetAtTime(x, now, 0.08); this.panner.positionZ.setTargetAtTime(-gap, now, 0.08); } else if (this.panner.setPosition) this.panner.setPosition(x, 0.8, -gap);
    if (this.rivalSample) this.rivalSample.gain.setTargetAtTime(fade, now, 0.08);
    if (this.rivalAir) this.rivalAir.frequency.setTargetAtTime(cutoff, now, 0.08);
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
