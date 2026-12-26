import { execFileSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';

const root = new URL('./', import.meta.url), base = process.env.FO_BASE || 'e5a78e5e02cb5eab2cd8398ec211489462a842a9';
const runtime = ['index.html', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'app.js', 'worklet.js', 'audio-dsp.js', 'audio-graph.js', 'driveby.js', 'haptics.js', 'street.js', 'street-audio.js', 'street-threads.js', 'street-worker.js', 'cache.js', 'sw.js'];
const vendor = (await readdir(new URL('vendor/wasi-shim/', root))).filter((f) => f.endsWith('.js')).map((f) => `vendor/wasi-shim/${f}`);
const gzip = (b) => gzipSync(b, { level: 9 }).length;
const size = (b) => ({ raw: b.length, gzip: gzip(b) });
const sum = (a) => a.reduce((s, v) => ({ raw: s.raw + v.raw, gzip: s.gzip + v.gzip }), { raw: 0, gzip: 0 });
const current = async (f) => readFile(new URL(f, root));
const old = (f) => { try { return execFileSync('git', ['show', `${base}:web/${f}`], { cwd: new URL('../', root), stdio: ['ignore', 'pipe', 'ignore'] }); } catch (_) { return Buffer.alloc(0); } };
const beforeFiles = [...runtime, ...vendor].filter((f) => old(f).length), afterFiles = [...runtime, ...vendor];
const beforeWasm = process.env.BASELINE_WASM ? await readFile(process.env.BASELINE_WASM) : await current('firing-order-core.wasm');
const scalarWasm = await current('firing-order-core.wasm'); let afterWasm = scalarWasm; try { afterWasm = await current('firing-order-core-simd.wasm'); } catch (_) {}
let threadWasm = Buffer.alloc(0); try { threadWasm = await current('street-dsp.wasm'); } catch (_) {}
const before = sum([size(beforeWasm), ...beforeFiles.map((f) => size(old(f)))]);
const afterRuntime = sum([size(afterWasm), ...await Promise.all(afterFiles.map(async (f) => size(await current(f))))]);
const manifest = await current('samples/manifest.json'), config = JSON.parse(manifest), packs = {}, recordedPacks = {}, unique = new Map();
for (const [family, cfg] of Object.entries(config.families || {})) packs[family] = sum(await Promise.all(Object.values(cfg.states).map(async (s) => size(await current(`samples/${s.file}`)))));
for (const [id, cfg] of Object.entries(config.packs || {})) {
  const states = await Promise.all(Object.values(cfg.states).map(async (s) => { const file = `samples/${s.file}`; if (!unique.has(file)) unique.set(file, size(await current(file))); return unique.get(file); })); recordedPacks[id] = sum(states);
}
const legacy = sum(Object.values(packs)), recorded = sum([...unique.values()]), all = sum([legacy, recorded]), after = sum([afterRuntime, size(manifest), all]);
console.log(JSON.stringify({ base, baselineWasm: process.env.BASELINE_WASM || 'current (set BASELINE_WASM for an exact before comparison)', before, afterRuntime, scalarFallback: size(scalarWasm), simdCore: size(afterWasm), threads: size(threadWasm), afterWithThreads: sum([afterRuntime, size(threadWasm)]), afterWithThreadsAndPacks: sum([afterRuntime, size(threadWasm), size(manifest), all]), manifest: size(manifest), packs, recordedPacks, uniqueRecordedFiles: unique.size, legacyPacks: legacy, recorded, allPacks: all, after, addedRuntime: { raw: afterRuntime.raw - before.raw, gzip: afterRuntime.gzip - before.gzip }, addedWithThreads: { raw: afterRuntime.raw + threadWasm.length - before.raw, gzip: afterRuntime.gzip + gzip(threadWasm) - before.gzip }, addedSite: { raw: after.raw - before.raw, gzip: after.gzip - before.gzip } }, null, 2));
