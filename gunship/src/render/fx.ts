import * as THREE from 'three';
import { type ShellKind } from '../sim/data';
import { type Ev, type World } from '../sim/world';
import { type Ground } from './ground';
import { Air } from './air';
import { type Atmos } from './atmos';
import { AU, Batch, type Quality, U, voxels } from './shared';

const MAX = 6000, R = Math.random;
const VS = `
attribute vec4 iA;attribute vec4 iB;attribute vec4 iC;
varying vec2 vP;varying vec4 vB;varying vec4 vC;varying vec3 vW;varying float vD;
void main(){vP=position.xy;vB=iB;vC=iC;float c=cos(iB.x),s=sin(iB.x);vec2 p=mat2(c,s,-s,c)*position.xy*iA.w;
 vec4 mv=viewMatrix*vec4(iA.xyz,1.);mv.xy+=p;vD=-mv.z;vW=(vec4(p,0.,0.)*viewMatrix).xyz+iA.xyz;gl_Position=projectionMatrix*mv;}`;
const FS = `
uniform sampler2D uNoise,uDepth;uniform vec2 uRes;uniform vec3 uSun,uSunC,uAmb;uniform vec2 uNF;uniform float uThermal;
uniform vec4 uLp[2];uniform vec3 uLc[2];
varying vec2 vP;varying vec4 vB;varying vec4 vC;varying vec3 vW;varying float vD;
vec3 fire(float t){return vec3(smoothstep(0.,.35,t),smoothstep(.15,1.05,t)*.62,smoothstep(.65,1.6,t)*.4)*(t*t*7.5);}
void main(){
 float d=texture2D(uDepth,gl_FragCoord.xy/uRes).r;float z=uNF.x*uNF.y/(uNF.y-d*(uNF.y-uNF.x));
 float soft=clamp((z-vD)/1.6+.02,0.,1.);if(soft<=0.)discard;
 float r=length(vP);if(r>1.)discard;
 float se=vC.w;vec2 q=vP*.21+vec2(se*7.31,se*3.77);
 vec4 n=texture2D(uNoise,q),n2=texture2D(uNoise,q*2.7+.31);
 float body=1.-r*r;float dn=body*1.25-.42+(n.r-.5)*1.25+(n2.g-.5)*.6;
 float a=smoothstep(.0,.5,dn-(1.-vB.y)*.34)*vB.y*soft;
 if(vB.w>.5){a=pow(max(0.,1.-r),3.4)*vB.y*soft;vec3 g=vC.rgb*vB.z*a;if(uThermal>.5)g=vec3(dot(g,vec3(.4))*.55);gl_FragColor=vec4(g,0.);return;}
 if(a<.004)discard;
 vec3 nv=normalize(vec3(vP+(vec2(n.g-texture2D(uNoise,q+vec2(.03,0.)).g,n.g-texture2D(uNoise,q+vec2(0.,.03)).g))*3.4,sqrt(max(.05,1.-r*r))));
 vec3 sv=(viewMatrix*vec4(uSun,0.)).xyz;float l=clamp(dot(nv,sv)*.55+.45,0.,1.);l=l*l*(.55+.45*n2.r);
 vec3 c=vC.rgb*(uSunC*l*.42+uAmb*(.6+.4*nv.y));
 for(int i=0;i<2;i++){vec3 L=uLp[i].xyz-vW;float dd=dot(L,L);c+=vC.rgb*uLc[i]*(.2/(18.+dd));}
 float t=vB.z*(.12+dn*1.05);vec3 e=fire(max(t,0.));
 if(uThermal>.5){float h=min(vB.z*1.5,1.5);float th=a*(.10+.9*smoothstep(.04,.4,vB.z));gl_FragColor=vec4(vec3(max(.16,h))*th,th);return;}
 gl_FragColor=vec4((c+e)*a,a*(1.-min(.55,vB.z*.6)));
}`;

/** Glow sprites, smoke, fire, debris, tracers, pooled lights. All fixed-size. */
export class Fx {
  // Structure-of-arrays particle pool.
  private n = 0; private p = new Float32Array(MAX * 20); private order = new Uint16Array(MAX); private key = new Uint8Array(MAX); private cnt = new Uint32Array(257);
  private iA = new Float32Array(MAX * 4); private iB = new Float32Array(MAX * 4); private iC = new Float32Array(MAX * 4); private at: THREE.InstancedBufferAttribute[]; private geo: THREE.InstancedBufferGeometry;
  readonly mesh: THREE.Mesh; readonly mat: THREE.ShaderMaterial; readonly scene = new THREE.Scene();
  private glows = new Float32Array(400 * 8); private gn = 0;
  private lights: { l: THREE.PointLight; t: number; life: number; i: number; r: number; g: number; b: number; x: number; y: number; z: number }[] = [];
  private deb: Batch; private D = new Float32Array(1600 * 14); private dn = 0; private dh = 0;
  private tr: Batch; private small = new Float32Array(300 * 9); private sn = 0; private sh = 0;
  readonly air: Air; shake = 0; private ord: number[] = []; private val: number[] = [];
  private get wind(): readonly [number, number] { const v = AU.uWx.value; this.wv[0] = v.z; this.wv[1] = v.w; return this.wv; } private wv: [number, number] = [0, 0];
  constructor(world: THREE.Scene, private w: World, private g: Ground, private q: Quality, private atm: Atmos) {
    const ge = this.geo = new THREE.InstancedBufferGeometry(); ge.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3)); ge.setIndex([0, 1, 2, 0, 2, 3]);
    this.at = [this.iA, this.iB, this.iC].map((a, i) => { const b = new THREE.InstancedBufferAttribute(a, 4); b.setUsage(THREE.DynamicDrawUsage); ge.setAttribute(['iA', 'iB', 'iC'][i]!, b); return b; });
    this.mat = new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: FS, transparent: true, depthTest: false, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendEquation: THREE.AddEquation,
      uniforms: { uNoise: U.uNoise, uThermal: U.uThermal, uDepth: { value: null }, uRes: { value: new THREE.Vector2() }, uNF: { value: new THREE.Vector2() }, uSun: AU.uSunD, uSunC: AU.uSunC, uAmb: AU.uAmb, uLp: AU.uLp, uLc: AU.uLc } });
    this.mesh = new THREE.Mesh(ge, this.mat); this.mesh.frustumCulled = false; this.scene.add(this.mesh); this.air = new Air(q, this.scene, this.mat.uniforms);
    for (let i = 0; i < q.lights; i++) { const l = new THREE.PointLight(0xffffff, 0, 90, 2); world.add(l); this.lights.push({ l, t: 9, life: 1, i: 0, r: 1, g: 1, b: 1, x: 0, y: -99, z: 0 }); }
    this.deb = new Batch(voxels([[0, 0, 0, 1, 1, 1, 0xffffff, 0.35]]), q.debris, world);
    const tm = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }); this.tr = new Batch(voxels([[0, 0, 0, 1, 1, 1, 0xffffff]]), 520, world, false, tm);
  }
  private get cap(): number { return this.q.particles; }
  /** x,y,z,vx,vy,vz,size,grow,rot,vrot,age,life,temp,cool,r,g,b,alpha,drag,buoy */
  puff(x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, grow: number, life: number, temp: number, cool: number, r: number, g: number, b: number, alpha: number, drag: number, buoy: number): void {
    let i = this.n; if (i >= this.cap) { i = (R() * this.cap) | 0; } else this.n++;
    this.p.set([x, y, z, vx, vy, vz, size, grow, R() * 6.28, (R() - 0.5) * 0.7, 0, life, temp, cool, r, g, b, alpha, drag, buoy], i * 20);
  }
  glow(x: number, y: number, z: number, size: number, r: number, g: number, b: number, k: number): void { if (this.gn >= 400) return; this.glows.set([x, y, z, size, r, g, b, k], this.gn++ * 8); }
  light(x: number, y: number, z: number, power: number, life: number, r = 1, g = 0.62, b = 0.3, fire = false): void {
    power *= fire ? this.atm.fire : this.atm.flash;
    let s = this.lights[0]; if (!s) return; let bv = 1e18;
    for (const l of this.lights) { const v = l.t >= l.life ? -1 : l.i * (1 - l.t / l.life); if (v < bv) { bv = v; s = l; } }
    if (bv > power) return; s.x = x; s.y = y; s.z = z; s.i = power; s.t = 0; s.life = life; s.r = r; s.g = g; s.b = b;
  }
  debris(x: number, y: number, z: number, n: number, sp: number, up: number, size: number, r: number, g: number, b: number, heat = 0.3): void {
    n = Math.ceil(n * Math.min(1, this.q.debris / 900));
    for (let i = 0; i < n; i++) {
      const o = this.dh * 14; this.dh = (this.dh + 1) % this.q.debris; this.dn = Math.min(this.q.debris, this.dn + 1); const a = R() * 6.28, v = sp * (0.25 + R()), s = size * (0.35 + R() * R() * 1.3), c = 0.6 + R() * 0.6;
      this.D.set([x + (R() - 0.5) * size * 3, y + R() * size, z + (R() - 0.5) * size * 3, Math.cos(a) * v, up * (0.3 + R()), Math.sin(a) * v, s, a, (R() - 0.5) * 14, 0, r * c, g * c, b * c, heat], o);
    }
  }
  tracer(x: number, y: number, z: number, bx: number, by: number, bz: number, c: number): void { const o = this.sh * 9; this.sh = (this.sh + 1) % 300; this.sn = Math.min(300, this.sn + 1); this.small.set([x, y, z, bx, by, bz, 0, Math.hypot(bx - x, by - y, bz - z) / 420, c], o); }

  blast(kind: ShellKind, x: number, y: number, z: number): void {
    const k = this.q.particles >= 2000 ? 1 : 0.5, G = this.g, dirt = [0.2, 0.165, 0.125] as const;
    const dust = (n: number, r: number, h: number, s: number, life: number): void => { for (let i = 0; i < n * k; i++) { const a = R() * 6.28, v = r * (0.5 + R()); this.puff(x + Math.cos(a) * s * 0.4, y + 0.3, z + Math.sin(a) * s * 0.4, Math.cos(a) * v, h * R(), Math.sin(a) * v, s * (0.6 + R() * 0.6), s * 0.5, life * (0.6 + R() * 0.7), 0, 1, dirt[0] * 1.5, dirt[1] * 1.5, dirt[2] * 1.5, 0.5, 2.2, 0.15); } };
    const ball = (n: number, s: number, up: number, life: number, t: number): void => { for (let i = 0; i < n * k; i++) { const a = R() * 6.28, e = R(), v = s * 2.6 * (0.3 + R()); this.puff(x + (R() - 0.5) * s, y + s * 0.4 + R() * s * 0.6, z + (R() - 0.5) * s, Math.cos(a) * v * (1 - e * 0.6), up * (0.4 + e), Math.sin(a) * v * (1 - e * 0.6), s * (0.55 + R() * 0.55), s * 0.55, life * (0.55 + R() * 0.8), t * (0.75 + R() * 0.45), 2.6, 0.05, 0.045, 0.042, 0.92, 1.9, 1.5); } };
    const spark = (n: number, v: number): void => { this.debris(x, y + 0.3, z, n, v, v * 1.1, 0.1, 6, 2.6, 0.7, 2); };
    const col = (n: number, s: number, up: number): void => { for (let i = 0; i < n * k; i++) { const f = i / n; this.puff(x + (R() - 0.5) * s, y + 0.5, z + (R() - 0.5) * s, (R() - 0.5) * 3, up * (0.35 + f), (R() - 0.5) * 3, s * (0.5 + R() * 0.4), s * 0.32, 3.2 + R() * 2, 0, 1, dirt[0], dirt[1], dirt[2], 0.75, 1.5, 0.1); } };
    if (kind !== '25') { const b = kind === '105' || kind === 'arty'; this.air.add(x, z, b ? 17 : 9, b ? 0.24 : 0.08); }
    switch (kind) {
      case '25': dust(3, 3, 3, 0.8, 0.9); this.glow(x, y + 0.4, z, 2.4, 1, 0.6, 0.25, 7); this.puff(x, y + 0.4, z, 0, 2, 0, 0.7, 1.4, 0.3, 0.9, 6, 0.08, 0.07, 0.06, 0.8, 2, 1); if (R() < 0.35) { this.debris(x, y, z, 3, 5, 6, 0.12, 0.16, 0.13, 0.1); this.light(x, y + 1, z, 260, 0.08); } G.scorch(x, z, 1.4, 0.12); G.warm(x, z, 1.6, 0.4); break;
      case '40': case 'tank': case 'rocket': ball(9, 1.5, 5, 0.75, 1.15); dust(9, 7, 4, 1.7, 1.9); col(5, 1.3, 9); spark(6, 9); this.debris(x, y, z, 12, 8, 10, 0.24, 0.17, 0.14, 0.11); this.light(x, y + 2, z, 2600, 0.22); this.glow(x, y + 1, z, 8, 1, 0.62, 0.3, 9); G.scorch(x, z, 3.4, 0.5); G.warm(x, z, 4, 0.9); break;
      case 'mortar': ball(4, 1.4, 4, 0.5, 1); col(9, 1.9, 13); dust(12, 9, 3, 2.1, 2.6); this.debris(x, y, z, 14, 8, 12, 0.25, 0.17, 0.14, 0.11); this.light(x, y + 2, z, 2200, 0.18); this.glow(x, y + 1, z, 8, 1, 0.62, 0.3, 7); G.scorch(x, z, 3.6, 0.42); G.warm(x, z, 4, 0.8); break;
      case '105': case 'arty': {
        const b = kind === '105' ? 1 : 0.75; ball(30 * b, 3.6 * b, 10, 1.7, 1.45); ball(10 * b, 2.2, 17, 1.1, 1.6); col(16, 3.2 * b, 24); dust(30, 21, 4, 4.2 * b, 4.4); spark(26, 19); this.debris(x, y, z, 46 * b, 13, 19, 0.45, 0.16, 0.13, 0.1);
        // Lingering column.
        for (let i = 0; i < 16 * k * b; i++) this.puff(x + (R() - 0.5) * 4, y + 2 + R() * 7, z + (R() - 0.5) * 4, (R() - 0.5) * 2, 2.5 + R() * 3.5, (R() - 0.5) * 2, 3 + R() * 2, 0.8, 7 + R() * 7, 0.25, 1.5, 0.13, 0.118, 0.104, 0.6, 0.6, 0.25);
        this.light(x, y + 5, z, 17000 * b, 0.55); this.light(x, y + 9, z, 5000 * b, 1.3, 1, 0.42, 0.14); this.glow(x, y + 3, z, 34 * b, 1, 0.66, 0.36, 12); G.scorch(x, z, 9.5 * b, 0.62); G.warm(x, z, 10 * b, 1); this.shake = Math.max(this.shake, 0.8 * b); break;
      }
      case 'aa': for (let i = 0; i < 8; i++) this.puff(x, y, z, (R() - 0.5) * 14, (R() - 0.5) * 14, (R() - 0.5) * 14, 2.4, 2, 2.4, 1.1, 3, 0.05, 0.05, 0.05, 0.9, 2.5, 0); this.glow(x, y, z, 26, 1, 0.6, 0.3, 9); break;
    }
  }
  event(e: Ev): void {
    switch (e.k) {
      case 'boom': this.blast(e.s as ShellKind, e.x, e.y, e.z); break;
      case 'small': { this.tracer(e.x, e.y, e.z, e.bx, e.by, e.bz, e.a); this.glow(e.x + Math.sign(e.bx - e.x) * 0.5, e.y, e.z + Math.sign(e.bz - e.z) * 0.5, 0.95, 1, 0.65, 0.3, 5); if (R() < 0.2) this.light(e.x, e.y + 0.6, e.z, 55, 0.05); if (R() < 0.35) this.puff(e.bx, e.by, e.bz, 0, 1.4, 0, 0.4, 0.8, 0.7, 0, 1, 0.3, 0.25, 0.2, 0.4, 2, 0); break; }
      case 'shell': if (e.s === 'aa') { this.glow(e.x, e.y + 1.4, e.z, 2.2, 1, 0.6, 0.25, 6); this.light(e.x, e.y + 2, e.z, 320, 0.07); } else { this.glow(e.x, e.y + 0.5, e.z, 4, 1, 0.65, 0.35, 7); this.light(e.x, e.y + 1.5, e.z, 1100, 0.12); for (let i = 0; i < 6; i++) this.puff(e.x, e.y, e.z, (R() - 0.5) * 5, 1 + R() * 2, (R() - 0.5) * 5, 0.8, 1.2, 1.3, i < 2 ? 0.8 : 0, 7, 0.36, 0.33, 0.29, 0.45, 2.4, 0.3); } break;
      case 'chunk': {
        const w = e.s === 'wall' ? 0.4 : 1; this.debris(e.x, e.y, e.z, 13 * w + 2, 5, 6, 0.75 * (0.5 + w / 2), 0.33, 0.29, 0.235, 0.2);
        for (let i = 0; i < 6 * w; i++) this.puff(e.x + (R() - 0.5) * 4, e.y + (R() - 0.5) * 2, e.z + (R() - 0.5) * 4, (R() - 0.5) * 5, R() * 1.5, (R() - 0.5) * 5, 1.9, 1, 3.4 + R() * 2.5, 0, 1, 0.34, 0.3, 0.25, 0.6, 1.4, 0.05); break; }
      case 'collapse': { const s = e.a; this.air.add(e.x, e.z, 14 + s, 0.3); for (let i = 0; i < 34; i++) { const a = R() * 6.28, v = 4 + R() * 9; this.puff(e.x + Math.cos(a) * s * 0.4, e.y + R() * 5, e.z + Math.sin(a) * s * 0.4, Math.cos(a) * v, R() * 2.6, Math.sin(a) * v, 3 + R() * 2.4, 1.2, 6 + R() * 7, 0, 1, 0.3, 0.265, 0.22, 0.7, 1.1, 0.06); } this.g.rubble(e.x, e.z, s * 0.75); this.g.scorch(e.x, e.z, s * 0.6, 0.35); this.shake = Math.max(this.shake, 0.4); break; }
      case 'wreck': this.blast('40', e.x, e.y + 1, e.z); for (let i = 0; i < 12; i++) this.puff(e.x + (R() - 0.5) * 2, e.y + 1.5, e.z + (R() - 0.5) * 2, (R() - 0.5) * 6, 5 + R() * 7, (R() - 0.5) * 6, 1.7, 1.8, 1.3 + R(), 1.35, 1.7, 0.03, 0.03, 0.03, 0.95, 1.4, 1.4); this.debris(e.x, e.y + 1, e.z, 16, 9, 13, 0.4, 0.06, 0.055, 0.05, 1.3); this.light(e.x, e.y + 4, e.z, 6000, 0.6); this.g.scorch(e.x, e.z, 5, 0.8); break;
      case 'tree': this.debris(e.x, e.y + 2, e.z, 9, 6, 6, 0.4, 0.09, 0.1, 0.05, 0.2); break;
      case 'flare': break;
      case 'missile': for (let i = 0; i < 14; i++) this.puff(e.x, e.y, e.z, (R() - 0.5) * 9, R() * 2, (R() - 0.5) * 9, 1.4, 1.8, 3.5, i < 3 ? 1 : 0, 5, 0.42, 0.4, 0.38, 0.6, 1.8, 0.1); this.light(e.x, e.y + 2, e.z, 1600, 0.4); break;
      default:
    }
  }

  private acc = 0;
  /** Emitters that follow sim state. */
  private emitters(dt: number, eyeX: number, eyeZ: number): void {
    const w = this.w; this.acc += dt; const lo = this.q.particles < 1000, step = lo ? 0.12 : 0.055; if (this.acc < step) return; this.acc = Math.min(this.acc - step, 0.1);
    for (const f of w.fires) {
      const v = Math.min(1, (f.life - f.t) / 8) * Math.min(1, f.t + 0.3), y = w.t.height(f.x, f.z) + 0.4;
      for (let i = 0; i < (lo ? 1 : 2); i++) this.puff(f.x + (R() - 0.5) * f.r * 1.3, y + R() * 0.8, f.z + (R() - 0.5) * f.r * 1.3, this.wind[0] * 0.4, 2 + R() * 2.6, this.wind[1] * 0.4, (0.5 + R() * 0.7) * f.r * 0.55 * v, 0.35, 0.5 + R() * 0.6, (0.8 + R() * 0.45) * v, 1.5, 0.04, 0.035, 0.03, 0.85, 0.8, 1.6);
      if (R() < (lo ? 0.3 : 0.4)) this.puff(f.x + (R() - 0.5) * f.r, y + 1.8, f.z + (R() - 0.5) * f.r, this.wind[0] * 0.6, 3 + R() * 1.6, this.wind[1] * 0.6, f.r * 0.65, 0.95, 8 + R() * 6, 0.16, 1.4, 0.08, 0.073, 0.066, 0.56 * v, 0.28, 0.2);
      if (R() < 0.12) this.debris(f.x, y + 1, f.z, 1, 1.4, 5, 0.07, 6, 2.2, 0.4, 2);
      this.g.warm(f.x, f.z, f.r * 1.4, 0.9 * v); this.air.add(f.x, f.z, 5 + f.r * 1.5, 0.005 * f.r * v); this.air.ember(); if (Math.abs(f.x - eyeX) + Math.abs(f.z - eyeZ) < 220) this.light(f.x + (R() - 0.5) * 0.5, y + 2.2, f.z, (130 + R() * 90) * v * f.r, 0.16, 1, 0.48, 0.17, true);
    }
    for (const s of w.squads) if (!s.dead && s.def.vehicle && s.m[0]!.spd > 1.5 && w.knows(0, s)) { const m = s.m[0]!; this.puff(m.x - Math.sin(m.h) * 2.6 + (R() - 0.5) * 2, m.y + 0.3, m.z - Math.cos(m.h) * 2.6 + (R() - 0.5) * 2, (R() - 0.5), 0.5 + R(), (R() - 0.5), 0.8, 0.9, 2 + R() * 1.4, 0, 1, 0.3, 0.255, 0.19, 0.27, 1, 0.1); }
    for (const m of w.missiles) if (m.on) for (let i = 0; i < 2; i++) this.puff(m.x - m.vx * 0.017 * i, m.y - m.vy * 0.017 * i, m.z - m.vz * 0.017 * i, (R() - 0.5), (R() - 0.5), (R() - 0.5), 0.9, 0.9, 3.4, i ? 0 : 1, 9, 0.5, 0.48, 0.45, 0.6, 1, 0);
    for (const b of w.barrages) if (b.side === 0 && R() < 0.8) this.puff(b.x + (R() - 0.5), w.t.height(b.x, b.z) + 0.4, b.z + (R() - 0.5), 0, 2.4, 0, 0.8, 0.9, 3, 0, 1, 0.55, 0.12, 0.05, 0.65, 0.5, 0.5);
    // Gusts lift dust off dry ground.
    if (this.atm.dust > 0.4 && this.atm.rain < 0.02 && R() < this.atm.dust * 0.12 * Math.min(1, this.atm.wind / 5)) { const a = R() * 6.28, d = R() * 70, x = eyeX + Math.cos(a) * d, z = eyeZ + Math.sin(a) * d; if (w.t.inside(x, z)) this.puff(x, w.t.height(x, z) + 0.8, z, this.wind[0], 0.4, this.wind[1], 3 + R() * 3, 1.6, 4 + R() * 3, 0, 1, 0.3, 0.25, 0.18, 0.13 * Math.min(2, this.atm.dust), 0.6, 0.05); }
    const g = w.gs; if (w.time - g.flareT < 1.6) for (let i = 0; i < 5; i++) { const a = R() * 6.28; this.flares.push([g.x, g.y - 3, g.z, Math.cos(a) * 32 + g.vx * 0.5, -8 - R() * 14, Math.sin(a) * 32 + g.vz * 0.5, 0]); if (this.flares.length > 60) this.flares.shift(); }
  }
  private flares: number[][] = [];

  update(dt: number, al: number, cam: THREE.PerspectiveCamera, focusX: number, focusZ: number, strobe: boolean): void {
    this.shake *= Math.exp(-dt * 4.5);
    this.emitters(dt, focusX, focusZ);
    const P = this.p, w = this.w; let n = this.n;
    for (let i = 0; i < n; i++) {
      const o = i * 20; P[o + 10] = P[o + 10]! + dt;
      if (P[o + 10]! >= P[o + 11]!) { n--; P.copyWithin(o, n * 20, n * 20 + 20); i--; continue; }
      const dr = Math.exp(-P[o + 18]! * dt); P[o + 3] = P[o + 3]! * dr + this.wind[0] * (1 - dr); P[o + 4] = P[o + 4]! * dr + P[o + 19]! * dt * (1 + P[o + 12]! * 4); P[o + 5] = P[o + 5]! * dr + this.wind[1] * (1 - dr);
      P[o] = P[o]! + P[o + 3]! * dt; P[o + 1] = P[o + 1]! + P[o + 4]! * dt; P[o + 2] = P[o + 2]! + P[o + 5]! * dt;
      P[o + 6] = P[o + 6]! + P[o + 7]! * dt; P[o + 8] = P[o + 8]! + P[o + 9]! * dt; P[o + 12] = P[o + 12]! * Math.exp(-P[o + 13]! * dt);
    }
    this.n = n;
    // Tracers, shells, missiles, flares.
    const T = this.tr; T.begin();
    const e = cam.position, beam = (x: number, y: number, z: number, dx: number, dy: number, dz: number, l: number, wd: number, r: number, g: number, b: number): void => {
      const k = Math.hypot(dx, dy, dz) + 1e-5; dx /= k; dy /= k; dz /= k; let ax = dy * (e.z - z) - dz * (e.y - y), ay = dz * (e.x - x) - dx * (e.z - z), az = dx * (e.y - y) - dy * (e.x - x); const m = Math.hypot(ax, ay, az) + 1e-5; ax /= m; ay /= m; az /= m;
      const bx = dy * az - dz * ay, by = dz * ax - dx * az, bz = dx * ay - dy * ax; T.tint(T.basis(ax * wd, ay * wd, az * wd, bx * wd, by * wd, bz * wd, dx * l, dy * l, dz * l, x, y, z), r, g, b);
    };
    for (let i = 0; i < this.sn; i++) { const o = i * 9, S = this.small; if (S[o + 6]! >= S[o + 7]!) continue; S[o + 6] = S[o + 6]! + dt; const f = Math.min(1, S[o + 6]! / S[o + 7]!), dx = S[o + 3]! - S[o]!, dy = S[o + 4]! - S[o + 1]!, dz = S[o + 5]! - S[o + 2]!, f0 = S[o + 8]! === 0; beam(S[o]! + dx * f, S[o + 1]! + dy * f, S[o + 2]! + dz * f, dx, dy, dz, 5, 0.09, f0 ? 6 : 7, f0 ? 4 : 1.8, f0 ? 2.2 : 0.6); }
    const zoom = cam.fov < 20 && Math.hypot(e.x - 256, e.z - 256) > 300 ? 1.7 : 1;
    for (const s of w.shells) if (s.on) {
      const x = s.px + (s.x - s.px) * al, y = s.py + (s.y - s.py) * al, z = s.pz + (s.z - s.pz) * al;
      if (s.kind === '25') { if (s.id % 3 === 0) beam(x, y, z, s.vx, s.vy, s.vz, 16, 0.2 * zoom, 9, 3.2, 1); }
      else if (s.kind === 'aa') beam(x, y, z, s.vx, s.vy, s.vz, 11, 0.45, 9, 2.4, 0.6);
      else { const b = s.kind === '105' || s.kind === 'arty'; beam(x, y, z, s.vx, s.vy, s.vz, b ? 9 : s.kind === 'mortar' ? 2 : 7, b ? 0.45 * zoom : 0.26 * zoom, 9, 4.4, 1.7); if (s.kind === 'rocket' && R() < 0.8) this.puff(x, y, z, 0, 0.3, 0, 0.5, 0.8, 1.4, 0.3, 6, 0.4, 0.38, 0.35, 0.5, 1, 0); }
    }
    for (const m of w.missiles) if (m.on) { const x = m.px + (m.x - m.px) * al, y = m.py + (m.y - m.py) * al, z = m.pz + (m.z - m.pz) * al; beam(x, y, z, m.vx, m.vy, m.vz, 3, 0.35, 2, 2, 2); this.glow(x, y, z, 6, 1, 0.7, 0.4, 5); }
    for (let i = this.flares.length - 1; i >= 0; i--) { const f = this.flares[i]!; f[6]! += dt; if (f[6]! > 4) { this.flares.splice(i, 1); continue; } f[4]! -= 5 * dt; f[0]! += f[3]! * dt; f[1]! += f[4]! * dt; f[2]! += f[5]! * dt; this.glow(f[0]!, f[1]!, f[2]!, 9, 1, 0.8, 0.6, 9); if (R() < 0.4) this.puff(f[0]!, f[1]!, f[2]!, 0, 0, 0, 1.4, 1.4, 2.5, 0.4, 3, 0.6, 0.58, 0.55, 0.4, 0.5, 0); }
    T.end();
    if (strobe) for (const s of w.squads) if (!s.dead && s.side === 0 && (w.time + s.id * 0.13) % 1.1 < 0.1) this.glow(s.x, s.y + (s.def.vehicle ? 3.4 : 2.8), s.z, AU.uSkyP.value.x < 0.3 ? 1.1 : 2, 0.7, 0.9, 1, AU.uSkyP.value.x < 0.3 ? 0.5 : 8);
    // Debris: bounce, settle, then rest until the ring buffer reuses the slot.
    const D = this.D, B = this.deb; B.begin();
    for (let i = 0; i < this.dn; i++) {
      const o = i * 14, s = D[o + 6]!; D[o + 9] = D[o + 9]! + dt; const age = D[o + 9]!, ember = D[o + 13]! > 1.5; if (ember && age > 1.6) continue;
      if (D[o + 8] !== 0) {
        D[o + 4] = D[o + 4]! - 14 * dt; D[o] = D[o]! + D[o + 3]! * dt; D[o + 1] = D[o + 1]! + D[o + 4]! * dt; D[o + 2] = D[o + 2]! + D[o + 5]! * dt; D[o + 7] = D[o + 7]! + D[o + 8]! * dt; const h = w.t.height(D[o]!, D[o + 2]!) + s * 0.4;
        if (D[o + 1]! < h) { D[o + 1] = h; if (Math.abs(D[o + 4]!) < 2.4) D[o + 8] = 0; else { D[o + 4] = -D[o + 4]! * 0.32; D[o + 3] = D[o + 3]! * 0.5; D[o + 5] = D[o + 5]! * 0.5; D[o + 8] = D[o + 8]! * 0.5; } }
      }
      const sink = age > 40 ? Math.min(1, (age - 40) / 10) : 0; if (sink >= 1) continue;
      const a = D[o + 7]!, c = Math.cos(a), q = Math.sin(a), k = s * (1 - sink), f = ember ? Math.max(0, 1 - age / 1.6) : 1;
      B.tint(B.basis(c * k, q * k * 0.6, -q * k * 0.8, -q * k * 0.7, c * k * 0.8, q * k * 0.3, q * k * 0.7, -q * k * 0.3, c * k, D[o]!, D[o + 1]!, D[o + 2]!), D[o + 10]! * f, D[o + 11]! * f, D[o + 12]! * f, D[o + 13]! * Math.exp(-age * 0.25));
    }
    B.end();
    // Lights, brightest first: they light smoke, fog and wet ground, cast shadows and spill into the probe grid.
    this.g.resetProbes(); const O = this.ord, V = this.val; O.length = 0;
    for (let i = 0; i < this.lights.length; i++) {
      const s = this.lights[i]!; s.t += dt; const k = Math.max(0, 1 - s.t / s.life), v = s.i * k * k; V[i] = v; let p = O.length; O.push(i); while (p > 0 && V[O[p - 1]!]! < v) { O[p] = O[p - 1]!; p--; } O[p] = i; if (v <= 0) continue;
      const sp = Math.min(1.6, v / 5500); this.g.spill(s.x, s.z, 12 + Math.min(46, Math.sqrt(v) * 0.42), sp * s.r, sp * s.g, sp * s.b);
    }
    const lp = AU.uLp.value, lc = AU.uLc.value, kp = AU.uKey.value, kc = AU.uKeyC.value, t = w.t;
    for (let j = 0; j < Math.max(4, O.length); j++) {
      const s = j < O.length ? this.lights[O[j]!]! : null, v = s ? V[O[j]!]! : 0, l = this.lights[j]?.l;
      if (l) { l.intensity = v; if (s && v > 0) { l.position.set(s.x, s.y, s.z); l.color.setRGB(s.r, s.g, s.b); } else l.position.y = -500; }
      if (j < 4) { if (s && v > 0) { lp[j]!.set(s.x, s.y, s.z, 1); lc[j]!.set(s.r * v, s.g * v, s.b * v); } else lc[j]!.set(0, 0, 0); }
      // Shadows are traced from above the roof the light sits on.
      if (j < 2) { if (s && v > 0) { kp[j]!.set(s.x, Math.max(s.y, t.top(s.x, s.z) + 1.5), s.z, this.atm.shadows); kc[j]!.copy(lc[j]!); } else { kp[j]!.w = 0; kc[j]!.set(0, 0, 0); } }
    }
    this.upload(cam, dt);
  }
  private upload(cam: THREE.PerspectiveCamera, dt: number): void {
    const P = this.p, n = this.n, e = cam.matrixWorld.elements, fx = -e[8]!, fy = -e[9]!, fz = -e[10]!, c = cam.position, C = this.cnt; let lo = 1e9, hi = -1e9;
    for (let i = 0; i < n; i++) { const o = i * 20, d = (P[o]! - c.x) * fx + (P[o + 1]! - c.y) * fy + (P[o + 2]! - c.z) * fz; if (d < lo) lo = d; if (d > hi) hi = d; }
    const k = 255 / Math.max(0.001, hi - lo); C.fill(0);
    for (let i = 0; i < n; i++) { const o = i * 20, d = (P[o]! - c.x) * fx + (P[o + 1]! - c.y) * fy + (P[o + 2]! - c.z) * fz, b = 255 - (((d - lo) * k) | 0); this.key[i] = b; C[b + 1] = C[b + 1]! + 1; }
    for (let i = 0; i < 256; i++) C[i + 1] = C[i + 1]! + C[i]!;
    for (let i = 0; i < n; i++) { const b = this.key[i]!; this.order[C[b]!] = i; C[b] = C[b]! + 1; }
    const A = this.iA, B = this.iB, Q = this.iC; let m = 0;
    for (let j = 0; j < n; j++) {
      const i = this.order[j]!, o = i * 20, q = m++ * 4, f = P[o + 10]! / P[o + 11]!;
      A[q] = P[o]!; A[q + 1] = P[o + 1]!; A[q + 2] = P[o + 2]!; A[q + 3] = P[o + 6]!; B[q] = P[o + 8]!; B[q + 1] = P[o + 17]! * Math.min(1, f * 14 + 0.25) * (1 - f * f); B[q + 2] = P[o + 12]!; B[q + 3] = 0;
      Q[q] = P[o + 14]!; Q[q + 1] = P[o + 15]!; Q[q + 2] = P[o + 16]!; Q[q + 3] = (P[o + 11]! * 13.7) % 1;
    }
    for (let i = 0; i < this.gn && m < MAX; i++) { const o = i * 8, q = m++ * 4, G = this.glows; A[q] = G[o]!; A[q + 1] = G[o + 1]!; A[q + 2] = G[o + 2]!; A[q + 3] = G[o + 3]!; B[q] = 0; B[q + 1] = 1; B[q + 2] = G[o + 7]!; B[q + 3] = 1; Q[q] = G[o + 4]!; Q[q + 1] = G[o + 5]!; Q[q + 2] = G[o + 6]!; Q[q + 3] = 0; }
    if (dt > 0) this.gn = 0;
    this.geo.instanceCount = m; for (const a of this.at) { a.clearUpdateRanges(); a.addUpdateRange(0, m * 4); a.needsUpdate = true; }
  }
  get count(): number { return this.n; }
}
