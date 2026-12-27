import * as THREE from 'three';
import { MAP } from '../sim/data';
import { type Atmos } from './atmos';
import { AU, type Quality, U } from './shared';

const N = 128, S = MAP / N;
const VS = `
attribute vec4 iS;uniform vec3 uFoc,uOff,uBox;uniform vec4 uWx;uniform float uTime,uRain,uPix,uZoom,uDust,uEmber;uniform sampler2D uHm;
varying vec2 vP;varying vec4 vC;varying vec3 vW;varying float vD,vK;
float h1(float n){return fract(sin(n)*43758.5453);}
void main(){vP=position.xy;vec4 s=iS;vec3 p=uFoc+uBox*(fract(s.xyz+(uOff-uFoc)/uBox)-.5);p.y+=uBox.y*.42;vec3 side,up;float sz=1.,ln=1.;vC=vec4(0.);vK=0.;
 vec3 V=normalize(cameraPosition-p);vec3 R=vec3(viewMatrix[0][0],viewMatrix[1][0],viewMatrix[2][0]),Y=vec3(viewMatrix[0][1],viewMatrix[1][1],viewMatrix[2][1]);
 float dist=length(cameraPosition-p),px=dist*uPix;
 if(uRain>.5){
  if(s.w<.72){up=normalize(vec3(uWx.z,-24.,uWx.w));side=normalize(cross(up,V));sz=max(.012*uZoom,px*.55);ln=1.15*uZoom*(.7+s.w);vC=vec4(1.,1.,1.,.2);}
  else{float t=uTime*2.3+s.w*37.,c=floor(t);t-=c;p.xz=uFoc.xz+uBox.xz*(vec2(h1(c+s.x*91.),h1(c*1.7+s.z*57.))-.5);p.y=texture2D(uHm,p.xz/512.).r+.1*uZoom;side=R;up=Y;sz=(.06+.2*t)*uZoom;ln=sz*.42;vC=vec4(1.,1.,1.,.36*(1.-t));vK=1.;}
 }else{
  vec3 w=vec3(sin(uTime*.9+s.w*40.),sin(uTime*.7+s.x*31.),cos(uTime*.8+s.z*37.));p+=w*.8;side=R;up=Y;
  if(s.w<uDust*.09){p.y=texture2D(uHm,p.xz/512.).r+1.;sz=ln=(5.+s.x*9.)*min(uZoom,3.);vC=vec4(1.25,1.,.72,.13);vK=2.;}
  else if(s.w>1.-uEmber*.3){sz=ln=max(.045*uZoom,px*.8);vC=vec4(9.,3.4,.8,.9*(.5+.5*sin(uTime*9.+s.x*60.)));vK=3.;}
  else{sz=ln=max((.02+.05*s.x)*uZoom,px*.7);vC=s.x>.55?vec4(.55,.53,.5,.4):vec4(1.2,1.,.75,.34);vK=1.5;}
 }
 vW=p+side*position.x*sz+up*position.y*ln;vec4 mv=viewMatrix*vec4(vW,1.);vD=-mv.z;gl_Position=projectionMatrix*mv;}`;
const FS = `
uniform sampler2D uDepth;uniform vec2 uRes,uNF;uniform vec3 uSunC,uAmb;uniform vec4 uKey[2];uniform vec3 uKeyC[2];varying vec2 vP;varying vec4 vC;varying vec3 vW;varying float vD,vK;
void main(){float d=texture2D(uDepth,gl_FragCoord.xy/uRes).r,z=uNF.x*uNF.y/(uNF.y-d*(uNF.y-uNF.x)),so=clamp((z-vD)/(vK>1.8&&vK<2.5?4.:.3),0.,1.);if(so<=0.)discard;
 float r=length(vP),a=vK<.5?(1.-abs(vP.x))*(1.-abs(vP.y)):vK<1.2?smoothstep(.3,.0,abs(r-.65)):vK<2.5?pow(max(0.,1.-r),1.6):max(0.,1.-r);a*=vC.a*so;if(a<.003)discard;
 vec3 c=vC.rgb;if(vK<2.8){vec3 l=uAmb*1.7+uSunC*.1;for(int i=0;i<2;i++){vec3 q=uKey[i].xyz-vW;l+=uKeyC[i]*(.05/(12.+dot(q,q)));}c*=l;}
 gl_FragColor=vec4(c*a,vK>2.8?0.:a);}`;

/** Battle smoke that hangs and drifts, plus rain, splashes, dust, ash and embers in one draw call. */
export class Air {
  private a = new Float32Array(N * N); private b = new Float32Array(N * N); private px = new Uint8Array(N * N); private tex: THREE.DataTexture; private live = 0; private acc = 0; private hot = 0;
  readonly mesh: THREE.Mesh; readonly mat: THREE.ShaderMaterial; private geo = new THREE.InstancedBufferGeometry(); private off = new THREE.Vector3();
  constructor(private q: Quality, scene: THREE.Scene, shared: Record<string, THREE.IUniform>) {
    this.tex = new THREE.DataTexture(this.px, N, N, THREE.RedFormat); this.tex.magFilter = this.tex.minFilter = THREE.LinearFilter; this.tex.needsUpdate = true; AU.uSmoke.value = this.tex;
    const s = new Float32Array(q.weather * 4); let h = 7; for (let i = 0; i < s.length; i++) { h = (Math.imul(h, 1103515245) + 12345) >>> 0; s[i] = (h >>> 8) / 16777216; }
    this.geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3)); this.geo.setIndex([0, 1, 2, 0, 2, 3]); this.geo.setAttribute('iS', new THREE.InstancedBufferAttribute(s, 4));
    this.mat = new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: FS, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      uniforms: { ...AU, uTime: U.uTime, uDepth: shared.uDepth!, uRes: shared.uRes!, uNF: shared.uNF!, uFoc: { value: new THREE.Vector3() }, uOff: { value: this.off }, uBox: { value: new THREE.Vector3() }, uRain: { value: 0 }, uPix: { value: 0 }, uZoom: { value: 1 }, uDust: { value: 0 }, uEmber: { value: 0 } } });
    this.mesh = new THREE.Mesh(this.geo, this.mat); this.mesh.frustumCulled = false; this.mesh.renderOrder = 2; scene.add(this.mesh);
  }
  /** Leave smoke in the air. */
  add(x: number, z: number, r: number, v: number): void {
    for (let j = Math.max(0, Math.floor((z - r) / S)); j <= Math.min(N - 1, (z + r) / S); j++) for (let i = Math.max(0, Math.floor((x - r) / S)); i <= Math.min(N - 1, (x + r) / S); i++) { const d = Math.hypot((i + 0.5) * S - x, (j + 0.5) * S - z) / r; if (d < 1) { const o = j * N + i; this.a[o] = Math.min(1.4, this.a[o]! + v * (1 - d * d)); } }
    this.live = 1;
  }
  ember(): void { this.hot = Math.min(1, this.hot + 0.02); }
  private flow(dt: number, linger: number): void {
    const A = this.a, B = this.b, W = AU.uWx.value, ox = (W.z * dt) / S, oz = (W.w * dt) / S, k = Math.exp(-dt / Math.max(0.5, 24 * linger)); let top = 0;
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const x = i - ox, z = j - oz, i0 = Math.floor(x), j0 = Math.floor(z), o = j * N + i; if (i0 < 1 || j0 < 1 || i0 >= N - 2 || j0 >= N - 2) { B[o] = 0; continue; }
      const u = x - i0, v = z - j0, c = j0 * N + i0, m = (A[c]! * (1 - u) + A[c + 1]! * u) * (1 - v) + (A[c + N]! * (1 - u) + A[c + N + 1]! * u) * v, s = (m * 0.94 + (A[c - 1]! + A[c + 2]! + A[c - N]! + A[c + 2 * N]!) * 0.015) * k; B[o] = s; if (s > top) top = s; this.px[o] = Math.min(255, s * 180);
    }
    this.a = B; this.b = A; this.live = top > 0.004 ? 1 : 0; this.tex.needsUpdate = true;
  }
  update(dt: number, a: Atmos, cam: THREE.PerspectiveCamera, x: number, y: number, z: number, ext: number, amount: number, height: number): void {
    this.acc += dt; this.hot *= Math.exp(-dt * 0.5); if (this.acc > 0.12) { if (this.live) this.flow(this.acc, a.linger); this.acc = 0; }
    const rain = a.rain > 0.02, u = this.mat.uniforms, n = rain ? a.rain : a.motes; this.mesh.visible = n > 0.02 && U.uThermal.value < 0.5; this.geo.instanceCount = Math.max(1, Math.round(this.q.weather * n * amount));
    const W = AU.uWx.value, o = this.off, B = u.uBox!.value as THREE.Vector3; B.set(ext * 2.5, Math.min(60, ext * 0.75), ext * 2.5); o.x += W.z * dt * (rain ? 1 : 0.8); o.z += W.w * dt * (rain ? 1 : 0.8); o.y -= dt * (rain ? 24 : 0.25);
    (u.uFoc!.value as THREE.Vector3).set(x, y, z); u.uRain!.value = rain ? 1 : 0; u.uPix!.value = Math.tan((cam.fov * Math.PI) / 360) / height; u.uZoom!.value = Math.min(4, Math.max(1, ext / 45)); u.uDust!.value = Math.min(1.5, a.dust) * Math.min(1, a.wind / 4); u.uEmber!.value = this.hot;
  }
  dispose(): void { this.tex.dispose(); this.geo.dispose(); this.mat.dispose(); }
}
