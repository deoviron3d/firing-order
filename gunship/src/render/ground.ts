import * as THREE from 'three';
import { CELL, CN, GN, MAP, VIS } from '../sim/data';
import { fbm, noise2 } from '../sim/rng';
import { Surf } from '../sim/terrain';
import { type World } from '../sim/world';
import { AU, patch, U } from './shared';

const TILE = 64, T = CN / TILE, A = 1024, GD = 256, PB = 64;
const FRAG = `
  vec2 q1=mat2(.8,.6,-.6,.8)*vWP.xz,q2=mat2(.45,.893,-.893,.45)*vWP.xz;vec3 n1=texture2D(uNoise,q1*.0171).rgb,n2=texture2D(uNoise,q2*.093).rgb;float n3=mix(texture2D(uNoise,q1*.083).a,texture2D(uNoise,q2*.21).a,.5);
  vec3 alb=texture2D(uAlb,muv+(n2.rg-.5)*.0016).rgb;
  float slo=1.-normalize(vNormal2).y;
  alb=mix(alb,vec3(.17,.155,.135),smoothstep(.13,.34,slo+(n2.g-.5)*.18));
  alb*=(.72+n1.r*.56)*(.8+n2.b*.4)*(.78+n3*.44);
  vec4 gd=texture2D(uGround,muv+(n2.rg-.5)*.004);
  alb=mix(alb,vec3(.032,.027,.023)*(.7+n3*.8),smoothstep(.1,.85,gd.g+(n2.b-.5)*.55+(n1.g-.5)*.2)*.86);
  alb=mix(alb,vec3(.21,.175,.13)*(.6+n3*.7),smoothstep(.02,.16,gd.g+(n2.r-.5)*.12)*(1.-smoothstep(.2,.5,gd.g))*.6);
  alb=mix(alb,vec3(.15,.14,.13)*(.5+n3),smoothstep(.3,.7,gd.b)*.7);
  diffuseColor.rgb=alb; heat=.10+n1.g*.09+n2.r*.03+gd.r*(.75+n3*.5);`;

/** Terrain mesh plus the textures that describe the ground: albedo, scorch, heat, visibility, probes. */
export class Ground {
  readonly group = new THREE.Group();
  private tiles: THREE.Mesh[] = [];
  private data = new Uint8Array(GD * GD * 4); private dataTex: THREE.DataTexture;
  private heat = new Float32Array(GD * GD); private hot = false; private dirtyData = true;
  private visTex: THREE.DataTexture; private vis = new Uint8Array(VIS * VIS); private visF = new Float32Array(VIS * VIS);
  // Half floats: phones cannot filter full-float textures.
  private probe = new Uint16Array(PB * PB * 4); private probeTex: THREE.DataTexture; private hm = new Uint16Array(CN * CN); private hmTex: THREE.DataTexture;
  private pAlb = new Float32Array(PB * PB * 3); private emit = new Float32Array(PB * PB * 3); private prop = new Float32Array(PB * PB * 3); private pSky = new Float32Array(PB * PB); private pSun = new Float32Array(PB * PB);
  /** Unlit diorama edge, dimmed with the daylight. */
  readonly edge = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
  readonly canvas: HTMLCanvasElement;
  constructor(private w: World, scene: THREE.Scene, relief: boolean, private slow: boolean) {
    const alb = this.albedo(); this.canvas = this.miniature(alb.image.data as Uint8Array);
    const mat = patch(new THREE.MeshLambertMaterial(), FRAG, false), pre = mat.onBeforeCompile;
    mat.onBeforeCompile = (s, r) => {
      pre.call(mat, s, r); s.uniforms.uAlb = { value: alb };
      s.vertexShader = s.vertexShader.replace('varying vec3 vWP;', 'varying vec3 vWP;varying vec3 vNormal2;').replace('#include <project_vertex>', '#include <project_vertex>\nvNormal2=normal;');
      s.fragmentShader = s.fragmentShader.replace('varying vec3 vWP;', 'varying vec3 vWP;varying vec3 vNormal2;uniform sampler2D uAlb;');
    };
    for (let j = 0; j < T; j++) for (let i = 0; i < T; i++) {
      const n = TILE + 1, g = new THREE.BufferGeometry(), idx = new Uint16Array(TILE * TILE * 6); let q = 0;
      for (let b = 0; b < TILE; b++) for (let a = 0; a < TILE; a++) { const k = b * n + a; if ((a ^ b) & 1) { idx[q++] = k; idx[q++] = k + n; idx[q++] = k + 1; idx[q++] = k + 1; idx[q++] = k + n; idx[q++] = k + n + 1; } else { idx[q++] = k; idx[q++] = k + n; idx[q++] = k + n + 1; idx[q++] = k; idx[q++] = k + n + 1; idx[q++] = k + 1; } }
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * n * 3), 3)); g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(n * n * 3), 3));
      g.setAttribute('aVx', new THREE.BufferAttribute(new Float32Array(n * n * 2), 2)); g.setIndex(new THREE.BufferAttribute(idx, 1));
      const m = new THREE.Mesh(g, mat); m.receiveShadow = true; m.castShadow = relief; this.tiles.push(m); this.group.add(m); this.fill(i, j, 0, 0, TILE, TILE); g.computeBoundingSphere();
    }
    this.skirt();
    scene.add(this.group);
    this.dataTex = new THREE.DataTexture(this.data, GD, GD); this.dataTex.magFilter = this.dataTex.minFilter = THREE.LinearFilter;
    this.visTex = new THREE.DataTexture(this.vis, VIS, VIS, THREE.RedFormat); this.visTex.magFilter = this.visTex.minFilter = THREE.LinearFilter;
    this.probeTex = new THREE.DataTexture(this.probe, PB, PB, THREE.RGBAFormat, THREE.HalfFloatType); this.probeTex.magFilter = this.probeTex.minFilter = THREE.LinearFilter;
    U.uGround.value = this.dataTex; U.uVis.value = this.visTex; U.uProbe.value = this.probeTex;
    this.hmTex = new THREE.DataTexture(this.hm, CN, CN, THREE.RedFormat, THREE.HalfFloatType); this.hmTex.magFilter = this.hmTex.minFilter = THREE.LinearFilter; this.hmTex.needsUpdate = true; AU.uHm.value = this.hmTex;
    this.bake(alb.image.data as Uint8Array); for (let i = 0; i < 6; i++) this.probes(1, 1); w.t.dirty.length = 0;
  }
  private fill(i: number, j: number, a0: number, b0: number, a1: number, b1: number): void {
    const m = this.tiles[j * T + i]!, p = m.geometry.getAttribute('position') as THREE.BufferAttribute, nn = m.geometry.getAttribute('normal') as THREE.BufferAttribute, P = p.array as Float32Array, N = nn.array as Float32Array, h = this.w.t.h, n = TILE + 1;
    for (let b = b0; b <= b1; b++) for (let a = a0; a <= a1; a++) {
      const gi = i * TILE + a, gj = j * TILE + b, k = gj * GN + gi, o = (b * n + a) * 3;
      const l = h[gi > 0 ? k - 1 : k]!, r = h[gi < CN ? k + 1 : k]!, u = h[gj > 0 ? k - GN : k]!, d = h[gj < CN ? k + GN : k]!;
      P[o] = gi * CELL; P[o + 1] = h[k]!; P[o + 2] = gj * CELL;
      const nx = l - r, nz = u - d, q = 1 / Math.hypot(nx, 4, nz); N[o] = nx * q; N[o + 1] = 4 * q; N[o + 2] = nz * q;
    }
    p.needsUpdate = true; nn.needsUpdate = true;
  }
  /** Diorama edge: cut earth on a dark table. */
  private skirt(): void {
    const pos: number[] = [], col: number[] = [], idx: number[] = [], c = new THREE.Color(), h = this.w.t.h, L = [0, 1.4, 5, 12, 26], C = [0x4a4030, 0x3a2f24, 0x57493a, 0x2f2822, 0x181614];
    for (let s = 0; s < 4; s++) for (let i = 0; i <= CN; i++) {
      const gi = s === 0 ? i : s === 1 ? CN : s === 2 ? CN - i : 0, gj = s === 0 ? CN : s === 1 ? CN - i : s === 2 ? 0 : i, y = h[gj * GN + gi]!;
      for (let k = 0; k < 5; k++) { pos.push(gi * CELL, y - L[k]! - (k && k < 4 ? noise2(i * 0.2, k * 3 + s * 9, 5) * 2 : 0), gj * CELL); c.setHex(C[k]!); col.push(c.r, c.g, c.b); }
      if (i < CN) { const o = (s * (CN + 1) + i) * 5; for (let k = 0; k < 4; k++) idx.push(o + k, o + k + 1, o + k + 5, o + k + 1, o + k + 6, o + k + 5); }
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setIndex(idx); g.computeVertexNormals();
    this.group.add(new THREE.Mesh(g, this.edge));
    const f = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000), new THREE.MeshBasicMaterial({ color: 0x070809 })); f.rotation.x = -Math.PI / 2; f.position.set(256, -18, 256); this.group.add(f);
  }
  private albedo(): THREE.DataTexture {
    const d = new Uint8Array(A * A * 4), t = this.w.t, seed = this.w.map.seed, k = MAP / A, rd = new Float32Array(A * A).fill(99);
    for (const r of this.w.map.roads) for (let s = 0; s + 1 < r.length; s++) {
      const [ax, az] = r[s]!, [bx, bz] = r[s + 1]!, dx = bx - ax, dz = bz - az, L = dx * dx + dz * dz, R = 6;
      for (let j = Math.max(0, ((Math.min(az, bz) - R) / k) | 0); j < Math.min(A, (Math.max(az, bz) + R) / k); j++) for (let i = Math.max(0, ((Math.min(ax, bx) - R) / k) | 0); i < Math.min(A, (Math.max(ax, bx) + R) / k); i++) {
        const x = i * k, z = j * k, u = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / L)), q = Math.hypot(x - ax - dx * u, z - az - dz * u); if (q < rd[j * A + i]!) rd[j * A + i] = q;
      }
    }
    const P: Record<number, [number, number, number]> = { [Surf.Grass]: [96, 98, 66], [Surf.Dirt]: [131, 114, 88], [Surf.Road]: [131, 114, 88], [Surf.Field]: [122, 108, 66], [Surf.Concrete]: [128, 124, 115], [Surf.Rubble]: [120, 114, 106] };
    for (let j = 0; j < A; j++) for (let i = 0; i < A; i++) {
      const x = i * k, z = j * k, n = noise2(x / 5, z / 5, seed), n2 = noise2(x / 11 + 50, z / 11, seed + 3);
      const c = t.cell(Math.min(511, Math.max(0, x + (n - 0.5) * 9)), Math.min(511, Math.max(0, z + (n2 - 0.5) * 9))), s = t.surf[c]!, p = P[s]!;
      let [r, g, b] = p; const v = 0.86 + n * 0.28;
      if (s === Surf.Field) { const an = noise2(x / 70, z / 70, seed + 61) > 0.5 ? x : z, st = Math.sin(an * 2.6) * 0.5 + 0.5, dry = noise2(x / 60, z / 60, seed + 8); r = 108 + dry * 38 - st * 15; g = 100 + dry * 22 - st * 12; b = 62 + dry * 14 - st * 9; }
      if (s === Surf.Grass) { const y = fbm(x / 26, z / 26, seed + 13, 3); r += (y - 0.5) * 62; g += (y - 0.5) * 34; b += (y - 0.5) * 24; }
      const q = rd[j * A + i]! + (n - 0.5) * 1.6;
      if (q < 5) { const e = Math.min(1, (5 - q) / 1.6), rut = Math.exp(-((rd[j * A + i]! - 1.1) ** 2) * 5) * 22; r += (112 - rut - r) * e; g += (103 - rut - g) * e; b += (90 - rut - b) * e; }
      const gy = (r * 0.35 + g * 0.5 + b * 0.15); r += (gy - r) * 0.36; g += (gy - g) * 0.36; b += (gy - b) * 0.36; const o = (j * A + i) * 4; d[o] = Math.max(0, Math.min(255, r * v)); d[o + 1] = Math.max(0, Math.min(255, g * v)); d[o + 2] = Math.max(0, Math.min(255, b * v)); d[o + 3] = 255;
    }
    const x = new THREE.DataTexture(d, A, A); x.colorSpace = THREE.SRGBColorSpace; x.magFilter = THREE.LinearFilter; x.minFilter = THREE.LinearMipmapLinearFilter; x.generateMipmaps = true; x.anisotropy = 4; x.needsUpdate = true; return x;
  }
  private miniature(src: Uint8Array): HTMLCanvasElement {
    const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d')!, im = g.createImageData(256, 256), t = this.w.t;
    for (let j = 0; j < 256; j++) for (let i = 0; i < 256; i++) {
      const s = (j * 4 * A + i * 4) * 4, o = (j * 256 + i) * 4, k = j * GN + i, sh = 0.62 + (t.h[k]! - t.h[k + GN + 1]!) * 0.16, b = t.bld[j * CN + i]! >= 0;
      for (let q = 0; q < 3; q++) im.data[o + q] = b ? 168 : src[s + q]! * sh; im.data[o + 3] = 255;
    }
    g.putImageData(im, 0, 0); return c;
  }
  /** Probe albedo comes from the ground, or from the wall colour where a building stands. */
  private bake(alb: Uint8Array): void {
    const t = this.w.t, S = MAP / PB;
    for (let j = 0; j < PB; j++) for (let i = 0; i < PB; i++) {
      const x = (i + 0.5) * S, z = (j + 0.5) * S, k = (Math.min(A - 1, (z / MAP * A) | 0) * A + Math.min(A - 1, (x / MAP * A) | 0)) * 4, o = (j * PB + i) * 3, b = t.buildingAt(x, z);
      for (let c = 0; c < 3; c++) this.pAlb[o + c] = b ? [0.36, 0.29, 0.2][c]! : (alb[k + c]! / 255) ** 2.2;
    }
    for (let i = 0; i < PB * PB; i++) this.look(i); for (let j = 0; j < CN; j++) this.roof(j);
  }
  /** How much sky and sun one probe sees. */
  private look(n: number): void {
    const t = this.w.t, S = MAP / PB, x = ((n % PB) + 0.5) * S, z = (((n / PB) | 0) + 0.5) * S, y = t.height(x, z) + 1, L = AU.uSunD.value; let open = 0, sun = 1;
    for (let a = 0; a < 12; a++) { let m = 0; for (let d = 4; d < 30; d *= 1.9) { const px = x + Math.cos(a * 0.5236) * d, pz = z + Math.sin(a * 0.5236) * d; if (!t.inside(px, pz)) continue; m = Math.max(m, (t.top(px, pz) - y) / d); } open += 1 / (1 + m * m); }
    for (let d = 3; d < 60; d *= 1.6) { const px = x + L.x * d, pz = z + L.z * d; if (t.inside(px, pz) && t.top(px, pz) > y + L.y * d) { sun = 0.25; break; } }
    this.pSky[n] = open / 12; this.pSun[n] = sun;
  }
  private roof(j: number): void { const t = this.w.t; for (let i = 0; i < CN; i++) this.hm[j * CN + i] = THREE.DataUtils.toHalfFloat(t.top((i + 0.5) * CELL, (j + 0.5) * CELL)); }
  resetProbes(): void { this.emit.fill(0); }
  /** Emissive spill: splat light into the probe grid. */
  spill(x: number, z: number, r: number, cr: number, cg: number, cb: number): void {
    const S = MAP / PB, P = this.emit;
    for (let j = Math.max(0, Math.floor((z - r) / S)); j <= Math.min(PB - 1, (z + r) / S); j++) for (let i = Math.max(0, Math.floor((x - r) / S)); i <= Math.min(PB - 1, (x + r) / S); i++) {
      const d = Math.hypot((i + 0.5) * S - x, (j + 0.5) * S - z) / r; if (d >= 1) continue; const k = (1 - d) * (1 - d), o = (j * PB + i) * 3; P[o] = P[o]! + cr * k; P[o + 1] = P[o + 1]! + cg * k; P[o + 2] = P[o + 2]! + cb * k;
    }
  }
  private pn = 0; private pr = 0;
  /** Live probes: sun and fire light land on a surface, pick up its colour and pass to the next probes. */
  private probes(k: number, bounce: number): void {
    const F = THREE.DataUtils.toHalfFloat, A3 = this.pAlb, E = this.emit, B = this.prop, P = this.probe, L = AU.uSunC.value, sun = [L.r * 0.11, L.g * 0.11, L.b * 0.11];
    for (let i = 0; i < 48; i++) this.look(this.pn = (this.pn + 7) % (PB * PB));
    for (let j = 0; j < PB; j++) for (let i = 0; i < PB; i++) {
      const n = j * PB + i, o = n * 3, l = (i ? n - 1 : n) * 3, r = (i < PB - 1 ? n + 1 : n) * 3, u = (j ? n - PB : n) * 3, d = (j < PB - 1 ? n + PB : n) * 3, v = this.pSky[n]!, sv = this.pSun[n]! * v;
      for (let c = 0; c < 3; c++) {
        const al = A3[o + c]!, tgt = (B[l + c]! + B[r + c]! + B[u + c]! + B[d + c]!) * 0.11 + (al * sun[c]! * sv + E[o + c]! * al) * 0.45; B[o + c] = B[o + c]! + (tgt - B[o + c]!) * k;
        P[n * 4 + c] = F(Math.min(60, (al * sun[c]! * sv * 0.6 + B[o + c]! * 0.8) * bounce + E[o + c]!));
      }
      P[n * 4 + 3] = F(0.35 + 0.65 * v);
    }
    this.probeTex.needsUpdate = true;
  }
  private splat(x: number, z: number, r: number, f: (o: number, k: number) => void): void {
    const S = MAP / GD, R = r + S;
    for (let j = Math.max(0, Math.floor((z - R) / S)); j <= Math.min(GD - 1, (z + R) / S); j++) for (let i = Math.max(0, Math.floor((x - R) / S)); i <= Math.min(GD - 1, (x + R) / S); i++) { const d = Math.hypot((i + 0.5) * S - x, (j + 0.5) * S - z) / R; if (d < 1) f(j * GD + i, 1 - d * d); }
    this.dirtyData = true;
  }
  scorch(x: number, z: number, r: number, v: number): void { this.splat(x, z, r, (o, k) => { this.data[o * 4 + 1] = Math.min(255, this.data[o * 4 + 1]! + v * k * 255); }); }
  rubble(x: number, z: number, r: number): void { this.splat(x, z, r, (o, k) => { this.data[o * 4 + 2] = Math.min(255, this.data[o * 4 + 2]! + k * 400); }); }
  warm(x: number, z: number, r: number, v: number): void { this.hot = true; this.splat(x, z, r, (o, k) => { this.heat[o] = Math.max(this.heat[o]!, v * k); }); }

  private vt = 0; private ht = 0; private fr = 0;
  update(dt: number, fow: boolean, bounce: number): void {
    const t = this.w.t; this.fr++; if (!this.slow || this.fr & 1) this.probes(1 - Math.exp(-Math.max(dt, 0.008) * (this.slow ? 24 : 12)), bounce);
    for (let i = 0; i < 4; i++) this.roof(this.pr = (this.pr + 1) % CN); if (this.fr % 16 === 0) this.hmTex.needsUpdate = true;
    for (const d of t.dirty) for (let j = Math.floor(d[1] / TILE); j <= Math.min(T - 1, Math.floor((d[3] + 1) / TILE)); j++) for (let i = Math.floor(d[0] / TILE); i <= Math.min(T - 1, Math.floor((d[2] + 1) / TILE)); i++)
      this.fill(i, j, Math.max(0, d[0] - 1 - i * TILE), Math.max(0, d[1] - 1 - j * TILE), Math.min(TILE, d[2] + 1 - i * TILE), Math.min(TILE, d[3] + 1 - j * TILE));
    t.dirty.length = 0;
    this.ht += dt;
    if (this.ht > 0.12) {
      if (this.hot) { let any = false; const k = Math.exp(-this.ht / 13); for (let i = 0; i < this.heat.length; i++) { const v = this.heat[i]!; if (v > 0.004) { this.heat[i] = v * k; any = true; } else if (v) this.heat[i] = 0; this.data[i * 4] = Math.min(255, this.heat[i]! * 255); } this.hot = any; this.dirtyData = true; }
      if (this.dirtyData) { this.dataTex.needsUpdate = true; this.dirtyData = false; }
      this.ht = 0;
    }
    this.vt += dt;
    if (this.vt > 0.05) {
      const k = 1 - Math.exp(-this.vt * 5), V = this.w.visT[0], E = this.w.explored[0], now = this.w.tick; this.vt = 0;
      for (let i = 0; i < V.length; i++) { const g = !fow || now - V[i]! < 45 ? 1 : E[i] ? 0.42 : 0.12; const v = this.visF[i]! + (g - this.visF[i]!) * k; this.visF[i] = v; this.vis[i] = v * 255; }
      this.visTex.needsUpdate = true;
    }
  }
}
