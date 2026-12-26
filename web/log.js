// Favourite cars, best times and the last five races, kept on this device.
const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch (_) { return fallback; } };
const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) {} };
const map = (key) => { const v = read(key, {}); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; };
const list = (key) => { const v = read(key, []); return Array.isArray(v) ? v : []; };

export class RaceLog {
  constructor() {
    this.stars = new Set(list('fo-stars').filter((x) => typeof x === 'string')); this.best = map('fo-best');
    this.races = list('fo-races').filter((r) => r && typeof r.me === 'string' && typeof r.rival === 'string' && typeof r.result === 'string').slice(0, 5);
  }
  star(name) { if (!this.stars.delete(name)) this.stars.add(name); write('fo-stars', [...this.stars]); }
  // Seconds against the old best (negative is faster), or null for a first time.
  time(car, race, seconds) {
    const key = `${car}/${race}`, old = this.best[key], known = Number.isFinite(old) && old > 0;
    if (!known || seconds < old) { this.best[key] = seconds; write('fo-best', this.best); }
    return known ? seconds - old : null;
  }
  add(me, rival, result, time) { this.races.unshift({ me, rival, result, time: String(time) }); this.races.length = Math.min(5, this.races.length); write('fo-races', this.races); }
  text() { return this.races.map((r) => `${r.result} · ${r.me} ${r.time || ''} · ${r.rival}`).join('\n'); }
}
