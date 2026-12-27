import { CN, NAV, NAVC } from './data';
import { type Terrain, Surf } from './terrain';
import { clamp } from './rng';

const N = NAV * NAV;
const SQ = Math.SQRT2;
const DX = [1, -1, 0, 0, 1, 1, -1, -1], DZ = [0, 0, 1, -1, 1, -1, 1, -1];

/** A* over a 4 m grid, with separate costs for people and vehicles. 255 is blocked. */
export class Nav {
  readonly cost = [new Uint8Array(N), new Uint8Array(N)] as const;
  private g = new Float32Array(N);
  private from = new Int32Array(N);
  private mark = new Uint32Array(N);
  private done = new Uint32Array(N);
  private run = 0;
  private heap = new Int32Array(N * 4);
  private key = new Float32Array(N * 4);
  private hn = 0;
  constructor(private t: Terrain) { this.rebuild(0, 0, NAV - 1, NAV - 1); }

  /** Recost cells; arguments are inclusive nav cells. */
  rebuild(i0: number, j0: number, i1: number, j1: number): void {
    const t = this.t;
    for (let j = clamp(j0, 0, NAV - 1); j <= clamp(j1, 0, NAV - 1); j++) for (let i = clamp(i0, 0, NAV - 1); i <= clamp(i1, 0, NAV - 1); i++) {
      let ob = 0, blocked = 0, road = 0, rub = 0;
      for (let b = 0; b < 2; b++) for (let a = 0; a < 2; a++) {
        const c = (j * 2 + b) * CN + i * 2 + a;
        ob = Math.max(ob, t.obst[c]!);
        const id = t.bld[c]!; if (id >= 0 && !t.buildings[id]!.dead) blocked = 1;
        if (t.surf[c] === Surf.Road || t.surf[c] === Surf.Concrete) road++;
        if (t.surf[c] === Surf.Rubble) rub++;
      }
      const s = t.slope((i + 0.5) * NAVC, (j + 0.5) * NAVC), k = j * NAV + i;
      const edge = i === 0 || j === 0 || i === NAV - 1 || j === NAV - 1;
      let ci = 10 + s * 22 + (ob > 0.3 ? 12 : 0) + (ob > 1.5 ? 25 : 0) - (road > 2 ? 2 : 0) + rub * 3;
      let cv = 14 + s * 60 + (ob > 0.3 ? 60 : 0) - (road > 2 ? 6 : 0) + rub * 12;
      if (blocked || edge || s > 1.3) ci = 255;
      if (blocked || edge || s > 0.62 || ob > 0.6) cv = 255;
      this.cost[0][k] = Math.min(ci, 255); this.cost[1][k] = Math.min(cv, 255);
    }
  }
  idx(x: number, z: number): number { return clamp(Math.floor(z / NAVC), 0, NAV - 1) * NAV + clamp(Math.floor(x / NAVC), 0, NAV - 1); }
  /** Nearest open cell to a point, or -1. */
  open(x: number, z: number, veh: number, r = 8): number {
    const ci = clamp(Math.floor(x / NAVC), 0, NAV - 1), cj = clamp(Math.floor(z / NAVC), 0, NAV - 1), c = this.cost[veh as 0 | 1];
    for (let d = 0; d <= r; d++) {
      let best = -1, bd = 1e9;
      for (let j = cj - d; j <= cj + d; j++) for (let i = ci - d; i <= ci + d; i++) {
        if (Math.max(Math.abs(i - ci), Math.abs(j - cj)) !== d || i < 0 || j < 0 || i >= NAV || j >= NAV) continue;
        if (c[j * NAV + i]! < 255) { const q = (i - ci) ** 2 + (j - cj) ** 2; if (q < bd) { bd = q; best = j * NAV + i; } }
      }
      if (best >= 0) return best;
    }
    return -1;
  }
  private push(i: number, k: number): void {
    let n = this.hn++; const h = this.heap, y = this.key;
    while (n > 0) { const p = (n - 1) >> 1; if (y[p]! <= k) break; h[n] = h[p]!; y[n] = y[p]!; n = p; }
    h[n] = i; y[n] = k;
  }
  private pop(): number {
    const h = this.heap, y = this.key, r = h[0]!, i = h[--this.hn]!, k = y[this.hn]!, m = this.hn;
    let n = 0;
    for (;;) { let c = n * 2 + 1; if (c >= m) break; if (c + 1 < m && y[c + 1]! < y[c]!) c++; if (y[c]! >= k) break; h[n] = h[c]!; y[n] = y[c]!; n = c; }
    h[n] = i; y[n] = k; return r;
  }
  /** Returns flat x,z waypoints, or null when unreachable. */
  find(x0: number, z0: number, x1: number, z1: number, veh: number): number[] | null {
    const c = this.cost[veh as 0 | 1], s = this.open(x0, z0, veh), e = this.open(x1, z1, veh, 12);
    if (s < 0 || e < 0) return null;
    const run = ++this.run, ei = e % NAV, ej = (e / NAV) | 0;
    this.hn = 0; this.g[s] = 0; this.mark[s] = run; this.from[s] = -1; this.push(s, 0);
    let ok = false;
    while (this.hn) {
      const n = this.pop();
      if (this.done[n] === run) continue;
      this.done[n] = run;
      if (n === e) { ok = true; break; }
      const i = n % NAV, j = (n / NAV) | 0, gn = this.g[n]!;
      for (let d = 0; d < 8; d++) {
        const a = i + DX[d]!, b = j + DZ[d]!;
        if (a < 0 || b < 0 || a >= NAV || b >= NAV) continue;
        const m = b * NAV + a, cm = c[m]!;
        if (cm === 255 || this.done[m] === run) continue;
        if (d > 3 && (c[j * NAV + a] === 255 || c[b * NAV + i] === 255)) continue;
        const q = gn + cm * (d > 3 ? SQ : 1);
        if (this.mark[m] === run && this.g[m]! <= q) continue;
        this.mark[m] = run; this.g[m] = q; this.from[m] = n;
        const dx = Math.abs(a - ei), dz = Math.abs(b - ej);
        this.push(m, q + 8 * (dx + dz - 0.586 * Math.min(dx, dz)));
        if (this.hn > this.heap.length - 9) return null;
      }
    }
    if (!ok) return null;
    const cells: number[] = [];
    for (let n = e; n >= 0; n = this.from[n]!) cells.push(n);
    cells.reverse();
    const out: number[] = [];
    let a = 0;
    while (a < cells.length - 1) {
      let b = Math.min(cells.length - 1, a + 14);
      while (b > a + 1 && !this.clear(cells[a]!, cells[b]!, c)) b--;
      const n = cells[b]!; out.push(((n % NAV) + 0.5) * NAVC, (((n / NAV) | 0) + 0.5) * NAVC); a = b;
    }
    if (this.idx(x1, z1) === e) { if (out.length) { out[out.length - 2] = x1; out[out.length - 1] = z1; } else out.push(x1, z1); }
    return out;
  }
  /** Straight line that does not cross worse ground than its ends. */
  private clear(a: number, b: number, c: Uint8Array): boolean {
    const ax = a % NAV, az = (a / NAV) | 0, bx = b % NAV, bz = (b / NAV) | 0;
    const lim = Math.max(c[a]!, c[b]!) + 4, n = Math.max(Math.abs(bx - ax), Math.abs(bz - az)) * 2;
    for (let i = 1; i < n; i++) {
      const x = ax + 0.5 + ((bx - ax) * i) / n, z = az + 0.5 + ((bz - az) * i) / n;
      for (let q = 0; q < 4; q++) { const v = c[Math.floor(z + (q & 1 ? 0.3 : -0.3)) * NAV + Math.floor(x + (q & 2 ? 0.3 : -0.3))]!; if (v > lim) return false; }
    }
    return true;
  }
}
