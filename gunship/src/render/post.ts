import * as THREE from 'three';
import { type Atmos, type Look, SKY } from './atmos';
import { AU, CLOUD, type Quality, U } from './shared';

const VS = 'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}';
const REC = 'uniform sampler2D uDepth;uniform mat4 uInv;vec3 world(vec2 uv,float d){vec4 p=uInv*vec4(vec3(uv,d)*2.-1.,1.);return p.xyz/p.w;}float bay(vec2 f){ivec2 p=ivec2(f)&3;int q=((p.x^p.y)&1)*8+(p.y&1)*4+(((p.x^p.y)>>1)&1)*2+((p.y>>1)&1);return (float(q)+.5)/16.;}';
const pass = (fs: string, uniforms: Record<string, THREE.IUniform>): THREE.ShaderMaterial => new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: fs, uniforms, depthTest: false, depthWrite: false });

/** HDR chain: scene, half-res volumetric fog, particles, bloom, grade. */
export class Post {
  private scene: THREE.WebGLRenderTarget; private hdr: THREE.WebGLRenderTarget; private fogRT: THREE.WebGLRenderTarget; private aoRT: THREE.WebGLRenderTarget; private mips: THREE.WebGLRenderTarget[] = [];
  private quad: THREE.Mesh; private qs = new THREE.Scene(); private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private mFog: THREE.ShaderMaterial; private mComp: THREE.ShaderMaterial; private mAo: THREE.ShaderMaterial; private mDown: THREE.ShaderMaterial; private mUp: THREE.ShaderMaterial; private mOut: THREE.ShaderMaterial; private mLum: THREE.ShaderMaterial; private lum: THREE.WebGLRenderTarget[] = []; private fresh = true;
  private inv = new THREE.Matrix4(); readonly res = new THREE.Vector2();
  constructor(private r: THREE.WebGLRenderer, private q: Quality, private light: THREE.DirectionalLight) {
    const T = (o: THREE.RenderTargetOptions = {}): THREE.WebGLRenderTarget => new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: false, ...o });
    this.scene = T({ depthBuffer: true, samples: q.msaa }); this.scene.depthTexture = new THREE.DepthTexture(4, 4, THREE.UnsignedIntType); this.hdr = T(); this.fogRT = T(); this.aoRT = T({ type: THREE.UnsignedByteType });
    for (let i = 0; i < q.mips; i++) this.mips.push(T());
    for (let i = 0; i < 2; i++) { const l = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }); this.lum.push(l); }
    const d = { value: this.scene.depthTexture }, inv = { value: this.inv }, eye = { value: new THREE.Vector3() };
    this.mFog = pass(`${REC}
      uniform highp sampler2DShadow uShadow;uniform mat4 uSM;uniform vec3 uEye,uFogC,uSunF;uniform vec4 uFog;uniform float uTime;uniform sampler2D uNoise,uSmoke;uniform vec4 uLp[4];uniform vec3 uLc[4];varying vec2 vUv;${CLOUD}
      void main(){vec3 b=world(vUv,texture2D(uDepth,vUv).r),dr=b-uEye;float L=length(dr);dr/=L;
        float top=7.+max(45.,3.6/uFog.y),t0=0.,t1=min(L,1100.);
        if(uEye.y>top)t0=dr.y<0.?(top-uEye.y)/dr.y:1e6;else if(dr.y>0.)t1=min(t1,(top-uEye.y)/dr.y);
        if(t0>=t1){gl_FragColor=vec4(0.,0.,0.,1.);return;}
        float ds=(t1-t0)/float(N),j=bay(gl_FragCoord.xy);
        float mu=dot(dr,uSunD),ph=.55+1.6*pow(max(0.,mu*.5+.5),5.);vec3 s=vec3(0.);float T=1.;
        for(int i=0;i<N;i++){vec3 p=uEye+dr*(t0+(float(i)+j)*ds);vec2 w=p.xz-uCl.xy;
          float n=textureLod(uNoise,w*.0052,0.).r+textureLod(uNoise,w.yx*.017+p.y*.01-uTime*.002,0.).g*.5,h=exp(-max(0.,p.y-7.)*uFog.y);
          float f=(uFog.x*mix(.75,max(0.,n*1.9-.75),uFog.z)+uFog.w*(.35+n*.9)*exp(-max(0.,p.y-7.)*.028))*h;
          vec2 su=p.xz/512.;float sm=su.x>0.&&su.x<1.&&su.y>0.&&su.y<1.?textureLod(uSmoke,su+(n-.75)*.02,0.).r*exp(-max(0.,p.y-10.)*.05)*(.03+.05*n):0.;
          float k=(f+sm)*ds;if(k<1e-5)continue;vec4 c=uSM*vec4(p,1.);c.xyz/=c.w;
          float sh=c.x>0.&&c.x<1.&&c.y>0.&&c.y<1.&&c.z<1.?texture(uShadow,vec3(c.xy,c.z-.0015)):1.;
          if(uCl.w>.01){vec2 q=cloudP(p);float m=textureLod(uNoise,q*.0009,0.).r*.6+textureLod(uNoise,q*.0031+.37,0.).g*.4;sh*=1.-uCl.w*smoothstep(.72-uCl.z*.55,.9-uCl.z*.5,m);}
          vec3 l=uFogC+uSunF*sh*ph;for(int q=0;q<LN;q++){vec3 d=uLp[q].xyz-p;l+=uLc[q]*(.05/(25.+dot(d,d)));}
          float e=exp(-k);s+=T*l*(1.-e)*mix(1.,.8,sm/(f+sm+1e-5));T*=e;}
        gl_FragColor=vec4(s,T);}`, { ...AU, uDepth: d, uInv: inv, uEye: eye, uShadow: { value: null }, uSM: { value: light.shadow.matrix }, uTime: U.uTime, uNoise: U.uNoise });
    this.mFog.defines = { N: q.fogSteps, LN: q.fogSteps > 8 ? 4 : 2 };
    this.mAo = pass(`${REC}uniform vec3 uEye;uniform vec2 uPx;varying vec2 vUv;
      void main(){vec3 p=world(vUv,texture2D(uDepth,vUv).r);vec3 n=normalize(cross(dFdx(p),dFdy(p)));if(dot(n,uEye-p)<0.)n=-n;float o=0.,j=bay(gl_FragCoord.xy)*6.28;
      float rad=clamp(1500./length(uEye-p),4.,26.);for(int i=0;i<10;i++){float a=j+float(i)*2.4,r=sqrt((float(i)+.5)/10.)*rad;vec2 u=vUv+vec2(cos(a),sin(a))*r*uPx;vec3 v=world(u,texture2D(uDepth,u).r)-p;float l=length(v);o+=max(0.,dot(v/l,n)-.18)*smoothstep(5.,.6,l);}
      gl_FragColor=vec4(vec3(1.-clamp(o*.24,0.,.75)),1.);}`, { uDepth: d, uInv: inv, uEye: eye, uPx: { value: new THREE.Vector2() } });
    this.mComp = pass(`${REC}uniform sampler2D uCol,uFogT,uAo,uNoise;uniform vec3 uEye;uniform float uThermal;uniform vec2 uPx,uFp;varying vec2 vUv;${CLOUD}${SKY}
      void main(){vec4 src=min(texture2D(uCol,vUv),vec4(40.));vec3 c=src.rgb;float d=texture2D(uDepth,vUv).r;
      if(uThermal>.5){gl_FragColor=vec4(d>.99999?vec3(.02):c,1.);return;}
      #ifdef AO
      {float a=0.;for(int i=0;i<4;i++)a+=texture2D(uAo,vUv+(vec2(float(i&1),float(i>>1))-.5)*uPx*4.).r;c*=a*.25;}
      #endif
      vec3 p=world(vUv,d),dr=normalize(p-uEye);if(d>.99999)c=sky(dr);else if(p.y<-17.){float L=length(p-uEye),k=smoothstep(260.,1300.,L)*pow(1.-abs(dr.y),5.);if(k>.002)c=mix(c,scat(normalize(vec3(dr.x,.02,dr.z))),k);}
      vec4 f=vec4(0.);float w=0.,z=1./(1.0004-d);for(int i=0;i<4;i++){vec2 u=vUv+(vec2(float(i&1),float(i>>1))-.5)*uFp;float k=1./(.04+abs(1./(1.0004-texture2D(uDepth,u).r)/z-1.));f+=texture2D(uFogT,u)*k;w+=k;}f/=w;
      gl_FragColor=vec4(c*f.a+f.rgb,mix(1.,src.a,f.a));}`, { ...AU, uDepth: d, uInv: inv, uEye: eye, uNoise: U.uNoise, uCol: { value: this.scene.texture }, uFogT: { value: this.fogRT.texture }, uAo: { value: this.aoRT.texture }, uThermal: U.uThermal, uPx: { value: new THREE.Vector2() }, uFp: { value: new THREE.Vector2() } });
    this.mComp.defines = q.ao ? { AO: 1 } : {};
    // One pixel that follows scene brightness; kept on the GPU so nothing waits for it.
    this.mLum = pass('uniform sampler2D uT,uP;uniform float uA;void main(){float s=0.,w=0.;for(int i=0;i<8;i++)for(int j=0;j<8;j++){vec2 u=(vec2(float(i),float(j))+.5)/8.;vec3 c=min(textureLod(uT,u,0.).rgb,vec3(8.));float k=1.2-length(u-.5);s+=log(.003+dot(c,vec3(.3,.59,.11)))*k;w+=k;}gl_FragColor=vec4(mix(texture2D(uP,vec2(.5)).r,exp(s/w),uA));}', { uT: { value: this.hdr.texture }, uP: { value: null }, uA: { value: 1 } });
    this.mDown = pass(`uniform sampler2D uT;uniform vec2 uPx;uniform float uTh;varying vec2 vUv;void main(){vec3 c=vec3(0.);for(int i=0;i<4;i++)c+=min(texture2D(uT,vUv+(vec2(float(i&1),float(i>>1))-.5)*uPx).rgb,vec3(24.));c*=.25;float l=max(c.r,max(c.g,c.b));if(uTh>0.)c=mix(c*.0,c,smoothstep(uTh,uTh*2.6,l));gl_FragColor=vec4(c,1.);}`, { uT: { value: null }, uPx: { value: new THREE.Vector2() }, uTh: { value: 0 } });
    this.mUp = pass('uniform sampler2D uT;uniform vec2 uPx;varying vec2 vUv;void main(){vec3 c=texture2D(uT,vUv).rgb*4.;for(int i=0;i<4;i++){float a=float(i)*1.5708;c+=texture2D(uT,vUv+vec2(cos(a),sin(a))*uPx*1.4).rgb*2.;}gl_FragColor=vec4(c/12.*.82,1.);}', { uT: { value: null }, uPx: { value: new THREE.Vector2() } });
    this.mUp.blending = THREE.CustomBlending; this.mUp.blendSrc = this.mUp.blendDst = THREE.OneFactor; this.mUp.transparent = true;
    this.mOut = pass(`uniform sampler2D uCol,uBloom,uLum;uniform float uMode,uTime,uExp,uBl,uTilt,uNight,uAsp,uHurt,uAdapt,uTc,uNv;uniform vec4 uGr,uWx;uniform vec2 uPx,uFilm;varying vec2 vUv;
      float h(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233))+uTime*7.13)*43758.5453);}
      vec3 aces(vec3 x){return clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),0.,1.);}
      void main(){vec2 uv=vUv,q=vUv-.5,gp=floor(gl_FragCoord.xy/1.5);float gr=(h(gp)+h(gp+17.3)-1.)*uFilm.x;
      vec4 src=texture2D(uCol,uv);vec3 c=src.rgb;
      if(uTilt>0.){float k=smoothstep(.2,.52,abs(q.y+.02))*uTilt;if(k>.01){vec3 b=c;for(int i=0;i<8;i++){float a=float(i)*.785;b+=texture2D(uCol,uv+vec2(cos(a),sin(a))*uPx*(1.6+float(i&1)*2.2)*k).rgb;}c=mix(c,b/9.,min(1.,k*1.6));}}
      vec3 bl=texture2D(uBloom,uv).rgb*uBl;float vig=1.-dot(q*vec2(uAsp>1.?1.:.8,1.),q)*1.05;
      if(uMode>1.5&&uMode<3.5){
        float v=c.r+bl.r*.22,hal=0.;for(int i=0;i<4;i++){float a=float(i)*1.5708;vec2 o=vec2(cos(a),sin(a))*uPx;v+=(c.r-texture2D(uCol,uv+o).r)*.17;hal+=texture2D(uCol,uv+o*5.).r;}
        v-=smoothstep(.55,1.,hal*.25)*(1.-smoothstep(.4,.7,c.r))*.1;
        v=(v-.05)*1.18;v=(v-.34)*uTc*(1.-uWx.y*.3)+.34;v=clamp(v,0.,1.);v=pow(v,.88);if(uMode>2.5)v=1.-v*.93;
        v=v*(.95+.05*sin(gl_FragCoord.y*2.1))+gr*.075+(h(vec2(floor(gl_FragCoord.y/2.),3.))-.5)*.014;v*=mix(1.,vig,.75);
        gl_FragColor=vec4(vec3(v)*vec3(.97,1.,.98),1.);return;}
      float key=mix(.15,.09,uNight),ad=pow(clamp(key/max(.0005,texture2D(uLum,vec2(.5)).r*uExp),.35,2.6),uAdapt),ex=uExp*ad;
      if(uMode>.5){vec3 e=c*uExp+bl*2.2;float l=dot(e,vec3(.45,.45,.2))*(uNight>.5?4.2:1.5)*uNv;l=l/(l+.55);
        float sc=step(.9965,h(floor(gl_FragCoord.xy/2.)+.7))*(1.-l);l+=gr*.085+sc*.12;float tube=smoothstep(.62,.3,length(q))*.55+.45;
        if(uMode>3.5){float ht=0.;for(int i=0;i<4;i++){float a=float(i)*1.5708;ht+=1.-texture2D(uCol,uv+vec2(cos(a),sin(a))*uPx*1.5).a;}float h0=1.-src.a,hot=max(smoothstep(.62,1.05,h0),smoothstep(1.2,4.,c.r)),ed=clamp(abs(ht-h0*4.)*.6,0.,1.)*smoothstep(.5,.8,max(h0,ht*.25));
          vec3 g=vec3(.66,.86,1.)*l*l*1.15+vec3(.1,.13,.16)*l;g=mix(g,vec3(1.,.42+.4*hot,.1)*(.35+.75*hot),clamp(hot*.8+ed*.6,0.,1.));gl_FragColor=vec4(pow(clamp(g*tube,0.,1.),vec3(.8)),1.);return;}
        l*=tube;gl_FragColor=vec4(pow(clamp(vec3(.16,1.,.36)*l*1.05+l*l*.25,0.,1.),vec3(.8)),1.);return;}
      c=c*ex+bl*ad;c=aces(c*.82);c=pow(c,vec3(.4545));
      float l=dot(c,vec3(.3,.59,.11));c=mix(vec3(l),c,uGr.x);
      c=mix(c*vec3(.93,1.,1.06),c*vec3(1.03,1.,.95),smoothstep(.15,.75,l));c*=vec3(1.+uGr.z*.14,1.,1.-uGr.z*.16);c=clamp(c,0.,1.);c=mix(c,c*c*(3.-2.*c),uGr.y);
      c*=mix(1.,vig,uFilm.y);c+=gr*.036*(.35+l*1.6)*(1.-l*.7);c=mix(c,c*vec3(1.2,.55,.5),uHurt*smoothstep(.2,.7,length(q)));
      gl_FragColor=vec4(clamp(c,0.,1.),1.);}`, { uCol: { value: this.hdr.texture }, uBloom: { value: this.mips[0]!.texture }, uLum: { value: null }, uMode: { value: 0 }, uTime: U.uTime, uWx: AU.uWx, uExp: { value: 1 }, uAdapt: { value: 0 }, uTc: { value: 1 }, uNv: { value: 1 }, uGr: { value: new THREE.Vector4() }, uFilm: { value: new THREE.Vector2() }, uBl: { value: 0.32 }, uTilt: { value: 0 }, uNight: { value: 0 }, uAsp: { value: 1 }, uHurt: { value: 0 }, uPx: { value: new THREE.Vector2() } });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mOut); this.quad.frustumCulled = false; this.qs.add(this.quad);
  }
  size(w: number, h: number): void {
    this.res.set(w, h); this.scene.setSize(w, h); this.hdr.setSize(w, h); const a = w >> 1 || 1, b = h >> 1 || 1; const fd = this.q.fogDiv; this.fogRT.setSize(Math.ceil(w / fd), Math.ceil(h / fd)); (this.mComp.uniforms.uFp!.value as THREE.Vector2).set((fd * 2) / w, (fd * 2) / h); this.aoRT.setSize(a, b);
    const k = this.q.mips < 5 ? 2 : 1; this.mips.forEach((m, i) => m.setSize(Math.max(1, w >> (i + k)), Math.max(1, h >> (i + k)))); (this.mOut.uniforms.uPx!.value as THREE.Vector2).set(1 / w, 1 / h); (this.mComp.uniforms.uPx!.value as THREE.Vector2).set(1 / w, 1 / h); (this.mAo.uniforms.uPx!.value as THREE.Vector2).set(1 / w, 1 / h); this.mOut.uniforms.uAsp!.value = w / h;
  }
  private draw(m: THREE.ShaderMaterial, to: THREE.WebGLRenderTarget | null): void { this.quad.material = m; this.r.setRenderTarget(to); this.r.render(this.qs, this.cam); }
  render(world: THREE.Scene, cam: THREE.PerspectiveCamera, fx: { scene: THREE.Scene; mat: THREE.ShaderMaterial }, a: Atmos, look: Look, mode: number, tilt: number, hurt: number, dt: number): void {
    const heat = mode === 2 || mode === 3;
    const r = this.r; r.setRenderTarget(this.scene); r.clear(); r.render(world, cam);
    this.inv.copy(cam.projectionMatrix).invert().premultiply(cam.matrixWorld); (this.mFog.uniforms.uEye!.value as THREE.Vector3).copy(cam.position);
    const sm = this.light.shadow.map;
    if (!heat && sm) { this.mFog.uniforms.uShadow!.value = sm.depthTexture; this.draw(this.mFog, this.fogRT); }
    if (this.q.ao && !heat) this.draw(this.mAo, this.aoRT);
    this.draw(this.mComp, this.hdr);
    fx.mat.uniforms.uDepth!.value = this.scene.depthTexture; (fx.mat.uniforms.uRes!.value as THREE.Vector2).copy(this.res); (fx.mat.uniforms.uNF!.value as THREE.Vector2).set(cam.near, cam.far);
    r.setRenderTarget(this.hdr); r.render(fx.scene, cam);
    if (!heat) { this.lum.reverse(); this.mLum.uniforms.uP!.value = this.lum[1]!.texture; this.mLum.uniforms.uA!.value = this.fresh ? 1 : 1 - Math.exp(-dt * 1.6); this.draw(this.mLum, this.lum[0]!); this.fresh = false; }
    {
      let s: THREE.WebGLRenderTarget = this.hdr;
      this.mips.forEach((m, i) => { this.mDown.uniforms.uT!.value = s.texture; (this.mDown.uniforms.uPx!.value as THREE.Vector2).set(1 / s.width, 1 / s.height); this.mDown.uniforms.uTh!.value = i ? 0 : 0.95; this.draw(this.mDown, m); s = m; });
      for (let i = this.mips.length - 1; i > 0; i--) { const a = this.mips[i]!; this.mUp.uniforms.uT!.value = a.texture; (this.mUp.uniforms.uPx!.value as THREE.Vector2).set(1 / a.width, 1 / a.height); this.draw(this.mUp, this.mips[i - 1]!); }
    }
    const u = this.mOut.uniforms; u.uLum!.value = this.lum[0]!.texture; u.uExp!.value = look.exposure; u.uNight!.value = look.night; u.uAdapt!.value = a.adapt; u.uBl!.value = 0.32 * a.bloom; u.uTc!.value = a.thermal; u.uNv!.value = a.night; (u.uGr!.value as THREE.Vector4).set(a.saturation, a.contrast, a.warmth, 0); (u.uFilm!.value as THREE.Vector2).set(a.grain, a.vignette);
    u.uMode!.value = mode; u.uTilt!.value = tilt; u.uHurt!.value = hurt; this.draw(this.mOut, null);
  }
  dispose(): void { for (const t of [this.scene, this.hdr, this.fogRT, this.aoRT, ...this.mips, ...this.lum]) t.dispose(); for (const m of [this.mFog, this.mComp, this.mAo, this.mDown, this.mUp, this.mOut, this.mLum]) m.dispose(); }
}
