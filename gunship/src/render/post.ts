import * as THREE from 'three';
import { type Quality, U } from './shared';

const VS = 'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}';
const REC = 'uniform sampler2D uDepth;uniform mat4 uInv;vec3 world(vec2 uv,float d){vec4 p=uInv*vec4(vec3(uv,d)*2.-1.,1.);return p.xyz/p.w;}float bay(vec2 f){ivec2 p=ivec2(f)&3;int q=((p.x^p.y)&1)*8+(p.y&1)*4+(((p.x^p.y)>>1)&1)*2+((p.y>>1)&1);return (float(q)+.5)/16.;}';
const pass = (fs: string, uniforms: Record<string, THREE.IUniform>): THREE.ShaderMaterial => new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: fs, uniforms, depthTest: false, depthWrite: false });

export interface Env { fog: THREE.Color; sunFog: THREE.Color; density: number; sun: THREE.Vector3; exposure: number; night: number }

/** HDR chain: scene, half-res volumetric fog, particles, bloom, grade. */
export class Post {
  private scene: THREE.WebGLRenderTarget; private hdr: THREE.WebGLRenderTarget; private fogRT: THREE.WebGLRenderTarget; private aoRT: THREE.WebGLRenderTarget; private mips: THREE.WebGLRenderTarget[] = [];
  private quad: THREE.Mesh; private qs = new THREE.Scene(); private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private mFog: THREE.ShaderMaterial; private mComp: THREE.ShaderMaterial; private mAo: THREE.ShaderMaterial; private mDown: THREE.ShaderMaterial; private mUp: THREE.ShaderMaterial; private mOut: THREE.ShaderMaterial;
  private inv = new THREE.Matrix4(); readonly res = new THREE.Vector2();
  constructor(private r: THREE.WebGLRenderer, private q: Quality, env: Env, private light: THREE.DirectionalLight) {
    const T = (o: THREE.RenderTargetOptions = {}): THREE.WebGLRenderTarget => new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: false, ...o });
    this.scene = T({ depthBuffer: true, samples: q.msaa }); this.scene.depthTexture = new THREE.DepthTexture(4, 4, THREE.UnsignedIntType); this.hdr = T(); this.fogRT = T(); this.aoRT = T({ type: THREE.UnsignedByteType });
    for (let i = 0; i < 5; i++) this.mips.push(T());
    const d = { value: this.scene.depthTexture }, inv = { value: this.inv }, eye = { value: new THREE.Vector3() }, E = { uFogC: { value: env.fog }, uSunF: { value: env.sunFog }, uDen: { value: env.density }, uSun: { value: env.sun } };
    this.mFog = pass(`${REC}
      uniform highp sampler2DShadow uShadow;uniform mat4 uSM;uniform vec3 uEye,uFogC,uSunF,uSun;uniform float uDen,uTime;uniform sampler2D uNoise;uniform vec4 uLp[2];uniform vec3 uLc[2];varying vec2 vUv;
      float dens(vec3 p){float n=texture2D(uNoise,p.xz*.0052+uTime*.0016).r+texture2D(uNoise,p.zx*.017-uTime*.003+p.y*.01).g*.5;return uDen*exp(-max(0.,p.y-7.)*.075)*max(0.,n*1.9-.75);}
      void main(){vec3 b=world(vUv,texture2D(uDepth,vUv).r),dr=b-uEye;float L=length(dr);dr/=L;
        float top=52.,t0=uEye.y>top&&dr.y<0.?(top-uEye.y)/dr.y:0.;float t1=min(L,1100.);
        if(t0>=t1){gl_FragColor=vec4(0.,0.,0.,1.);return;}
        float ds=(t1-t0)/float(N),j=bay(gl_FragCoord.xy);
        float mu=dot(dr,uSun),ph=.55+1.6*pow(max(0.,mu*.5+.5),5.);vec3 s=vec3(0.);float T=1.;
        for(int i=0;i<N;i++){vec3 p=uEye+dr*(t0+(float(i)+j)*ds);float k=dens(p)*ds;vec4 c=uSM*vec4(p,1.);c.xyz/=c.w;
          float sh=c.x>0.&&c.x<1.&&c.y>0.&&c.y<1.&&c.z<1.?texture(uShadow,vec3(c.xy,c.z-.0015)):1.;
          vec3 l=uFogC+uSunF*sh*ph;for(int q=0;q<2;q++){vec3 d=uLp[q].xyz-p;l+=uLc[q]*(.05/(25.+dot(d,d)));}
          float e=exp(-k);s+=T*l*(1.-e);T*=e;}
        gl_FragColor=vec4(s,T);}`, { uDepth: d, uInv: inv, uEye: eye, ...E, uShadow: { value: null }, uSM: { value: light.shadow.matrix }, uTime: U.uTime, uNoise: U.uNoise, uLp: { value: null }, uLc: { value: null } });
    this.mFog.defines = { N: Math.max(1, q.fogSteps) };
    this.mAo = pass(`${REC}uniform vec3 uEye;uniform vec2 uPx;varying vec2 vUv;
      void main(){vec3 p=world(vUv,texture2D(uDepth,vUv).r);vec3 n=normalize(cross(dFdx(p),dFdy(p)));if(dot(n,uEye-p)<0.)n=-n;float o=0.,j=bay(gl_FragCoord.xy)*6.28;
      float rad=clamp(1500./length(uEye-p),4.,26.);for(int i=0;i<10;i++){float a=j+float(i)*2.4,r=sqrt((float(i)+.5)/10.)*rad;vec2 u=vUv+vec2(cos(a),sin(a))*r*uPx;vec3 v=world(u,texture2D(uDepth,u).r)-p;float l=length(v);o+=max(0.,dot(v/l,n)-.18)*smoothstep(5.,.6,l);}
      gl_FragColor=vec4(vec3(1.-clamp(o*.24,0.,.75)),1.);}`, { uDepth: d, uInv: inv, uEye: eye, uPx: { value: new THREE.Vector2() } });
    this.mComp = pass(`${REC}uniform sampler2D uCol,uFog,uAo;uniform vec3 uEye,uFogC,uSunF;uniform float uDen,uThermal;uniform vec2 uPx;varying vec2 vUv;
      void main(){vec3 c=min(texture2D(uCol,vUv).rgb,vec3(40.));float d=texture2D(uDepth,vUv).r;
      #ifdef AO
      if(uThermal<.5){float a=0.;for(int i=0;i<4;i++)a+=texture2D(uAo,vUv+(vec2(float(i&1),float(i>>1))-.5)*uPx*4.).r;c*=a*.25;}
      #endif
      #ifdef VOL
      vec4 f=vec4(0.);for(int i=0;i<4;i++)f+=texture2D(uFog,vUv+(vec2(float(i&1),float(i>>1))-.5)*uPx*4.);f*=.25;
      #else
      vec3 p=world(vUv,d),r=p-uEye;float L=length(r),h=max(p.y-7.,0.),k=uDen*.55*min(L,1100.)*exp(-h*.075)*min(1.,18./max(1.,abs(uEye.y-p.y)));vec4 f;f.a=exp(-k);f.rgb=(uFogC+uSunF*.5)*(1.-f.a);
      #endif
      if(uThermal>.5){f.rgb*=0.;f.a=mix(1.,f.a,.12);}
      gl_FragColor=vec4(c*f.a+f.rgb,1.);}`, { uDepth: d, uInv: inv, uEye: eye, ...E, uCol: { value: this.scene.texture }, uFog: { value: this.fogRT.texture }, uAo: { value: this.aoRT.texture }, uThermal: U.uThermal, uPx: { value: new THREE.Vector2() } });
    this.mComp.defines = { ...(q.fogSteps ? { VOL: 1 } : {}), ...(q.ao ? { AO: 1 } : {}) };
    this.mDown = pass(`uniform sampler2D uT;uniform vec2 uPx;uniform float uTh;varying vec2 vUv;void main(){vec3 c=vec3(0.);for(int i=0;i<4;i++)c+=min(texture2D(uT,vUv+(vec2(float(i&1),float(i>>1))-.5)*uPx).rgb,vec3(24.));c*=.25;float l=max(c.r,max(c.g,c.b));if(uTh>0.)c=mix(c*.0,c,smoothstep(uTh,uTh*2.6,l));gl_FragColor=vec4(c,1.);}`, { uT: { value: null }, uPx: { value: new THREE.Vector2() }, uTh: { value: 0 } });
    this.mUp = pass('uniform sampler2D uT;uniform vec2 uPx;varying vec2 vUv;void main(){vec3 c=texture2D(uT,vUv).rgb*4.;for(int i=0;i<4;i++){float a=float(i)*1.5708;c+=texture2D(uT,vUv+vec2(cos(a),sin(a))*uPx*1.4).rgb*2.;}gl_FragColor=vec4(c/12.*.82,1.);}', { uT: { value: null }, uPx: { value: new THREE.Vector2() } });
    this.mUp.blending = THREE.CustomBlending; this.mUp.blendSrc = this.mUp.blendDst = THREE.OneFactor; this.mUp.transparent = true;
    this.mOut = pass(`uniform sampler2D uCol,uBloom;uniform float uMode,uTime,uExp,uBl,uTilt,uNight,uAsp,uHurt;uniform vec2 uPx;varying vec2 vUv;
      float h(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233))+uTime*7.13)*43758.5453);}
      vec3 aces(vec3 x){return clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),0.,1.);}
      void main(){vec2 uv=vUv,q=vUv-.5;float gr=h(floor(gl_FragCoord.xy/1.5))-.5;
      vec3 c=texture2D(uCol,uv).rgb;
      if(uTilt>0.){float k=smoothstep(.2,.52,abs(q.y+.02))*uTilt;if(k>.01){vec3 b=c;for(int i=0;i<8;i++){float a=float(i)*.785;b+=texture2D(uCol,uv+vec2(cos(a),sin(a))*uPx*(1.6+float(i&1)*2.2)*k).rgb;}c=mix(c,b/9.,min(1.,k*1.6));}}
      vec3 bl=texture2D(uBloom,uv).rgb*uBl;float vig=1.-dot(q*vec2(uAsp>1.?1.:.8,1.),q)*1.05;
      if(uMode>1.5){
        float v=c.r+bl.r*.22;for(int i=0;i<4;i++){float a=float(i)*1.5708;v+=(c.r-texture2D(uCol,uv+vec2(cos(a),sin(a))*uPx).r)*.16;}
        v=clamp((v-.05)*1.18,0.,1.);v=pow(v,.88);if(uMode>2.5)v=1.-v*.93;
        v=v*(.95+.05*sin(gl_FragCoord.y*2.1))+gr*.075;v*=mix(1.,vig,.75);
        gl_FragColor=vec4(vec3(v)*vec3(.97,1.,.98),1.);return;}
      c=c*uExp+bl;
      if(uMode>.5){float l=dot(c,vec3(.45,.45,.2))*(uNight>.5?9.:1.5);l=l/(l+.55);l+=gr*.16;l*=smoothstep(.62,.3,length(q*vec2(1.,1.)))*.55+.45;gl_FragColor=vec4(pow(clamp(vec3(.16,1.,.36)*l*1.05+l*l*.25,0.,1.),vec3(.8)),1.);return;}
      c=aces(c*.82);c=pow(c,vec3(.4545));
      float l=dot(c,vec3(.3,.59,.11));c=mix(vec3(l),c,.7);
      c=mix(c*vec3(.93,1.,1.06),c*vec3(1.03,1.,.95),smoothstep(.15,.75,l));c=mix(c,c*c*(3.-2.*c),.42);
      c*=mix(1.,vig,.85);c+=gr*.05*(1.-l*.6);c=mix(c,c*vec3(1.2,.55,.5),uHurt*smoothstep(.2,.7,length(q)));
      gl_FragColor=vec4(clamp(c,0.,1.),1.);}`, { uCol: { value: this.hdr.texture }, uBloom: { value: this.mips[0]!.texture }, uMode: { value: 0 }, uTime: U.uTime, uExp: { value: env.exposure }, uBl: { value: q.bloom ? 0.32 : 0 }, uTilt: { value: 0 }, uNight: { value: env.night }, uAsp: { value: 1 }, uHurt: { value: 0 }, uPx: { value: new THREE.Vector2() } });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mOut); this.quad.frustumCulled = false; this.qs.add(this.quad);
  }
  size(w: number, h: number): void {
    this.res.set(w, h); this.scene.setSize(w, h); this.hdr.setSize(w, h); const a = w >> 1 || 1, b = h >> 1 || 1; this.fogRT.setSize(a, b); this.aoRT.setSize(a, b);
    this.mips.forEach((m, i) => m.setSize(Math.max(1, w >> (i + 1)), Math.max(1, h >> (i + 1)))); (this.mOut.uniforms.uPx!.value as THREE.Vector2).set(1 / w, 1 / h); (this.mComp.uniforms.uPx!.value as THREE.Vector2).set(1 / w, 1 / h); (this.mAo.uniforms.uPx!.value as THREE.Vector2).set(1 / w, 1 / h); this.mOut.uniforms.uAsp!.value = w / h;
  }
  private draw(m: THREE.ShaderMaterial, to: THREE.WebGLRenderTarget | null): void { this.quad.material = m; this.r.setRenderTarget(to); this.r.render(this.qs, this.cam); }
  render(world: THREE.Scene, cam: THREE.PerspectiveCamera, fx: { scene: THREE.Scene; mat: THREE.ShaderMaterial }, mode: number, tilt: number, hurt: number): void {
    const r = this.r; r.setRenderTarget(this.scene); r.clear(); r.render(world, cam);
    this.inv.copy(cam.projectionMatrix).invert().premultiply(cam.matrixWorld); (this.mFog.uniforms.uEye!.value as THREE.Vector3).copy(cam.position);
    const sm = this.light.shadow.map;
    if (this.q.fogSteps && mode < 1.5 && sm) { this.mFog.uniforms.uShadow!.value = sm.depthTexture; this.mFog.uniforms.uLp!.value = fx.mat.uniforms.uLp!.value; this.mFog.uniforms.uLc!.value = fx.mat.uniforms.uLc!.value; this.draw(this.mFog, this.fogRT); }
    if (this.q.ao && mode < 1.5) this.draw(this.mAo, this.aoRT);
    this.draw(this.mComp, this.hdr);
    fx.mat.uniforms.uDepth!.value = this.scene.depthTexture; (fx.mat.uniforms.uRes!.value as THREE.Vector2).copy(this.res); (fx.mat.uniforms.uNF!.value as THREE.Vector2).set(cam.near, cam.far);
    r.setRenderTarget(this.hdr); r.render(fx.scene, cam);
    if (this.q.bloom) {
      let s: THREE.WebGLRenderTarget = this.hdr;
      this.mips.forEach((m, i) => { this.mDown.uniforms.uT!.value = s.texture; (this.mDown.uniforms.uPx!.value as THREE.Vector2).set(1 / s.width, 1 / s.height); this.mDown.uniforms.uTh!.value = i ? 0 : 0.95; this.draw(this.mDown, m); s = m; });
      for (let i = this.mips.length - 1; i > 0; i--) { const a = this.mips[i]!; this.mUp.uniforms.uT!.value = a.texture; (this.mUp.uniforms.uPx!.value as THREE.Vector2).set(1 / a.width, 1 / a.height); this.draw(this.mUp, this.mips[i - 1]!); }
    }
    const u = this.mOut.uniforms; u.uMode!.value = mode; u.uTilt!.value = tilt; u.uHurt!.value = hurt; this.draw(this.mOut, null);
  }
  dispose(): void { for (const t of [this.scene, this.hdr, this.fogRT, this.aoRT, ...this.mips]) t.dispose(); }
}
