const CACHE = 'firing-order-v10';
const key = (path) => new URL(path, typeof document === 'undefined' ? self.location.href : document.baseURI).href;
export async function cachedFetch(path, options = {}) {
  const url = key(path); let cache = null;
  try { if (typeof caches !== 'undefined') cache = await caches.open(CACHE); } catch (_) {}
  if (cache) { try { const old = await cache.match(url); if (old) return old; } catch (_) {} }
  const response = await fetch(url, options); if (cache && response.ok) { try { await cache.put(url, response.clone()); } catch (_) {} }
  return response;
}
export async function cacheImpulse(space, rate, buffer) {
  if (typeof caches === 'undefined') return;
  try { const c = await caches.open(CACHE), url = key(`ir/${space}-${rate}.pcm`); if (await c.match(url)) return; const n = buffer.length, bytes = new ArrayBuffer(n * 8), data = new Float32Array(bytes); for (let ch = 0; ch < 2; ch++) data.set(buffer.getChannelData(ch), ch * n); await c.put(url, new Response(bytes, { headers: { 'Content-Type': 'application/octet-stream' } })); } catch (_) {}
}
export async function readImpulse(space, rate) {
  if (typeof caches === 'undefined') return null;
  try { const c = await caches.open(CACHE), r = await c.match(key(`ir/${space}-${rate}.pcm`)); return r ? new Float32Array(await r.arrayBuffer()) : null; } catch (_) { return null; }
}
export async function offlineReady(core) {
  if (!('serviceWorker' in navigator)) return false;
  try {
    const reg = await navigator.serviceWorker.register(new URL('sw.js', document.baseURI), { scope: new URL('./', document.baseURI).pathname }); await navigator.serviceWorker.ready;
    if (!reg.active || !('caches' in globalThis)) return false;
    const cache = await caches.open(CACHE), shell = await cache.match(key('index.html')), selected = core ? await cache.match(key(core)) : null;
    return !!shell && (!core || !!selected);
  } catch (_) { return false; }
}
export { CACHE };
