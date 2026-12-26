const CACHE = 'firing-order-v18';
const SHELL = ['index.html', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'app.js', 'worklet.js', 'audio-dsp.js', 'audio-graph.js', 'tune.js', 'driveby.js', 'haptics.js', 'street.js', 'garage.js', 'garage-worker.js', 'habits.js', 'log.js', 'street-audio.js', 'street-threads.js', 'street-worker.js', 'cache.js', 'vendor/wasi-shim/index.js', 'vendor/wasi-shim/wasi.js', 'vendor/wasi-shim/wasi_defs.js', 'vendor/wasi-shim/fd.js', 'vendor/wasi-shim/fs_mem.js', 'vendor/wasi-shim/fs_opfs.js', 'vendor/wasi-shim/strace.js'];
self.addEventListener('install', (e) => { e.waitUntil((async () => { const c = await caches.open(CACHE); await c.addAll(SHELL.map((p) => new URL(p, self.location.href).href)); await self.skipWaiting(); })()); });
self.addEventListener('activate', (e) => { e.waitUntil((async () => { for (const k of await caches.keys()) if (k.startsWith('firing-order-') && k !== CACHE) await caches.delete(k); await self.clients.claim(); })()); });
self.addEventListener('fetch', (e) => {
  const r = e.request, u = new URL(r.url); if (r.method !== 'GET' || u.origin !== self.location.origin || u.pathname.includes('/samples/')) return;
  if (r.mode === 'navigate') { e.respondWith(fetch(r).catch(() => caches.match(new URL('index.html', self.location.href).href))); return; }
  e.respondWith((async () => { const c = await caches.open(CACHE), hit = await c.match(r); if (hit) return hit; const response = await fetch(r); if (response.status === 200 && (/\.(js|wasm|json|webmanifest|svg|png|pcm)$/.test(u.pathname))) c.put(r, response.clone()); return response; })());
});
