// Live tune controls; main-thread and worklet both get the same commands.
const $ = (id) => document.getElementById(id);
const groups = [
  ['ENGINE', [[0,'Bore','mm',50,150,0.1],[1,'Stroke','mm',50,150,0.1],[2,'Compression',':1',6,18,0.1],[3,'Cam overlap','°',0,40,1],[4,'Idle','rpm',350,1800,25],[5,'Redline','rpm',2000,12500,50],[6,'Idle lope','%',0,1,0.05],[7,'Flywheel','×',0.4,2.5,0.05],[8,'Throttle','×',0.2,2.5,0.05],[9,'Rev hang','%',0,1,0.05]]],
  ['INDUCTION', [[10,'Boost','bar',0,4,0.05],[11,'Turbo size','×',0.5,2.5,0.05],[12,'Pulley','×',0.5,2,0.05],[13,'Intercooler','×',0.5,1.5,0.05],[14,'Anti-lag','%',0,1,0.05],[15,'Two-step','rpm',0,9000,100],[16,'Launch boost','bar',0,4,0.05],[17,'Nitrous','%',0,0.75,0.05]]],
  ['FUEL / EXHAUST', [[18,'AFR',':1',9,18,0.1],[19,'Timing','°',-15,30,1],[20,'Fuel','',0,3,1],[21,'Limiter','rpm',0,12500,50],[22,'Crackle','%',0,1,0.05],[23,'Exhaust','×',0.25,2,0.05],[24,'Intake','×',0.25,2,0.05]]],
  ['CHASSIS', [[25,'Tire circumference','m',0,3,0.01],[26,'Grip','×',0.3,2,0.05],[27,'Mass','×',0.5,2,0.05],[28,'Front weight','%',0.25,0.75,0.01],[29,'Drag / CdA','×',0.35,2,0.05],[30,'Suspension','×',0.3,2,0.05],[31,'Squat','×',0,2,0.05],[32,'Wheelspin','×',0,2,0.05]]],
  ['TRANSMISSION', [[33,'Final drive',':1',0,8,0.01],[34,'Shift time','s',0.04,1.5,0.01],[35,'Clutch bite','%',0.05,0.95,0.01],[36,'Converter stall','rpm',0,6500,100],[37,'Launch fraction','%',0,1,0.01],[38,'Auto up','%',0.45,0.99,0.01],[39,'Auto down','%',0.20,0.85,0.01]]],
  ['AUDIO', [[40,'Microphone','',0,2,1],[41,'Reverb wet','%',0,1,0.05],[42,'Rival volume','×',0,2,0.05]]],
  ['GEAR RATIOS', Array.from({length: 12}, (_, i) => [100 + i, `Gear ${i + 1}`, ':1', 0.25, 8, 0.01])],
];
const fields = new Map(groups.flatMap(([, list]) => list.map((f) => [f[0], f])));
const presets = {
  Stock: {}, Street: { 8:1.1, 9:0.15, 14:0.1, 22:0.35, 26:1.03, 32:0.85, 38:0.93 },
  Track: { 7:0.75, 8:1.3, 9:0.05, 14:0.2, 22:0.25, 26:1.15, 27:0.9, 29:0.85, 30:1.2, 31:0.7, 32:0.8, 34:0.13, 38:0.97, 39:0.62 },
  Drag: { 7:0.8, 8:1.4, 9:0.05, 14:0.3, 15:4500, 16:0.8, 22:0.6, 26:1.25, 27:0.92, 29:0.75, 30:1.3, 31:1.5, 32:1.3, 34:0.09, 36:3500, 37:0.55, 38:0.97 },
  Drift: { 7:0.75, 8:1.3, 9:0.35, 14:0.35, 22:0.6, 26:0.8, 27:0.92, 28:0.53, 29:0.9, 30:0.8, 31:0.8, 32:1.45, 34:0.17, 38:0.92 },
  Sleeper: { 8:1.05, 9:0.12, 14:0.05, 22:0.12, 23:0.65, 26:1.05, 27:1.03, 32:0.8, 38:0.90 },
  'Max Effort': { 7:0.65, 8:1.6, 9:0.02, 11:1.3, 13:1.25, 14:0.65, 15:5000, 16:1.5, 17:0.3, 18:11.8, 19:8, 20:2, 22:0.8, 26:1.3, 27:0.8, 29:0.65, 30:1.4, 31:1.3, 32:1.3, 34:0.08, 38:0.98 },
};
const key = (i) => `firing-order-tune-v1:${i}`;
const encode = (text) => btoa(Array.from(new TextEncoder().encode(text), (x) => String.fromCharCode(x)).join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const decode = (text) => new TextDecoder().decode(Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (x) => x.charCodeAt(0)));
function format(k, v) { if (k === 20) return ['Pump','93','E85','Race'][v] || 'Pump'; if (k === 40) return ['EXH','INT','CAB'][v] || 'EXH'; const f = fields.get(k); if (!f) return String(v); if (f[2] === '%') return `${Math.round(v * 100)}%`; if (k === 4 || k === 5 || k === 15 || k === 21 || k === 36) return `${Math.round(v)}`; return `${Number(v).toFixed(f[4] < 0.1 ? 2 : 1)}${f[2] === '×' ? '×' : f[2] === ':1' ? ':1' : f[2] === '°' ? '°' : f[2] === 's' ? 's' : ''}`; }
function draw(points, peak, rpm, red) {
  const graph = Array.from({ length: 6 }, () => Array.from({ length: 41 }, () => ' '));
  for (const [i, p] of points.entries()) { const x = Math.round(i * 40 / Math.max(1, points.length - 1)), y = Math.round((1 - p / Math.max(1, peak)) * 5); graph[Math.max(0, Math.min(5, y))][x] = '·'; if (i > 0) { const old = Math.round((1 - points[i - 1] / Math.max(1, peak)) * 5); const a = Math.min(old, y), b = Math.max(old, y); for (let j = a; j <= b; j++) graph[Math.max(0, Math.min(5, j))][x] = '·'; } }
  if (rpm > 0) { const x = Math.min(40, Math.round(rpm / Math.max(1, red || 1) * 40)); graph[5][x] = '|'; }
  return graph.map((r, i) => `${i === 0 ? String(Math.round(peak)).padStart(4) : '    '} |${r.join('')}|`).join('\n');
}
export class TunePage {
  constructor({ ex, read, send, audio }) { this.ex = ex; this.read = read; this.send = send; this.audio = audio; this.values = {}; this.base = {}; this.current = 0; this.inputs = new Map(); this.last = ''; this.make(); this.bind(); }
  make() {
    const root = $('tuneGroups');
    for (const [name, list] of groups) { const section = document.createElement('section'); section.className = 'tune-group'; const title = document.createElement('h3'); title.textContent = name; section.append(title); for (const [k, label, unit, min, max, step] of list) { const row = document.createElement('div'); row.className = 'tune-field'; const l = document.createElement('label'); l.htmlFor = `tune-${k}`; l.textContent = label; const input = document.createElement('input'); input.type = 'range'; input.id = `tune-${k}`; input.min = min; input.max = max; input.step = step; input.dataset.key = k; input.setAttribute('aria-label', label); const out = document.createElement('output'); out.htmlFor = input.id; row.append(l, input, out); section.append(row); this.inputs.set(k, { input, out, row }); } root.append(section); }
    for (const [k, { input }] of this.inputs) input.addEventListener('input', () => this.change(k, Number(input.value)));
  }
  select(i, preserve = false) { const previous = preserve && i === this.current ? this.values : null; this.current = i; this.base = {}; for (const k of fields.keys()) { const v = this.ex.fo_tune_get ? this.ex.fo_tune_get(k) : 0; this.base[k] = v; } this.values = previous || this.load(false) || {}; this.apply(false); this.update(); const meta = $('tuneMeta'); if (meta) { if (i < 0 && this.ex.fo_build_tuned && this.ex.fo_build_tuned(-i - 1)) { const text = (k) => this.read(this.ex.fo_build_text(-i - 1, k)); meta.textContent = [text(0), text(1), text(2), text(3), text(5), text(4)].filter(Boolean).join(' · '); } else if (i < 0 && this.ex.fo_build_stock && this.ex.fo_build_stock(-i - 1) >= 0) { const text = (k) => this.read(this.ex.fo_build_text(-i - 1, k)); meta.textContent = [text(0), text(1), text(2)].filter(Boolean).join(' · '); } else meta.textContent = this.read(this.ex.fo_spec_text(5)); } }
  apply(clear = true) { if (clear) for (const [k, v] of Object.entries(this.base)) { this.send(Number(k), v); if (Number(k) >= 40 && Number(k) <= 42) this.audio(Number(k), v); } for (const [k, v] of Object.entries(this.values)) { this.send(Number(k), v); if (Number(k) >= 40 && Number(k) <= 42) this.audio(Number(k), v); } }
  replay() { for (const [k, v] of Object.entries(this.values)) { this.send(Number(k), v); if (Number(k) >= 40 && Number(k) <= 42) this.audio(Number(k), v); } }
  rival(i) { try { const raw = localStorage.getItem(key(i)); return raw ? JSON.parse(raw).values || {} : {}; } catch (_) { return {}; } }
  change(k, v) { this.values[k] = v; this.send(k, v); if (k >= 40 && k <= 42) this.audio(k, v); this.update(k); this.status('LIVE · change applied'); }
  update(changed) {
    const gears = this.ex.fo_gears ? this.ex.fo_gears() : 6;
    for (const [k, { input, out, row }] of this.inputs) { const value = this.values[k] ?? this.base[k] ?? 0; if (k >= 100) row.hidden = k - 100 >= gears || !value; if (changed !== undefined && changed !== k) continue; if (k === 40) { input.min = 0; input.max = 2; input.step = 1; } if (k === 18 && !value) input.value = 13.1; else input.value = value; out.textContent = format(k, value); }
  }
  status(text) { $('tuneStatus').textContent = text; }
  bind() {
    $('tunePreset').addEventListener('change', (e) => { const p = presets[e.target.value]; if (!p) return; this.values = { ...p }; if (e.target.value === 'Stock') this.values = {}; this.apply(true); this.update(); this.status(`${e.target.value.toUpperCase()} · preset applied`); });
    $('tuneReset').addEventListener('click', () => { this.values = {}; this.apply(true); this.update(); $('tunePreset').value = ''; this.status('RESET · stock values restored'); });
    $('tuneSave').addEventListener('click', () => { try { localStorage.setItem(key(this.current), JSON.stringify({ values: this.values, time: Date.now() })); this.status('SAVED · this car / build'); } catch (_) { this.status('SAVE FAILED · browser storage unavailable'); } });
    $('tuneLoad').addEventListener('click', () => { const v = this.load(true); if (v) { this.values = v; this.apply(true); this.update(); this.status('LOADED · saved tune'); } });
    $('tuneShare').addEventListener('click', () => { const code = `FO1-${encode(JSON.stringify({ i:this.current, v:this.values }))}`; $('tuneCode').value = code; if (navigator.clipboard) navigator.clipboard.writeText(code).then(() => this.status('SHARED · code copied')).catch(() => this.status('SHARED · select and copy the code')); else this.status('SHARED · select and copy the code'); });
    $('tuneImport').addEventListener('click', () => { try { const raw = $('tuneCode').value.trim().replace(/^FO1-/, ''), parsed = JSON.parse(decode(raw)); if (!parsed || !parsed.v || typeof parsed.v !== 'object') throw new Error(); this.values = {}; for (const [k, v] of Object.entries(parsed.v)) if (fields.has(Number(k)) && Number.isFinite(v)) this.values[k] = Math.max(fields.get(Number(k))[3], Math.min(fields.get(Number(k))[4], v)); this.apply(true); this.update(); this.status(`IMPORTED · ${parsed.i === this.current ? 'same car' : 'applied to current car'}`); } catch (_) { this.status('INVALID CODE · expected FO1-…'); } });
  }
  load(report) { try { const raw = localStorage.getItem(key(this.current)); if (!raw) { if (report) this.status('NO SAVE · use SAVE first'); return null; } const d = JSON.parse(raw); return d && d.values && typeof d.values === 'object' ? d.values : null; } catch (_) { if (report) this.status('LOAD FAILED · browser storage unavailable'); return null; } }
  tick(t) {
    const x = this.ex, spec = (i) => x.fo_spec_info ? x.fo_spec_info(i) : 0;
    const count = x.fo_curve_count ? x.fo_curve_count() : 0, points = [], torques = [];
    for (let i = 0; i < count; i++) { const rpm = x.fo_curve(i, 0), tq = x.fo_curve(i, 2); if (rpm && tq) { points.push([rpm, tq]); torques.push(tq); } }
    const power = spec(28) || spec(3), torque = spec(29) || spec(5), pRpm = spec(4), tRpm = spec(6), hpNow = (t.nm || 0) * (t.rpm || 0) / 7127, ratio = (spec(27) || 1);
    const idle = this.values[4] || spec(25) || 800, redline = this.values[5] || spec(26) || 6500;
    const sampled = Array.from({ length: 41 }, (_, i) => { const r = idle + i * (redline - idle) / 40; let tq = torque; for (let j = 1; j < points.length; j++) if (r <= points[j][0]) { const a = points[j - 1], b = points[j]; tq = a[1] + (b[1] - a[1]) * Math.max(0, Math.min(1, (r - a[0]) / (b[0] - a[0]))); break; } if (points.length && r > points.at(-1)[0]) tq = points.at(-1)[1]; return tq * r / 7127; });
    const peak = Math.max(power || 0, ...sampled); const baselineMass = spec(31) > 0 ? spec(31) : this.current < 0 && x.fo_build_mass ? x.fo_build_mass(-this.current - 1) : 1400, baselineGrip = spec(32) > 0 ? spec(32) : 0.9; const mass = baselineMass * (this.values[27] || 1), grip = baselineGrip * (this.values[26] || 1);
    const zero = power > 0 ? Math.sqrt(2 * 26.8224 / Math.min(12, Math.max(3, grip * 9.81 * 0.65 * Math.pow(power / Math.max(150, mass), 0.32)))) : 0;
    const quarter = zero ? zero * 2.65 + 1.2 : 0; const rpm = t.rpm || 0;
    const text = `HP ${Math.round(power)} @ ${Math.round(pRpm)} | TQ ${Math.round(torque)} Nm @ ${Math.round(tRpm)}\n${draw(sampled, peak, rpm, redline)}\n     ${Math.round(idle)}${' '.repeat(27)}${Math.round(redline)} RPM\nNOW ${Math.round(hpNow)} HP / ${Math.round(t.nm || 0)} Nm | 0–60 ${zero.toFixed(2)}s | 1/4 ${quarter.toFixed(2)}s (est)\nMODEL ×${ratio.toFixed(2)} | ${this.read(x.fo_spec_text(0)) || 'ENGINE'} | ${this.read(x.fo_spec_text(1)) || 'FIRING'}`;
    if (text !== this.last) { $('tuneDyno').textContent = text; this.last = text; }
  }
}
