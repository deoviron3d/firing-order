let x = null, memory = null;
self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.t === 'init') { memory = m.memory; const result = await WebAssembly.instantiate(m.module, { env: { memory } }); x = (result.instance || result).exports; x.fo_thread_ready(); self.postMessage({ t: 'ready' }); }
    if (m.t === 'batch' && x) {
      for (const j of m.jobs) {
        if (j.t === 'layer') x.fo_layer(j.ptr, j.frames, j.kind, j.speed, j.load, j.extra, j.seed, j.low, j.high, j.drone);
        else x.fo_cylinder(j.ptr, j.frames, j.cylinder, j.seed);
      }
      self.postMessage({ t: 'done', id: m.id });
    }
  } catch (err) { self.postMessage({ t: 'error', message: err.message || String(err) }); }
};
