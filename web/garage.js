// What the page remembers between visits: settings, favourites and race bests. All of it stays in this browser.
const PREFIX = 'fo-garage-';
export function load(name, fallback) { try { const v = JSON.parse(localStorage.getItem(PREFIX + name)); return v && typeof v === 'object' ? v : fallback; } catch (_) { return fallback; } }
export function save(name, value) { try { localStorage.setItem(PREFIX + name, JSON.stringify(value)); return true; } catch (_) { return false; } }

// Cars are kept by name, so new engines in the list never move a favourite.
export function carKey(i, names, builds) { const name = i < 0 ? builds[-i - 1] : names[i]; return name ? `${i < 0 ? 'build' : 'car'}=${encodeURIComponent(name)}` : ''; }
export function carIndex(key, names, builds) {
  const m = /^#?(car|build)=(.+)$/.exec(key || ''); if (!m) return null;
  let name; try { name = decodeURIComponent(m[2]); } catch (_) { return null; }
  const n = (m[1] === 'build' ? builds : names).indexOf(name); return n < 0 ? null : m[1] === 'build' ? -n - 1 : n;
}

// Keeps only values the page knows, so an old or damaged save cannot break it.
export function cleanSettings(s, { mics, spaces, layers, rivals }) {
  const out = {}, range = (v, lo, hi) => typeof v === 'number' && v >= lo && v <= hi;
  if (typeof s.car === 'string') out.car = s.car;
  if (range(s.volume, 0, 100)) out.volume = s.volume;
  for (const k of ['traction', 'crackle']) if (typeof s[k] === 'boolean') out[k] = s[k];
  if ([0, 1, 2].includes(s.valve)) out.valve = s.valve;
  if ([1, 2, 3, 4, 5, 6].includes(s.exhaust)) out.exhaust = s.exhaust;
  if (mics.includes(s.mic)) out.mic = s.mic;
  if (spaces.includes(s.space)) out.space = s.space;
  if (range(s.wet, 0, 1)) out.wet = s.wet;
  if (rivals.includes(s.rival)) out.rival = s.rival;
  out.layers = {}; for (const k of layers) if (range(s.layers?.[k], 0, 1)) out.layers[k] = s.layers[k];
  return out;
}

export function bestKey(car, mode, dist) { return `${car}|${mode}${mode === 'sprint' || mode === 'sprint200' || mode === 'roll130' ? '' : `|${Math.round(dist)}`}`; }
export function noteBest(bests, key, seconds) {   // { best, isNew }
  if (!(seconds > 0) || !Number.isFinite(seconds)) return { best: bests[key] || 0, isNew: false };
  const old = bests[key], isNew = !(old > 0) || seconds < old - 0.0005; if (isNew) bests[key] = Math.round(seconds * 1000) / 1000;
  return { best: bests[key], isNew };
}

// Gas on and off, in seconds: two blips, a quick double, then a pull to the limiter.
export const REV_SHOW = [[0, 1], [0.3, 0], [1.0, 1], [1.3, 0], [2.0, 1], [2.18, 0], [2.4, 1], [2.58, 0], [3.3, 1], [5.2, 0], [6.2, null]];
