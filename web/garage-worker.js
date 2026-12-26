// The rival alone at the strip, faster than real time, with a breather between slices.
let x = null, loading = null, job = 0;
const RUNS = 8, SLICE = 0.2;
async function practise(m) {
  const mine = ++job; await loading; if (mine !== job) return;
  const h = m.habits, car = () => { x.fo_practice_car(m.car); for (const [k, v] of Object.entries(m.tune || {})) x.fo_ai_tune_set(Number(k), v); };
  const tell = (t) => self.postMessage({ t, id: m.id, trying: x.fo_practice_get(5), rpm: x.fo_practice_get(6), habits: { launch: x.fo_practice_get(0), shift: x.fo_practice_get(1), feet: x.fo_practice_get(2), best: x.fo_practice_get(3), runs: x.fo_practice_get(4) } });
  x.fo_rival_know(h.launch, h.shift, h.feet, h.best, h.runs); car(); x.fo_practice_start(m.seed); tell('start');
  for (let run = 0; run < RUNS;) {
    const t = performance.now(), over = x.fo_practice_step(SLICE);
    if (over) { run++; tell('run'); if (run < RUNS) car(); }
    await new Promise((r) => setTimeout(r, Math.min(60, (performance.now() - t) * 0.5))); if (mine !== job) return;
  }
  tell('done');
}
self.onmessage = (e) => {
  const m = e.data;
  if (m.t === 'load') loading = WebAssembly.instantiate(m.bytes, { wasi_snapshot_preview1: new Proxy({}, { get: () => () => 0 }), env: new Proxy({}, { get: () => () => 0 }) }).then(({ instance }) => { x = instance.exports; if (x._initialize) x._initialize(); });
  if (m.t === 'practise') practise(m).catch(() => {});
  if (m.t === 'rest') job++;
};
