import { CELL, CHH, CHW, CN, GN, MAP } from './data';
import { clamp } from './rng';

export const enum Surf { Grass, Dirt, Road, Field, Concrete, Rubble }
export type BKind = 'house' | 'hq' | 'barracks' | 'motor';

/** A building is a grid of voxel chunks, CHW wide and CHH tall. */
export interface Building {
  id: number; x: number; z: number; y: number;
  nx: number; ny: number; nz: number;
  hp: Float32Array; alive: number; total: number;
  kind: BKind; side: number; style: number; dead: boolean;
  /** 0..1 while under construction. */
  progress: number;
}
export interface Tree { x: number; z: number; s: number; kind: number; alive: boolean }
export interface Wall { x: number; z: number; dir: number; kind: number; alive: boolean }

export class Terrain {
  readonly h = new Float32Array(GN * GN);
  /** Obstacle height above ground per cell: walls, sandbags, rubble, trunks. Buildings are separate. */
  readonly obst = new Float32Array(CN * CN);
  readonly surf = new Uint8Array(CN * CN);
  readonly bld = new Int16Array(CN * CN).fill(-1);
  readonly buildings: Building[] = [];
  readonly trees: Tree[] = [];
  readonly walls: Wall[] = [];
  maxH = 0;
  /** Bumped on change so readers can refresh. */
  hRev = 0; bRev = 0; tRev = 0;
  /** Changed areas since the renderer last looked: x0,z0,x1,z1 in cells. */
  readonly dirty: [number, number, number, number][] = [];

  height(x: number, z: number): number {
    const gx = clamp(x / CELL, 0, CN - 0.001), gz = clamp(z / CELL, 0, CN - 0.001);
    const i = gx | 0, j = gz | 0, u = gx - i, v = gz - j, k = j * GN + i, h = this.h;
    return (h[k]! * (1 - u) + h[k + 1]! * u) * (1 - v) + (h[k + GN]! * (1 - u) + h[k + GN + 1]! * u) * v;
  }
  cell(x: number, z: number): number {
    const i = Math.floor(x / CELL), j = Math.floor(z / CELL);
    return i < 0 || j < 0 || i >= CN || j >= CN ? -1 : j * CN + i;
  }
  obstacle(x: number, z: number): number { const c = this.cell(x, z); return c < 0 ? 99 : this.obst[c]!; }
  buildingAt(x: number, z: number): Building | null {
    const c = this.cell(x, z); if (c < 0) return null;
    const b = this.bld[c]!; return b < 0 ? null : this.buildings[b]!;
  }
  chunkAt(b: Building, x: number, y: number, z: number): number {
    const i = Math.floor((x - b.x) / CHW), j = Math.floor((y - b.y) / CHH), k = Math.floor((z - b.z) / CHW);
    if (i < 0 || j < 0 || k < 0 || i >= b.nx || j >= b.ny || k >= b.nz) return -1;
    return (j * b.nz + k) * b.nx + i;
  }
  /** True when a point is inside ground or a standing chunk. */
  solid(x: number, y: number, z: number): boolean {
    if (y <= this.height(x, z)) return true;
    const b = this.buildingAt(x, z);
    if (!b || b.dead) return false;
    const c = this.chunkAt(b, x, y, z);
    return c >= 0 && b.hp[c]! > 0;
  }
  /** Highest solid point above a ground position. */
  top(x: number, z: number): number {
    const b = this.buildingAt(x, z);
    if (b && !b.dead) for (let j = b.ny - 1; j >= 0; j--) {
      const c = this.chunkAt(b, x, b.y + (j + 0.5) * CHH, z);
      if (c >= 0 && b.hp[c]! > 0) return b.y + (j + 1) * CHH;
    }
    return this.height(x, z);
  }
  addBuilding(x: number, z: number, nx: number, ny: number, nz: number, kind: BKind, side: number, style: number, hp: number): Building {
    x = Math.round(x / CELL) * CELL; z = Math.round(z / CELL) * CELL;
    const y = this.flatten(x - 3, z - 3, x + nx * CHW + 3, z + nz * CHW + 3);
    const n = nx * ny * nz;
    const b: Building = { id: this.buildings.length, x, z, y, nx, ny, nz, hp: new Float32Array(n).fill(hp), alive: n, total: n, kind, side, style, dead: false, progress: 1 };
    this.buildings.push(b);
    const i0 = x / CELL, j0 = z / CELL;
    for (let j = j0; j < j0 + nz * 2; j++) for (let i = i0; i < i0 + nx * 2; i++) if (i >= 0 && j >= 0 && i < CN && j < CN) {
      this.bld[j * CN + i] = b.id; this.obst[j * CN + i] = 0;
    }
    this.bRev++;
    return b;
  }
  /** Level a rectangle to its mean height with soft edges; returns that height. */
  flatten(x0: number, z0: number, x1: number, z1: number): number {
    const i0 = clamp(Math.floor(x0 / CELL), 0, CN), i1 = clamp(Math.ceil(x1 / CELL), 0, CN);
    const j0 = clamp(Math.floor(z0 / CELL), 0, CN), j1 = clamp(Math.ceil(z1 / CELL), 0, CN);
    let s = 0, n = 0;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { s += this.h[j * GN + i]!; n++; }
    const y = s / Math.max(1, n), e = 4;
    for (let j = Math.max(0, j0 - e); j <= Math.min(CN, j1 + e); j++) for (let i = Math.max(0, i0 - e); i <= Math.min(CN, i1 + e); i++) {
      const d = Math.max(i0 - i, i - i1, j0 - j, j - j1, 0) / (e + 1);
      const k = j * GN + i; this.h[k] = this.h[k]! * d + y * (1 - d);
    }
    this.touch(i0 - e, j0 - e, i1 + e, j1 + e);
    return y;
  }
  touch(i0: number, j0: number, i1: number, j1: number): void {
    this.hRev++;
    this.dirty.push([clamp(i0, 0, CN), clamp(j0, 0, CN), clamp(i1, 0, CN), clamp(j1, 0, CN)]);
  }
  private h0: Float32Array | null = null;
  /** Ground height as generated; craters cannot dig far below it. */
  floor(k: number): number { return this.h0 ? this.h0[k]! : 0; }
  finish(): void { this.h0 = this.h.slice(); let m = 0; for (const v of this.h) if (v > m) m = v; this.maxH = m; }
  inside(x: number, z: number, m = 2): boolean { return x > m && z > m && x < MAP - m && z < MAP - m; }
  /** Slope as rise over run. */
  slope(x: number, z: number): number {
    const a = this.height(x + 2, z) - this.height(x - 2, z), b = this.height(x, z + 2) - this.height(x, z - 2);
    return Math.hypot(a, b) / 4;
  }
}
