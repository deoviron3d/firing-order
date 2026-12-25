let x = null, memory = null;
self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.t === 'init') { memory = m.memory; const result = await WebAssembly.instantiate(m.module, { env: { memory } }); x = (result.instance || result).exports; x.fo_thread_ready(); self.postMessage({ t: 'ready' }); }
    if (m.t === 'layer' && x) { x.fo_layer(m.ptr, m.frames, m.kind, m.speed, m.load, m.extra, m.seed, m.low || 0, m.high || 0, m.drone || 0); self.postMessage({ t: 'done', id: m.id, kind: m.kind, offset: m.offset }); }
    if (m.t === 'cylinder' && x) { x.fo_cylinder(m.ptr, m.frames, m.cylinder, m.seed); self.postMessage({ t: 'done', id: m.id, kind: m.kind, offset: m.offset }); }
  } catch (err) { self.postMessage({ t: 'error', message: err.message || String(err) }); }
};
