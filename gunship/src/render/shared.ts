import * as THREE from 'three';

export type Tier = 0 | 1 | 2;
export interface Quality { name: string; fogDiv: number; mips: number; rays: number; weather: number; dpr: number; shadow: number; shadowEvery: number; fogSteps: number; particles: number; lights: number; ao: boolean; msaa: number; debris: number; tufts: boolean }
export const TIERS: readonly Quality[] = [
  { name: 'Low', fogDiv: 4, mips: 3, rays: 5, weather: 500, dpr: 1, shadow: 1024, shadowEvery: 2, fogSteps: 8, particles: 600, lights: 2, ao: false, msaa: 0, debris: 250, tufts: false },
  { name: 'Medium', fogDiv: 2, mips: 5, rays: 9, weather: 1800, dpr: 1.5, shadow: 2048, shadowEvery: 1, fogSteps: 16, particles: 2000, lights: 4, ao: false, msaa: 2, debris: 700, tufts: true },
  { name: 'High', fogDiv: 2, mips: 5, rays: 14, weather: 4500, dpr: 2, shadow: 4096, shadowEvery: 1, fogSteps: 32, particles: 6000, lights: 8, ao: true, msaa: 4, debris: 1600, tufts: true },
];

const V4 = (n: number): THREE.Vector4[] => Array.from({ length: n }, () => new THREE.Vector4()), V3 = (n: number): THREE.Vector3[] => Array.from({ length: n }, () => new THREE.Vector3());
/** Uniforms the sky, fog, ground and particles share. */
export const AU = {
  uSunD: { value: new THREE.Vector3(0, 1, 0) }, uSunC: { value: new THREE.Color() }, uAmb: { value: new THREE.Color() }, uFogC: { value: new THREE.Color() }, uSunF: { value: new THREE.Color() }, uSunV: { value: new THREE.Vector3(0, 1, 0) }, uMoonV: { value: new THREE.Vector3(0, 1, 0) },
  /** Drift x, z, cloud cover, cloud shadow strength. */ uCl: { value: new THREE.Vector4() },
  /** Wetness, rain, wind x, z. */ uWx: { value: new THREE.Vector4() },
  /** Density, falloff, patchiness, dust. */ uFog: { value: new THREE.Vector4() },
  /** Day, haze, sky light, sun power. */ uSkyP: { value: new THREE.Vector4() },
  /** Brightest lights first: place and shadow strength, colour. */ uKey: { value: V4(2) }, uKeyC: { value: V3(2) }, uLp: { value: V4(4) }, uLc: { value: V3(4) },
  /** Smoke hanging over the map; roof heights. */ uSmoke: { value: null as THREE.Texture | null }, uHm: { value: null as THREE.Texture | null },
};
export const CLOUD = `uniform vec4 uCl;uniform vec3 uSunD;
float cloudAt(vec2 p){float n=texture2D(uNoise,p*.0009).r*.6+texture2D(uNoise,p*.0031+.37).g*.28+texture2D(uNoise,p*.0093).b*.12;return smoothstep(.72-uCl.z*.55,.9-uCl.z*.5,n);}
vec2 cloudP(vec3 p){return p.xz+uSunD.xz*((420.-p.y)/uSunD.y)-uCl.xy*2.2;}
float cloudSh(vec3 p){return uCl.w<.01?1.:1.-uCl.w*cloudAt(cloudP(p));}`;
/** Light shadows traced through the roof-height map, so blasts and fires cast them without extra shadow passes. */
const KEYSH = (n: number): string => `uniform sampler2D uHm;uniform vec4 uKey[2],uWx;uniform vec3 uKeyC[2],uSunC,uAmb;
float keySh(vec3 p,vec4 k){vec3 d=k.xyz-p;float L=length(d),s=0.;if(k.w<.01||L>95.||L<5.)return 1.;for(int i=0;i<${n};i++){float t=3.2+(L-4.6)*(float(i)+.5)/${n}.;vec3 q=p+d*(t/L);s=max(s,smoothstep(0.,1.5,texture2D(uHm,q.xz/512.).r-q.y));}return 1.-s*k.w;}`;
const LIGHTS = THREE.ShaderChunk.lights_fragment_begin
  .replace('getPointLightInfo( pointLight, geometryPosition, directLight );', 'getPointLightInfo( pointLight, geometryPosition, directLight );\n#if UNROLLED_LOOP_INDEX < KEYS\nif(directLight.color.r>.004)directLight.color*=keySh(vWP,uKey[ i ]);\n#endif')
  .replace('getDirectionalLightInfo( directionalLight, directLight );', 'getDirectionalLightInfo( directionalLight, directLight );\ndirectLight.color*=cloudSh(vWP);');
let rays = 9;
/** Set before a view builds its materials. */
export const setRays = (n: number): void => { rays = n; };

/** Uniforms every world material shares. */
export const U = {
  uThermal: { value: 0 }, uTime: { value: 0 }, uFow: { value: 1 }, uGlow: { value: 0 },
  uVis: { value: null as THREE.Texture | null }, uProbe: { value: null as THREE.Texture | null },
  ...AU, uGround: { value: null as THREE.Texture | null }, uNoise: { value: null as THREE.Texture | null },
};

/** Adds thermal heat, fog of war, baked probe light and emissive spill to a Lambert material. */
export function patch<T extends THREE.Material>(mat: T, frag = '', instHeat = true): T {
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, U);
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>\n${instHeat ? 'attribute float aHeat;' : ''}\nattribute vec2 aVx;\nvarying vec2 vVx;varying vec3 vWP;`)
      .replace('#include <project_vertex>', `#include <project_vertex>\nvec4 wpp=vec4(transformed,1.);\n#ifdef USE_INSTANCING\nwpp=instanceMatrix*wpp;\n#endif\nvWP=(modelMatrix*wpp).xyz;vVx=aVx${instHeat ? '*vec2(aHeat,1.)' : ''};`);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uThermal,uTime,uFow,uGlow;uniform sampler2D uVis,uProbe,uGround,uNoise;varying vec2 vVx;varying vec3 vWP;\n#define KEYS ' + (rays > 9 ? 2 : 1) + '\n' + CLOUD + KEYSH(rays))
      .replace('#include <lights_fragment_begin>', LIGHTS)
      .replace('#include <color_fragment>', `#include <color_fragment>\nvec2 muv=vWP.xz/512.;float heat=vVx.x;\n${frag}`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        vec4 prb=texture2D(uProbe,muv);float upk=.55+.45*clamp(vWP.y*.0+1.,0.,1.);
        reflectedLight.indirectDiffuse*=prb.a*upk;
        reflectedLight.indirectDiffuse+=diffuseColor.rgb*prb.rgb;
        totalEmissiveRadiance+=diffuseColor.rgb*vVx.y*uGlow;
        vec3 wn=inverseTransformDirection(normal,viewMatrix);float wt=uWx.x*smoothstep(.5,.95,wn.y);
        if(wt>.01&&uThermal<.5){
          vec3 wz=texture2D(uNoise,vWP.xz*.031).rgb;float pd=wt*smoothstep(.74-.12*uWx.x,.79-.12*uWx.x,wz.r*.7+wz.g*.3),dk=mix(1.,.5,wt);
          vec2 rp=vec2(0.);if(uWx.y>.02){vec2 g=vWP.xz*1.3,f=fract(g)-.5;vec2 ih=floor(g);float sd=fract(sin(dot(ih,vec2(12.98,78.23)))*43758.5),t=fract(uTime*1.7+sd),r=length(f);rp=f/max(r,.02)*sin((r-t*.5)*34.)*smoothstep(.12,.0,abs(r-t*.5))*(1.-t)*uWx.y*.5;}
          vec3 V=normalize(cameraPosition-vWP),N=normalize(vec3(wn.x*(1.-pd)+rp.x,1.,wn.z*(1.-pd)+rp.y)),Rr=reflect(-V,N);float F=.035+.965*pow(1.-max(dot(N,V),0.),5.),gl=mix(24.,220.,pd);
          vec3 sp=uAmb*2.4*prb.a*mix(F*.35,.1+.9*F,pd);float lv=min(1.,dot(reflectedLight.directDiffuse,vec3(1.))/max(.001,dot(diffuseColor.rgb*uSunC,vec3(.3))));
          sp+=uSunC*lv*pow(max(dot(Rr,uSunD),0.),gl)*(.015+pd*1.4);
          for(int i=0;i<2;i++){vec3 d=uKey[i].xyz-vWP;float q=dot(d,d);sp+=uKeyC[i]/(30.+q)*pow(max(dot(Rr,d*inversesqrt(q)),0.),gl*.35)*(.02+pd*.22);}
          reflectedLight.directDiffuse*=dk;reflectedLight.indirectDiffuse*=mix(1.,.7,wt);totalEmissiveRadiance+=min(sp,vec3(6.))*wt;}`)
      .replace('#include <opaque_fragment>', `
        if(uThermal>.5){float lum=dot(diffuseColor.rgb,vec3(.333));
          float th=heat+lum*.3+.05*dot(normal,vec3(.45,.55,.6))-.01; outgoingLight=vec3(clamp(th,0.,1.6));}
        else{float vis=mix(1.,texture2D(uVis,muv).r,uFow);outgoingLight*=mix(.16,1.,vis);outgoingLight=mix(vec3(dot(outgoingLight,vec3(.3,.6,.1)))*vec3(.8,.92,1.1),outgoingLight,.4+.6*vis);}
        #include <opaque_fragment>
        gl_FragColor.a=1.-min(heat,1.6);`);
  };
  mat.customProgramCacheKey = () => `gs${instHeat}${frag.length}.${rays}`;
  return mat;
}
export const lambert = (): THREE.MeshLambertMaterial => patch(new THREE.MeshLambertMaterial({ vertexColors: true }));

export type Box = [number, number, number, number, number, number, number, number?, number?];
const col = new THREE.Color();
/** Voxel model from boxes: centre x,y,z, size w,h,d, colour, heat, glow. */
export function voxels(boxes: readonly Box[], heat = 0.3, under = true): THREE.BufferGeometry {
  const pos: number[] = [], nor: number[] = [], c: number[] = [], vx: number[] = [], idx: number[] = [];
  const F: [number, number, number][] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  let lo = 1e9, hi = -1e9; for (const b of boxes) { lo = Math.min(lo, b[1] - b[4] / 2); hi = Math.max(hi, b[1] + b[4] / 2); }
  for (const [x, y, z, w, h, d, hex, ht, gl] of boxes) {
    col.setHex(hex);
    for (const [nx, ny, nz] of F) {
      if (ny < 0 && !under) continue;
      const b = pos.length / 3, ux = ny !== 0 || nz !== 0 ? 1 : 0, uy = ux ? 0 : 1, uz = 0;
      const vx0 = ny * uz - nz * uy, vy0 = nz * ux - nx * uz, vz0 = nx * uy - ny * ux;
      for (const [s, t] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
        const px = x + ((nx + ux * s + vx0 * t) * w) / 2, py = y + ((ny + uy * s + vy0 * t) * h) / 2, pz = z + ((nz + uz * s + vz0 * t) * d) / 2;
        pos.push(px, py, pz); nor.push(nx, ny, nz);
        const k = 0.72 + 0.28 * Math.min(1, (py - lo) / Math.max(0.01, (hi - lo) * 0.7)); c.push(col.r * k, col.g * k, col.b * k); vx.push(ht ?? heat, gl ?? 0);
      }
      idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(c, 3)); g.setAttribute('aVx', new THREE.Float32BufferAttribute(vx, 2)); g.setIndex(idx);
  return g;
}

/** Instanced mesh with colour and heat per instance, filled front to back each frame or on change. */
export class Batch {
  readonly mesh: THREE.InstancedMesh;
  readonly mat: Float32Array; readonly col: Float32Array; readonly heat: Float32Array;
  n = 0;
  constructor(geo: THREE.BufferGeometry, readonly cap: number, scene: THREE.Object3D, cast = true, mat: THREE.Material = lambert()) {
    this.mesh = new THREE.InstancedMesh(geo, mat, cap);
    this.mat = this.mesh.instanceMatrix.array as Float32Array;
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3).fill(1), 3);
    this.col = this.mesh.instanceColor.array as Float32Array;
    const h = new THREE.InstancedBufferAttribute(new Float32Array(cap).fill(1), 1); geo.setAttribute('aHeat', h); this.heat = h.array as Float32Array;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage); this.mesh.frustumCulled = false; this.mesh.castShadow = cast; this.mesh.receiveShadow = true; this.mesh.count = 0;
    scene.add(this.mesh);
  }
  private px: THREE.InstancedMesh | null = null;
  /** Cast shadows from a simpler shape that shares these instances. */
  proxy(geo: THREE.BufferGeometry): this {
    const p = this.px = new THREE.InstancedMesh(geo, new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }), 1);
    p.instanceMatrix = this.mesh.instanceMatrix; p.count = 0; p.castShadow = true; p.frustumCulled = false; this.mesh.castShadow = false; this.mesh.parent!.add(p);
    // Drawn in the shadow pass only.
    p.onBeforeRender = () => { p.count = 0; }; p.onBeforeShadow = () => { p.count = this.n; }; return this;
  }
  begin(): void { this.n = 0; }
  /** Yaw-only placement with scale. */
  yaw(x: number, y: number, z: number, a: number, sx = 1, sy = sx, sz = sx): number {
    if (this.n >= this.cap) return -1;
    const o = this.n * 16, m = this.mat, c = Math.cos(a), s = Math.sin(a);
    m[o] = c * sx; m[o + 1] = 0; m[o + 2] = -s * sx; m[o + 3] = 0; m[o + 4] = 0; m[o + 5] = sy; m[o + 6] = 0; m[o + 7] = 0;
    m[o + 8] = s * sz; m[o + 9] = 0; m[o + 10] = c * sz; m[o + 11] = 0; m[o + 12] = x; m[o + 13] = y; m[o + 14] = z; m[o + 15] = 1;
    return this.n++;
  }
  /** Full basis: X, Y, Z axes (already scaled) and origin. */
  basis(xx: number, xy: number, xz: number, yx: number, yy: number, yz: number, zx: number, zy: number, zz: number, x: number, y: number, z: number): number {
    if (this.n >= this.cap) return -1;
    const o = this.n * 16, m = this.mat;
    m[o] = xx; m[o + 1] = xy; m[o + 2] = xz; m[o + 3] = 0; m[o + 4] = yx; m[o + 5] = yy; m[o + 6] = yz; m[o + 7] = 0;
    m[o + 8] = zx; m[o + 9] = zy; m[o + 10] = zz; m[o + 11] = 0; m[o + 12] = x; m[o + 13] = y; m[o + 14] = z; m[o + 15] = 1;
    return this.n++;
  }
  tint(i: number, r: number, g: number, b: number, heat = 1): void { if (i < 0) return; this.col[i * 3] = r; this.col[i * 3 + 1] = g; this.col[i * 3 + 2] = b; this.heat[i] = heat; }
  end(): void {
    this.mesh.count = this.n; this.mesh.visible = this.n > 0; if (this.px) { this.px.count = this.n; this.px.visible = this.n > 0; } if (!this.n) return;
    const a = this.mesh.instanceMatrix, c = this.mesh.instanceColor!, h = this.mesh.geometry.getAttribute('aHeat') as THREE.InstancedBufferAttribute;
    a.clearUpdateRanges(); a.addUpdateRange(0, this.n * 16); a.needsUpdate = true;
    c.clearUpdateRanges(); c.addUpdateRange(0, this.n * 3); c.needsUpdate = true;
    h.clearUpdateRanges(); h.addUpdateRange(0, this.n); h.needsUpdate = true;
  }
}

/** Tileable value-noise texture; four octave mixes in RGBA. */
export function noiseTexture(): THREE.DataTexture {
  const N = 256, d = new Uint8Array(N * N * 4), rnd = (x: number, y: number, s: number): number => { let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(s, 1274126177); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
  for (let c = 0; c < 4; c++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let v = 0, a = 0.5, f = c === 3 ? 32 : 4 << c, t = 0;
    for (let o = 0; o < 4 && f <= 128; o++) {
      const u = (x / N) * f, w = (y / N) * f, i = u | 0, j = w | 0, p = u - i, q = w - j, p2 = p * p * (3 - 2 * p), q2 = q * q * (3 - 2 * q), s = c * 9 + o;
      const i1 = (i + 1) % f, j1 = (j + 1) % f;
      v += a * ((rnd(i, j, s) * (1 - p2) + rnd(i1, j, s) * p2) * (1 - q2) + (rnd(i, j1, s) * (1 - p2) + rnd(i1, j1, s) * p2) * q2); t += a; a *= 0.55; f *= 2;
    }
    d[(y * N + x) * 4 + c] = Math.max(0, Math.min(255, ((v / t - 0.5) * 1.35 + 0.5) * 255));
  }
  const t = new THREE.DataTexture(d, N, N); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.needsUpdate = true;
  return t;
}
