// What the rival knows about one car, as the page, the worklet and the save file see it.
const FIELDS = ['launch', 'shift', 'feet', 'best', 'runs'];
export const FRESH = { launch: 1, shift: 0, feet: 0, best: 0, runs: 0 };
export function cleanHabits(h) { const out = { ...FRESH }; if (h && typeof h === 'object') for (const k of FIELDS) if (Number.isFinite(h[k])) out[k] = h[k]; return out; }
export function readHabits(get) { return Object.fromEntries(FIELDS.map((k, i) => [k, get(i)])); }
export function rivalLine(h, busy = '') {
  const known = h.runs > 0 ? `${h.runs} run${h.runs === 1 ? '' : 's'}${h.best > 0 ? ` · best ${h.best.toFixed(2)} s` : ''}` : 'new to this car';
  return `RIVAL · ${known}${busy ? ` · ${busy}` : ''}`;
}
export function practiceWords(trying, rpm) { return trying === 0 ? `learning: launch ${Math.round(rpm)} rpm` : trying === 1 ? `learning: shift at ${Math.round(rpm)} rpm` : trying === 2 ? 'learning: wheelspin' : 'warming up'; }
