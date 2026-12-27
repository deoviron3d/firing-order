import { hash2, Rng } from '../sim/rng';
import type { Effect, Layer, Light } from './presets';
import * as SH from './shaders';

export const QUALITY = { Low: { n: 64, steps: 56, vol: 0.5, jac: 12, dpr: 1 }, Medium: { n: 80, steps: 76, vol: 0.6, jac: 16, dpr: 1.25 }, High: { n: 96, steps: 100, vol: 0.75, jac: 22, dpr: 1.5 }, Ultra: { n: 128, steps: 140, vol: 1, jac: 30, dpr: 2 } } as const;
export type Tier = keyof typeof QUALITY;
export interface Camera { yaw: number; pitch: number; dist: number; ty: number; fov: number }
type Val = number | number[] | Float32Array | WebGLTexture;
interface Prog { p: WebGLProgram; u: { name: string; loc: WebGLUniformLocation; type: number; size: number; unit: number }[] }
interface Vol { t: WebGLTexture; f: WebGLFramebuffer[] }
interface RT { t: WebGLTexture[]; f: WebGLFramebuffer; w: number; h: number }
const rad = Math.PI / 180, STEP = 1 / 60, SPARKS = 6000, CHUNKS = 900;
export const rgb = (h: string): number[] => [1, 3, 5].map((i) => (parseInt(h.slice(i, i + 2), 16) / 255) ** 2.2);

/** Particles kept in flat arrays: xyz size, velocity heat/spin, gain seed life kind. */
class Pool {
  readonly a: Float32Array; readonly b: Float32Array; readonly c: Float32Array; readonly x: Float32Array; n = 0; private at = 0; readonly buf: WebGLBuffer[]; readonly vao: WebGLVertexArrayObject;
  constructor(private gl: WebGL2RenderingContext, readonly cap: number) {
    this.a = new Float32Array(cap * 4); this.b = new Float32Array(cap * 4); this.c = new Float32Array(cap * 4); this.x = new Float32Array(cap * 4);
    this.vao = gl.createVertexArray(); gl.bindVertexArray(this.vao);
    this.buf = [this.a, this.b, this.c].map((d, i) => { const q = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, q); gl.bufferData(gl.ARRAY_BUFFER, d, gl.DYNAMIC_DRAW); gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 0, 0); gl.vertexAttribDivisor(i, 1); return q; });
    gl.bindVertexArray(null);
  }
  add(p: readonly number[], v: readonly number[], size: number, heat: number, gain: number, seed: number, life: number, bounce: number, kind: number): void {
    const o = this.at * 4; this.at = (this.at + 1) % this.cap; this.n = Math.min(this.cap, this.n + 1);
    this.a.set([p[0]!, p[1]!, p[2]!, size], o); this.b.set([v[0]!, v[1]!, v[2]!, heat], o); this.c.set([gain, seed, life, kind], o); this.x.set([life, bounce, size, heat], o);
  }
  clear(): void { this.n = this.at = 0; this.a.fill(0); }
  upload(): void { const gl = this.gl; [this.a, this.b, this.c].forEach((d, i) => { gl.bindBuffer(gl.ARRAY_BUFFER, this.buf[i]!); gl.bufferSubData(gl.ARRAY_BUFFER, 0, d, 0, this.n * 4); }); }
}

export class Engine {
  readonly gl: WebGL2RenderingContext; private pr = new Map<string, Prog>(); private noise!: WebGLTexture; private g: Record<string, Vol> = {}; private rt: Record<string, RT> = {}; private bloom: RT[] = [];
  private q: (typeof QUALITY)[Tier] = QUALITY.High; private vao: WebGLVertexArrayObject; private sparks: Pool; private chunks: Pool; private rng = new Rng(1);
  time = 0; private acc = 0; private origin = [0, 0]; private fx: Effect; private eA = new Float32Array(128); private eB = new Float32Array(128); private eC = new Float32Array(128); private eD = new Float32Array(32); private nE = 0;
  private shock = [0, 0, 0, 0]; private shockV = 0; private shockA = 0; private scorch = new Float32Array(32); private nS = 0; private frame = 0; private still = 1; private last = ''; private debt = new Map<Layer, number>(); private boxes: number[] = []; private halves: number[] = [];
  light: Light; bloomOn = true; blocks = true; seed = 1; glow = 1;
  constructor(readonly canvas: HTMLCanvasElement, fx: Effect, light: Light, tier: Tier) {
    const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, powerPreference: 'high-performance' }); if (!gl) throw new Error('This needs WebGL 2.');
    this.gl = gl; if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) throw new Error('This graphics chip cannot draw to float textures.');
    this.fx = fx; this.light = light; this.vao = gl.createVertexArray(); this.makeNoise();
    for (const [k, s] of Object.entries(SH.GRID)) this.link(k, SH.FULL, s);
    for (const [k, v, f] of [['gather', SH.FULL, SH.GATHER], ['scene', SH.FULL, SH.SCENE], ['volume', SH.FULL, SH.VOLUME], ['comp', SH.FULL, SH.COMP], ['spark', SH.SPARK_V, SH.SPARK_F], ['chunk', SH.CHUNK_V, SH.CHUNK_F], ['down', SH.FULL, SH.DOWN], ['up', SH.FULL, SH.UP], ['final', SH.FULL, SH.FINAL]] as const) this.link(k, v, f);
    this.sparks = new Pool(gl, SPARKS); this.chunks = new Pool(gl, CHUNKS); this.setTier(tier);
  }
  private link(name: string, vs: string, fs: string): void {
    const gl = this.gl, p = gl.createProgram(); for (const [t, s] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) { const h = gl.createShader(t)!; gl.shaderSource(h, s); gl.compileShader(h); if (!gl.getShaderParameter(h, gl.COMPILE_STATUS)) throw new Error(`${name}: ${gl.getShaderInfoLog(h)}`); gl.attachShader(p, h); }
    gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`${name}: ${gl.getProgramInfoLog(p)}`);
    const u: Prog['u'] = []; let unit = 0; gl.useProgram(p);
    for (let i = 0; i < (gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) as number); i++) { const a = gl.getActiveUniform(p, i)!, loc = gl.getUniformLocation(p, a.name)!, tex = a.type === gl.SAMPLER_3D || a.type === gl.SAMPLER_2D; if (tex) gl.uniform1i(loc, unit); u.push({ name: a.name.replace('[0]', ''), loc, type: a.type, size: a.size, unit: tex ? unit++ : -1 }); }
    this.pr.set(name, { p, u });
  }
  private use(name: string, v: Record<string, Val>): Prog {
    const gl = this.gl, r = this.pr.get(name)!; gl.useProgram(r.p);
    for (const u of r.u) {
      const x = v[u.name] ?? this.shared[u.name]; if (x === undefined) { if (u.name === 'Z') continue; throw new Error(`${name}: missing ${u.name}`); }
      if (u.unit >= 0) { gl.activeTexture(gl.TEXTURE0 + u.unit); gl.bindTexture(u.type === gl.SAMPLER_3D ? gl.TEXTURE_3D : gl.TEXTURE_2D, x as WebGLTexture); }
      else if (u.type === gl.FLOAT) { if (typeof x === 'number') gl.uniform1f(u.loc, x); else gl.uniform1fv(u.loc, x as Float32Array); } else if (u.type === gl.INT) gl.uniform1i(u.loc, x as number);
      else if (u.type === gl.FLOAT_VEC2) gl.uniform2fv(u.loc, x as number[]); else if (u.type === gl.FLOAT_VEC3) gl.uniform3fv(u.loc, x as number[]); else gl.uniform4fv(u.loc, x as number[]);
    }
    return r;
  }
  private shared: Record<string, Val> = {};
  private params(three: boolean, lin: number): void { const gl = this.gl, t = three ? gl.TEXTURE_3D : gl.TEXTURE_2D; gl.texParameteri(t, gl.TEXTURE_MIN_FILTER, lin); gl.texParameteri(t, gl.TEXTURE_MAG_FILTER, lin); for (const w of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) if (three || w !== gl.TEXTURE_WRAP_R) gl.texParameteri(t, w, gl.CLAMP_TO_EDGE); }
  private vol(n: number, one = false): Vol {
    const gl = this.gl, t = gl.createTexture(), f: WebGLFramebuffer[] = []; gl.bindTexture(gl.TEXTURE_3D, t); gl.texStorage3D(gl.TEXTURE_3D, 1, one ? gl.R16F : gl.RGBA16F, n, n, n); this.params(true, gl.LINEAR);
    for (let z = 0; z < n; z += 4) { const b = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, b); for (let i = 0; i < 4; i++) gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, t, 0, z + i); gl.drawBuffers([0, 1, 2, 3].map((i) => gl.COLOR_ATTACHMENT0 + i)); f.push(b); }
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Float volumes are not supported here.');
    return { t, f };
  }
  private target(k: string, w: number, h: number, n = 1): RT {
    const gl = this.gl, o = this.rt[k]; if (o && o.w === w && o.h === h) return o; if (o) { o.t.forEach((t) => gl.deleteTexture(t)); gl.deleteFramebuffer(o.f); }
    const f = gl.createFramebuffer(), t: WebGLTexture[] = []; gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    for (let i = 0; i < n; i++) { const x = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, x); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, w, h); this.params(false, gl.LINEAR); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, x, 0); t.push(x); }
    gl.drawBuffers(t.map((_, i) => gl.COLOR_ATTACHMENT0 + i)); return this.rt[k] = { t, f, w, h };
  }
  /** Tileable billow (r) and three smooth fbm fields (gba). */
  private makeNoise(): void {
    const n = 64, d = new Uint8Array(n ** 3 * 4), H = (x: number, y: number, z: number, p: number, s: number): number => hash2(((x + p) % p) + ((y + p) % p) * 97, ((z + p) % p) + s * 131, 7 + s), sm = (t: number): number => t * t * (3 - 2 * t);
    const value = (x: number, y: number, z: number, p: number, s: number): number => { const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z), u = sm(x - i), v = sm(y - j), w = sm(z - k), l = (a: number, b: number, t: number): number => a + (b - a) * t; return l(l(l(H(i, j, k, p, s), H(i + 1, j, k, p, s), u), l(H(i, j + 1, k, p, s), H(i + 1, j + 1, k, p, s), u), v), l(l(H(i, j, k + 1, p, s), H(i + 1, j, k + 1, p, s), u), l(H(i, j + 1, k + 1, p, s), H(i + 1, j + 1, k + 1, p, s), u), v), w); };
    const cell = (x: number, y: number, z: number, p: number): number => { const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z); let m = 9; for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++) for (let c = -1; c < 2; c++) { const X = i + a, Y = j + b, Z = k + c, e = X + H(X, Y, Z, p, 11) - x, f = Y + H(X, Y, Z, p, 12) - y, g = Z + H(X, Y, Z, p, 13) - z; m = Math.min(m, e * e + f * f + g * g); } return 1 - Math.min(1, Math.sqrt(m)); };
    for (let z = 0, o = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++, o += 4) { const u = x / n, v = y / n, w = z / n; d[o] = 255 * Math.min(1, (cell(u * 5, v * 5, w * 5, 5) * 0.62 + cell(u * 11, v * 11, w * 11, 11) * 0.38) * 1.15); for (let c = 0; c < 3; c++) d[o + 1 + c] = 255 * (value(u * 5, v * 5, w * 5, 5, c) * 0.5 + value(u * 10, v * 10, w * 10, 10, c) * 0.3 + value(u * 20, v * 20, w * 20, 20, c) * 0.2); }
    const gl = this.gl; this.noise = gl.createTexture(); gl.bindTexture(gl.TEXTURE_3D, this.noise); gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, n, n, n, 0, gl.RGBA, gl.UNSIGNED_BYTE, d); gl.generateMipmap(gl.TEXTURE_3D); gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  }
  setTier(t: Tier): void {
    const gl = this.gl; for (const v of Object.values(this.g)) { gl.deleteTexture(v.t); v.f.forEach((f) => gl.deleteFramebuffer(f)); }
    this.q = QUALITY[t]; const n = this.q.n, h = n / 2; this.g = {}; for (const k of ['V', 'V2', 'D', 'D2', 'Q', 'R', 'R2', 'C']) this.g[k] = this.vol(n); for (const k of ['P', 'P2', 'X']) this.g[k] = this.vol(n, true); for (const k of ['S', 'G', 'G2']) this.g[k] = this.vol(h); this.restart(this.fx);
  }
  private swap(a: string, b: string): void { const t = this.g[a]!; this.g[a] = this.g[b]!; this.g[b] = t; }
  private grid(name: string, out: string, v: Record<string, Val> = {}, n: number = this.q.n): void {
    const gl = this.gl, r = this.use(name, v), z = r.u.find((u) => u.name === 'Z')!; gl.viewport(0, 0, n, n); gl.bindVertexArray(this.vao);
    this.g[out]!.f.forEach((f, i) => { gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.uniform1i(z.loc, i * 4); gl.drawArrays(gl.TRIANGLES, 0, 3); });
  }
  private common(): void {
    const { m } = this.fx, g = this.g, l = this.light, el = l.el * rad, az = l.az * rad, w = l.warm, s = m.size / 26, sun = [Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az)];
    const B: [number, number, number, number, number, number][] = [[-6.4, 0.75, -4.4, 1.7, 0.75, 0.35], [7, 1.4, -5.2, 1.3, 1.4, 1.3], [6.2, 0.5, 4.6, 0.5, 0.5, 1.6]]; this.boxes = []; this.halves = []; for (let i = 0; i < 4; i++) { const b = this.blocks ? B[i] : undefined; this.boxes.push((b?.[0] ?? 0) * s, (b?.[1] ?? -99) * s, (b?.[2] ?? 0) * s, 0); this.halves.push((b?.[3] ?? 0.1) * s, (b?.[4] ?? 0.1) * s, (b?.[5] ?? 0.1) * s); }
    Object.assign(this.shared, { V: g.V!.t, D: g.D!.t, P: g.P!.t, R: g.R!.t, S: g.S!.t, G: g.G!.t, C: g.C!.t, Q: g.Q!.t, NO: this.noise, N: this.q.n, H: this.q.n / 2, L: m.size, dt: STEP, tm: this.time, nBox: this.blocks ? 3 : 0, box: this.boxes, half_: this.halves, sun, sig: 62 / m.size * m.density, flame: rgb(this.fx.flame), glow: m.glow * this.glow * 4, burn: m.burn,
      sunC: [l.sun, l.sun * (w > 0 ? 1 - w * 0.5 : 1 - w * 0.05), l.sun * (w > 0 ? 1 - w * 0.78 : 1 - w * 0.6)], skyC: [0.62 * l.sky, 0.72 * l.sky, 0.9 * l.sky], haze: l.haze, smokeC: rgb(this.fx.smoke), dustC: rgb(this.fx.dust) } satisfies Record<string, Val>);
  }
  /** Clear the volume and play an effect from zero, at a ground point. */
  restart(fx: Effect, x = 0, z = 0, keep = false): void {
    this.fx = fx; this.time = this.acc = 0; this.origin = [x, z]; this.shockA = 0; this.debt.clear(); this.rng = new Rng(this.seed); this.last = ''; if (!keep) this.nS = 0; this.sparks.clear(); this.chunks.clear();
    const gl = this.gl; for (const v of Object.values(this.g)) for (const f of v.f) { gl.bindFramebuffer(gl.FRAMEBUFFER, f); for (let i = 0; i < 4; i++) gl.clearBufferfv(gl.COLOR, i, [0, 0, 0, 0]); } this.common();
  }
  private emit(x: number, y: number, z: number, r: number, v: readonly number[], spread: number, smoke: number, temp: number, fuel: number, dust: number): void { if (this.nE >= 32) return; const o = this.nE++ * 4; this.eA.set([x, y, z, r], o); this.eB.set([v[0]!, v[1]!, v[2]!, spread], o); this.eC.set([smoke, temp, fuel], o); this.eD[o / 4] = dust; }
  private cone(pitch: number, yaw: number, half: number): number[] {
    const R = this.rng, c = 1 - R.next() * (1 - Math.cos(half * rad)), s = Math.sqrt(1 - c * c), a = R.next() * 6.2832, p = pitch * rad, w = yaw * rad, f = [Math.cos(p) * Math.cos(w), Math.sin(p), Math.cos(p) * Math.sin(w)], u = [-Math.sin(p) * Math.cos(w), Math.cos(p), -Math.sin(p) * Math.sin(w)], r = [-Math.sin(w), 0, Math.cos(w)];
    return [0, 1, 2].map((i) => f[i]! * c + (u[i]! * Math.cos(a) + r[i]! * Math.sin(a)) * s);
  }
  private layers(): void {
    this.nE = 0; const R = this.rng, T = this.time, S = this.fx.m.size;
    for (const l of this.fx.layers) {
      if (!l.on || T < l.t - 1e-6) continue; const age = T - l.t, f = (k: string, d = 0): number => typeof l[k] === 'number' ? l[k] as number : d, first = age < STEP * 0.99, live = first || age < l.dur; if (!live) continue;
      const x = this.origin[0]! + f('x'), y = f('y'), z = this.origin[1]! + f('z'), rate = l.dur < 1 ? 1 / Math.max(l.dur, STEP) : 1, id = this.fx.layers.indexOf(l) + this.seed * 17;
      if (l.kind === 'burst' || l.kind === 'ring') {
        const n = Math.round(f('n', 1)), ring = l.kind === 'ring'; if (first && !ring && y < S * 0.12 && f('temp') > 0) this.mark(x, z, S * 0.11 + f('scatter') * 1.3, 1);
        for (let i = 0; i < n; i++) {
          const a = ring ? (i / n) * 6.2832 : i * 2.4 + id + hash2(i, id, 1), e = Math.sqrt((i + 0.5) / n), h = ring ? 0 : (hash2(i, id, 3) - 0.35) * 0.9, d = ring ? f('radius') + age * f('speed') * 0.6 : f('scatter') * e, r = f('r') * (ring ? 1 : 0.6 + hash2(i, id, 4) * 0.8), ca = Math.cos(a), sa = Math.sin(a), sp = f('speed') * (ring ? 0.75 + hash2(i, id, 5) * 0.5 : 0.35 + hash2(i, id, 5) * 0.5);
          this.emit(x + ca * d, Math.max(r * 0.35, (ring ? f('y') : y) + h * f('scatter')), z + sa * d, r, [ca * sp, f('up') * (0.6 + hash2(i, id, 6) * 0.9) + (f('up') > 0 ? 0 : h * f('speed')), sa * sp], ring ? 1 : f('speed') * 0.8, f('smoke') * rate, f('temp') * rate, f('fuel') * rate, f('dust') * rate);
        }
      } else if (l.kind === 'jet') {
        const p = f('pitch') * rad, w = f('yaw') * rad, k = 1 + f('pulse') * (Math.sin(T * 9 + id) * 0.35 + Math.sin(T * 23.7) * 0.25), s = f('speed') * k, o = [Math.cos(p) * Math.cos(w) * s, Math.sin(p) * s, Math.cos(p) * Math.sin(w) * s]; if (first && f('temp') > 1 && y < 1) this.mark(x, z, f('r') * 2.2, 0.9);
        this.emit(x + Math.sin(T * 5.1) * f('pulse') * f('r') * 0.3, y, z + Math.cos(T * 4.3) * f('pulse') * f('r') * 0.3, f('r'), o, f('speed') * 0.12, f('smoke') * rate, f('temp') * rate, f('fuel') * rate, f('dust') * rate);
      } else if (l.kind === 'shock') { if (first) { this.shock = [x, Math.max(0.3, y), z, 0]; this.shockV = f('speed'); this.shockA = f('strength'); } }
      else {
        let n = f('n'); if (l.dur >= 0.3) { const q = (this.debt.get(l) ?? 0) + n * STEP; n = Math.floor(q); this.debt.set(l, q - n); } else if (!first) continue;
        for (let i = 0; i < n; i++) {
          const sd = R.next(), u = l.kind === 'embers' ? [(R.next() - 0.5) * f('spread') * 0.8, f('rise') * (0.5 + R.next()), (R.next() - 0.5) * f('spread') * 0.8] : this.cone(f('pitch', 90), f('yaw'), f('cone')), sp = l.kind === 'embers' ? 1 : f('speed') * (0.25 + 0.95 * R.next() ** 0.7), v = u.map((k) => k * sp), h = l.kind === 'embers' ? f('spread') : 0, at = [x + (R.next() - 0.5) * 2 * h, Math.max(0.05, y) + R.next() * h, z + (R.next() - 0.5) * 2 * h], life = f('life') * (0.4 + R.next() * 0.9);
          if (l.kind === 'sparks') this.sparks.add(at, v, f('size') * (0.6 + R.next() * 0.8), f('heat'), 1, sd, life, f('bounce'), 0);
          else if (l.kind === 'embers') this.sparks.add(at, v, f('size') * (0.6 + R.next()), 0.85, 0.7, sd, life, 0, 1);
          else { const st = l.kind === 'streamers'; if (st) { v[1] = Math.abs(v[1]!) + f('speed') * 0.15; } this.chunks.add(at, v, st ? (f('dust') > 0 ? 1e-3 : f('r') * 0.35) : f('size') * (0.35 + 1.1 * R.next() ** 2.5), R.next() * 6, st ? f('r') : 0, sd, life * (st ? 1 : 1.5), f('bounce', 0.2), st ? (f('dust') > 0 ? 4 : 3) : 2); const o = ((this.chunks as unknown as { at: number }).at + CHUNKS - 1) % CHUNKS * 4; if (st) { this.chunks.x[o + 2] = f('temp'); this.chunks.x[o + 3] = f('dust') || f('smoke'); } }
        }
      }
    }
  }
  private mark(x: number, z: number, r: number, a: number): void { const i = this.nS % 8; this.nS++; this.scorch.set([x, z, r, a], i * 4); }
  private move(p: Pool, chunk: boolean): void {
    const { a, b, c, x } = p, m = this.fx.m;
    for (let i = 0; i < p.n; i++) {
      const o = i * 4; if (a[o + 3]! <= 0) continue; c[o + 2]! -= STEP; const life = c[o + 2]!, f = Math.max(0, life / x[o]!), kind = c[o + 3]!; if (life <= 0) { a[o + 3] = 0; continue; }
      const ember = kind === 1, g = ember ? -0.6 : 9.81, dr = Math.exp(-STEP * (chunk ? 0.18 : ember ? 1.1 : 1.0)); b[o + 1]! -= g * STEP; b[o]! *= dr; b[o + 1]! *= dr; b[o + 2]! *= dr;
      if (ember) { const t = this.time * 1.7 + c[o + 1]! * 40; b[o]! += (Math.sin(t + a[o + 1]! * 1.3) * 5 + m.windX) * STEP; b[o + 2]! += (Math.cos(t * 1.2 + a[o]! * 1.1) * 5 + m.windZ) * STEP; }
      a[o]! += b[o]! * STEP; a[o + 1]! += b[o + 1]! * STEP; a[o + 2]! += b[o + 2]! * STEP;
      const r = chunk ? a[o + 3]! * 0.5 : 0.01, q = x[o + 1]!;
      if (a[o + 1]! < r && b[o + 1]! < 0) { a[o + 1] = r; b[o + 1]! *= -q; b[o]! *= 0.62; b[o + 2]! *= 0.62; if (b[o + 1]! < 0.7) b[o + 1] = 0; if (chunk && kind > 2) c[o + 2] = Math.min(life, 0.35); }
      if (this.blocks) for (let k = 0; k < 3; k++) { const X = a[o]! - this.boxes[k * 4]!, Y = a[o + 1]! - this.boxes[k * 4 + 1]!, Z = a[o + 2]! - this.boxes[k * 4 + 2]!, hx = this.halves[k * 3]! + r, hy = this.halves[k * 3 + 1]! + r, hz = this.halves[k * 3 + 2]! + r; if (Math.abs(X) < hx && Math.abs(Y) < hy && Math.abs(Z) < hz) { const e = [hx - Math.abs(X), hy - Math.abs(Y), hz - Math.abs(Z)], w = e.indexOf(Math.min(...e)), s = Math.sign([X, Y, Z][w]!) || 1; a[o + w]! += s * e[w]!; b[o + w] = s * Math.abs(b[o + w]!) * q; } }
      if (chunk) { const sp = Math.hypot(b[o]!, b[o + 1]!, b[o + 2]!); b[o + 3]! += Math.min(14, sp * 1.4) * STEP; if (f < 0.12 && kind === 2) a[o + 3] = Math.max(1e-4, x[o + 2]! * (f / 0.12)); if (kind > 2 && this.nE < 32) this.emit(a[o]!, Math.max(0.1, a[o + 1]!), a[o + 2]!, c[o]! * (0.6 + (1 - f) * 0.9), [b[o]! * 0.35, b[o + 1]! * 0.35, b[o + 2]! * 0.35], sp * 0.12, kind === 3 ? x[o + 3]! * 16 * f : 0, kind === 3 ? x[o + 2]! * 22 * f * f : 0, 0, kind === 4 ? x[o + 3]! * 16 * f : 0); }
      else { b[o + 3] = x[o + 3]! * (ember ? 0.55 + 0.45 * f : 0.42 + 0.58 * f ** 0.7); c[o] = ember ? (0.4 + 0.6 * Math.abs(Math.sin(life * 9 + c[o + 1]! * 50))) * Math.min(1, f * 4) : Math.min(1, f * 5); }
    }
  }
  private step(): void {
    const gl = this.gl, m = this.fx.m, g = this.g; gl.disable(gl.BLEND); this.layers(); this.move(this.sparks, false); this.move(this.chunks, true); this.common();
    const s = this.shared, e = { nE: this.nE, eA: this.eA, eB: this.eB, eC: this.eC, eD: this.eD, buoy: m.buoyancy, weight: m.weight, turb: m.turbulence, swirl: m.swirl, drag: m.drag, wind: [m.windX, m.windZ], cool: m.cooling, soot: m.soot, fade: m.fade, expand: m.expand };
    const flip = (a: string, k: string): void => { this.swap(a, a + '2'); s[k] = g[a]!.t; };
    this.grid('curl', 'C'); this.grid('vel', 'V2', e); flip('V', 'V');
    this.grid('div', 'X', e); for (let i = 0; i < this.q.jac; i++) { this.grid('jac', 'P2', { Q: g.X!.t }); flip('P', 'P'); } this.grid('proj', 'V2'); flip('V', 'V');
    this.grid('adv', 'Q'); this.grid('dens', 'D2', e); this.grid('rest', 'R2'); flip('D', 'D'); flip('R', 'R');
    this.time += STEP; if (this.shockA > 0) { this.shock[3]! += this.shockV * STEP; this.shockA *= Math.exp(-STEP * 90 / m.size * this.shockV / 30); if (this.shock[3]! > m.size * 1.6) this.shockA = 0; }
  }
  private lightVolume(): void { const h = this.q.n / 2; this.grid('shade', 'S', {}, h); for (let i = 0; i < 6; i++) { this.grid('glow', 'G2', {}, h); this.swap('G', 'G2'); this.shared.G = this.g.G!.t; } this.pass('gather', this.target('k', 12, 1, 2)); }
  private pass(name: string, t: RT | null, v: Record<string, Val> = {}, w = this.canvas.width, h = this.canvas.height): void { const gl = this.gl; this.use(name, v); gl.bindFramebuffer(gl.FRAMEBUFFER, t?.f ?? null); gl.viewport(0, 0, t?.w ?? w, t?.h ?? h); gl.bindVertexArray(this.vao); gl.drawArrays(gl.TRIANGLES, 0, 3); }
  /** Advance by real seconds; returns how many fixed steps ran. */
  advance(dt: number, max = 2): number { this.acc += dt; let n = 0; while (this.acc >= STEP - 1e-6 && n < max) { this.step(); this.acc -= STEP; n++; } if (n === max) this.acc = 0; if (n) this.lightVolume(); return n; }
  relight(): void { this.common(); this.lightVolume(); this.last = ''; }
  basis(c: Camera): { ro: number[]; cr: number[]; cu: number[]; cf: number[] } { const S = this.fx.m.size, cp = Math.cos(c.pitch), sp = Math.sin(c.pitch), cy = Math.cos(c.yaw), sy = Math.sin(c.yaw), d = c.dist * S; return { ro: [cp * cy * d, Math.max(S * 0.02, c.ty * S + sp * d), cp * sy * d], cr: [sy, 0, -cy], cu: [-sp * cy, cp, -sp * sy], cf: [-cp * cy, -sp, -cp * sy] }; }
  /** Ground point under a screen position, or null when it is off the stage. */
  pick(c: Camera, u: number, v: number): [number, number] | null { const b = this.basis(c), t = Math.tan(c.fov * rad / 2), a = this.canvas.width / this.canvas.height, d = [0, 1, 2].map((i) => b.cf[i]! + b.cr[i]! * (u * 2 - 1) * t * a + b.cu[i]! * (1 - v * 2) * t), k = -b.ro[1]! / d[1]!; if (k <= 0) return null; const x = b.ro[0]! + d[0]! * k, z = b.ro[2]! + d[2]! * k, R = this.fx.m.size * 0.36; return Math.abs(x) < R && Math.abs(z) < R ? [x, z] : null; }
  render(c: Camera, running: boolean, flip = false): void {
    const gl = this.gl, W = this.canvas.width, H = this.canvas.height, b = this.basis(c), t = Math.tan(c.fov * rad / 2), tf = [t * W / H, t], S = this.fx.m.size, key = JSON.stringify([c, W, H, flip]), vw = Math.max(1, Math.round(W * (flip ? 1 : this.q.vol))), vh = Math.max(1, Math.round(H * (flip ? 1 : this.q.vol)));
    this.common(); this.frame++; gl.disable(gl.BLEND); Object.assign(this.shared, b, { tf, nS: Math.min(8, this.nS), sc: this.scorch, flip: flip ? 1 : 0 });
    const sc = this.target('scene', W, H), k = this.target('k', 12, 1, 2), KK = { K0: k.t[0]!, K1: k.t[1]! }; if (!flip) this.pass('scene', sc, KK);
    const A = this.target(this.frame & 1 ? 'va' : 'vb', vw, vh, 2), B = this.target(this.frame & 1 ? 'vb' : 'va', vw, vh, 2);
    this.still = key === this.last && !running ? Math.min(48, this.still + 1) : 1; this.pass('volume', A, { SC: sc.t[0]!, PV: B.t[0]!, NS: this.q.steps, fr: this.frame % 64, detail: this.fx.m.detail, hist: flip ? 0 : running ? (key === this.last ? 0.5 : 0) : 1 - 1 / this.still, ...KK }); this.last = key;
    const hdr = this.target('hdr', W, H); this.pass('comp', hdr, { SC: sc.t[0]!, VO: A.t[0]!, HE: A.t[1]!, shock: this.shock, shA: this.shockA, vs: [1 / vw, 1 / vh] });
    if (!flip) {
      this.sparks.upload(); this.chunks.upload(); gl.enable(gl.BLEND); const P = { SC: sc.t[0]!, rs: [1 / W, 1 / H], px: 0.9 / H * 1, shut: 1 / 70, ...KK };
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); this.use('chunk', P); gl.bindVertexArray(this.chunks.vao); gl.drawArraysInstanced(gl.TRIANGLES, 0, 36, this.chunks.n);
      gl.blendFunc(gl.ONE, gl.ONE); this.use('spark', P); gl.bindVertexArray(this.sparks.vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.sparks.n); gl.disable(gl.BLEND);
    }
    let src = hdr; this.bloom.length = 0; for (let i = 0, w = W, h = H; i < 6; i++) { w = Math.max(2, w >> 1); h = Math.max(2, h >> 1); const d = this.target('d' + i, w, h); this.pass('down', d, { A: src.t[0]!, px: [0.5 / src.w, 0.5 / src.h], first: i === 0 ? 1 : 0 }); this.bloom.push(d); src = d; }
    let up = this.bloom[5]!; for (let i = 4; i >= 0; i--) { const d = this.bloom[i]!, u = this.target('u' + i, d.w, d.h); this.pass('up', u, { A: up.t[0]!, B: d.t[0]!, px: [1 / up.w, 1 / up.h] }); up = u; }
    if (!this.bloomOn) { gl.bindFramebuffer(gl.FRAMEBUFFER, up.f); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); }
    this.pass('final', null, { A: hdr.t[0]!, B: up.t[0]!, ex: this.light.exposure, tm: S * 0 + (this.frame % 97) });
  }
}
