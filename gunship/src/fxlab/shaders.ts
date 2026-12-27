/** Shared GLSL: domain mapping, solids, blackbody. The domain is a cube of side L standing on y = 0. */
export const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler3D; precision highp sampler2D;
uniform sampler3D V,D,P,R,S,G,C,Q,NO; uniform float N,H,L,dt,tm; uniform int Z,nBox; uniform vec4 box[4]; uniform vec3 half_[4]; uniform vec3 sun;

#define NX(p) textureLod(NO,p,0.)
vec3 W(vec3 u){return vec3((u.x-.5)*L,u.y*L,(u.z-.5)*L);} vec3 U(vec3 w){return vec3(w.x/L+.5,w.y/L,w.z/L+.5);}
bool solid(vec3 w){for(int i=0;i<nBox;i++){vec3 d=abs(w-box[i].xyz)-half_[i];if(max(d.x,max(d.y,d.z))<0.)return true;}return false;}
float hit(vec3 o,vec3 d,out vec3 n){float b=1e9;n=vec3(0,1,0);vec3 iv=1./(d+vec3(1e-6));for(int i=0;i<nBox;i++){vec3 q=(box[i].xyz-o)*iv,k=abs(iv)*half_[i],a=q-k,c=q+k;float t=max(a.x,max(a.y,a.z)),f=min(c.x,min(c.y,c.z));if(t<f&&t>.001&&t<b){b=t;n=-sign(d)*step(a.yzx,a)*step(a.zxy,a);}}return b;}
bool blocked(vec3 o,vec3 d,float m){vec3 n;return hit(o,d,n)<m;}
// Planck radiance at three wavelengths, scaled so 2400 K red is one.
vec3 bb(float T){float K=600.+1800.*clamp(T,0.,1.7);return vec3(1.,1.68,4.6)*exp(-vec3(22135.,26160.,31973.)/K)*10150.;}
// Limit brightness without shifting hue.
vec3 cap(vec3 e,float m){return e*(m/(m+max(e.r,max(e.g,e.b))));}
`;
/** Four slices per draw; the body defines vec4 F(ivec3). */
const grid = (b: string): string => HEAD + b + `
layout(location=0) out vec4 o0;layout(location=1) out vec4 o1;layout(location=2) out vec4 o2;layout(location=3) out vec4 o3;
void main(){ivec2 c=ivec2(gl_FragCoord.xy);o0=F(ivec3(c,Z));o1=F(ivec3(c,Z+1));o2=F(ivec3(c,Z+2));o3=F(ivec3(c,Z+3));}`;
const EM = `uniform int nE;uniform vec4 eA[32],eB[32],eC[32];uniform float eD[32];
float nz(vec3 p){return NX(p).g;}
float wt(int i,vec3 w){vec3 d=w-eA[i].xyz;float r=eA[i].w;if(dot(d,d)>r*r*3.2)return 0.;return 1.-smoothstep(.45,1.15,length(d)/r+(nz(w/r*.21+eA[i].xyz*.13+tm*.3)-.5)*1.3);}`;
const BACK = `vec3 back(vec3 x){vec3 v=texture(V,x).xyz;return x-texture(V,x-v*dt*.5/L).xyz*dt/L;}`;

export const GRID: Record<string, string> = {
  curl: grid(`vec3 v(ivec3 c){return texelFetch(V,clamp(c,ivec3(0),ivec3(int(N)-1)),0).xyz;}
vec4 F(ivec3 c){vec3 a=v(c+ivec3(1,0,0))-v(c-ivec3(1,0,0)),b=v(c+ivec3(0,1,0))-v(c-ivec3(0,1,0)),e=v(c+ivec3(0,0,1))-v(c-ivec3(0,0,1));vec3 w=vec3(b.z-e.y,e.x-a.z,a.y-b.x)*.5*N/L;return vec4(w,length(w));}`),
  vel: grid(EM + BACK + `uniform float buoy,weight,turb,swirl,drag;uniform vec2 wind;
float m(ivec3 c){return texelFetch(C,clamp(c,ivec3(0),ivec3(int(N)-1)),0).a;}
vec4 F(ivec3 c){vec3 x=(vec3(c)+.5)/N,w=W(x);if(solid(w))return vec4(0);
 vec3 v=texture(V,back(x)).xyz;vec4 d=texelFetch(D,c,0);float a=clamp(d.r+d.a+d.g,0.,1.);
 v.y+=dt*(buoy*min(d.g,1.6)-weight*(d.r*.5+d.a));
 vec4 k=texelFetch(C,c,0);vec3 g=vec3(m(c+ivec3(1,0,0))-m(c-ivec3(1,0,0)),m(c+ivec3(0,1,0))-m(c-ivec3(0,1,0)),m(c+ivec3(0,0,1))-m(c-ivec3(0,0,1)));
 v+=clamp(dt*swirl*cross(g/(length(g)+1e-3),k.xyz)*L/N*6.,-2.,2.);
 vec3 q=x*3.1+vec3(0,-tm*.12,0);v+=dt*turb*a*(1.+length(v)*.45)*((NX(q).gba+.5*NX(q*2.7).bag)-.75)*4.;
 v.xz+=(wind*smoothstep(0.,.25,x.y)*1.4-v.xz)*min(1.,dt*.35);v*=exp(-dt*drag*(.3+a*.7));
 for(int i=0;i<nE;i++){float f=wt(i,w);if(f>0.){vec3 r=normalize(w-eA[i].xyz+vec3(1e-4)),z=NX(w/eA[i].w*.33+eA[i].yzx).gba-.5;r+=z*2.6;float j=.35+1.3*nz(r*.37+eA[i].xyz);v=mix(v,eB[i].xyz+r*eB[i].w*j,f*min(1.,dt*45.));}}
 if(c.y==0)v.y=max(v.y,0.);return vec4(clamp(v,-160.,160.),0);}`),
  adv: grid(BACK + `vec4 F(ivec3 c){return texture(D,back((vec3(c)+.5)/N));}`),
  // MacCormack correction, clamped to the source cell, then combustion and sources.
  dens: grid(EM + BACK + `uniform float cool,burn,soot,fade;
vec4 F(ivec3 c){vec3 x=(vec3(c)+.5)/N,w=W(x);if(solid(w))return vec4(0);
 vec3 b=back(x);vec4 h=texelFetch(Q,c,0),r=h+.5*(texelFetch(D,c,0)-texture(Q,2.*x-b));
 ivec3 s=ivec3(floor(b*N-.5));vec4 lo=vec4(1e9),hi=vec4(-1e9);for(int i=0;i<8;i++){vec4 q=texelFetch(D,clamp(s+ivec3(i&1,(i>>1)&1,i>>2),ivec3(0),ivec3(int(N)-1)),0);lo=min(lo,q);hi=max(hi,q);}
 vec4 d=max(clamp(r,lo,hi),0.);
 for(int i=0;i<nE;i++){float f=wt(i,w);if(f>0.)d+=f*dt*vec4(eC[i].xyz,eD[i]);}
 d=min(d,vec4(7.,2.2,5.,7.));
 float k=d.g>.12?min(d.b,burn*dt*(.35+d.b)):0.;d.b-=k;d.g+=k*1.15;d.r+=k*soot;
 d.g=max(0.,d.g-dt*cool*(.32*d.g+.55*d.g*d.g*d.g*d.g+.03));d.ra*=exp(-dt*fade);d.b*=exp(-dt*.4);
 vec3 e=min(x,1.-x);float q=smoothstep(0.,.05,min(e.x,e.z))*smoothstep(0.,.05,1.-x.y);return d*mix(1.,q,.35);}`),
  // Offset back to where the smoke came from, so fine detail travels with it.
  rest: grid(BACK + `vec4 F(ivec3 c){vec3 x=(vec3(c)+.5)/N,b=back(x);return vec4((texture(R,b).xyz+b-x)*exp(-dt*.7),0);}`),
  div: grid(`uniform float burn,expand;vec3 v(ivec3 c){return texelFetch(V,clamp(c,ivec3(0),ivec3(int(N)-1)),0).xyz;}
vec4 F(ivec3 c){float d=v(c+ivec3(1,0,0)).x-v(c-ivec3(1,0,0)).x+v(c+ivec3(0,1,0)).y-(c.y==0?-v(c).y:v(c-ivec3(0,1,0)).y)+v(c+ivec3(0,0,1)).z-v(c-ivec3(0,0,1)).z;
 vec4 q=texelFetch(D,c,0);float k=q.g>.12?min(q.b,1.)*burn:0.;return vec4(d*.5*N/L-min(k*expand*.35,40.),0,0,0);}`),
  jac: grid(`float p(ivec3 c,float s){if(c.y<0)return s;if(any(lessThan(c,ivec3(0)))||any(greaterThanEqual(c,ivec3(int(N)))))return 0.;return nBox>0&&solid(W((vec3(c)+.5)/N))?s:texelFetch(P,c,0).r;}
vec4 F(ivec3 c){float s=texelFetch(P,c,0).r,h=L/N;return vec4((p(c+ivec3(1,0,0),s)+p(c-ivec3(1,0,0),s)+p(c+ivec3(0,1,0),s)+p(c-ivec3(0,1,0),s)+p(c+ivec3(0,0,1),s)+p(c-ivec3(0,0,1),s)-h*h*texelFetch(Q,c,0).r)/6.,0,0,0);}`),
  proj: grid(`float p(ivec3 c,float s){if(c.y<0)return s;if(any(lessThan(c,ivec3(0)))||any(greaterThanEqual(c,ivec3(int(N)))))return 0.;return nBox>0&&solid(W((vec3(c)+.5)/N))?s:texelFetch(P,c,0).r;}
vec4 F(ivec3 c){if(nBox>0&&solid(W((vec3(c)+.5)/N)))return vec4(0);float s=texelFetch(P,c,0).r;vec3 g=vec3(p(c+ivec3(1,0,0),s)-p(c-ivec3(1,0,0),s),p(c+ivec3(0,1,0),s)-p(c-ivec3(0,1,0),s),p(c+ivec3(0,0,1),s)-p(c-ivec3(0,0,1),s))*.5*N/L;return vec4(texelFetch(V,c,0).xyz-g,0);}`),
  // Lighting volume: sun and sky visibility for every cell, through smoke and solids.
  shade: grid(`uniform float sig;float x(vec3 u){if(any(lessThan(u,vec3(0)))||any(greaterThan(u,vec3(1))))return 0.;vec4 d=texture(D,u);return d.r+d.a*.8+d.g*.12;}
float tau(vec3 u,vec3 d,float l,int n){float s=0.,a=0.;for(int i=0;i<n;i++){float b=l*pow(float(i+1)/float(n),1.7);s+=x(u+d*(a+b)*.5)*(b-a);a=b;}return s*L*sig;}
vec4 F(ivec3 c){vec3 u=(vec3(c)+.5)/H,w=W(u);float s=blocked(w,sun,1e3)?0.:exp(-tau(u+sun*.012,sun,.95,18));
 float a=(exp(-.6*tau(u,vec3(0,1,0),.6,6))*2.+exp(-.6*tau(u,vec3(.8,.6,0),.5,5))+exp(-.6*tau(u,vec3(-.4,.6,.69),.5,5))+exp(-.6*tau(u,vec3(-.4,.6,-.69),.5,5)))/5.;return vec4(s,a,0,0);}`),
  // Fire light diffusing through the volume: multiple scattering by relaxation.
  glow: grid(`uniform float sig,glow;uniform vec3 flame;vec3 g(ivec3 c){if(c.y<0)c.y=0;if(any(lessThan(c,ivec3(0)))||any(greaterThanEqual(c,ivec3(int(H)))))return vec3(0);return texelFetch(G,c,0).rgb;}
vec4 F(ivec3 c){vec3 u=(vec3(c)+.5)/H;if(solid(W(u)))return vec4(0);vec4 d=texture(D,u);vec3 s=(g(c+ivec3(1,0,0))+g(c-ivec3(1,0,0))+g(c+ivec3(0,1,0))+g(c-ivec3(0,1,0))+g(c+ivec3(0,0,1))+g(c-ivec3(0,0,1)))/6.;
 return vec4(s/(1.+.085*(d.r+d.a*.3)*sig*L/H)*.992+cap(bb(d.g)*flame*glow,12.)*.16*(48./H),0);}`),
};

export const FULL = `#version 300 es
out vec2 uv;void main(){uv=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(uv*2.-1.,0,1);}`;
const CAM = `uniform vec3 ro,cr,cu,cf;uniform vec2 tf;vec3 ray(vec2 u){return normalize(cf+cr*(u.x*2.-1.)*tf.x+cu*(u.y*2.-1.)*tf.y);}`;
const LIGHT = `uniform vec3 sunC,skyC,flame;uniform float haze,sig,glow;uniform sampler2D K0,K1;
vec3 skyAt(vec3 d){float h=max(d.y,0.),s=max(dot(d,sun),0.);float cl=NX(vec3(d.xz/(h+.18)*.09,.3)).r*.6+NX(vec3(d.xz/(h+.18)*.27,.6)).g*.4;
 vec3 c=skyC*mix(vec3(1.9,1.75,1.6),vec3(.5,.95,1.75),smoothstep(-.05,.5,h));c=mix(c,skyC*1.9+sunC*.12,smoothstep(.42,.72,cl)*.6*smoothstep(.0,.2,h));return c+sunC*(pow(s,6.)*.05+pow(s,60.)*.12);}`;

/** Twelve moving area lights gathered from the fire. */
export const GATHER = HEAD + `uniform vec3 flame;uniform float glow;layout(location=0) out vec4 a;layout(location=1) out vec4 b;
void main(){int i=int(gl_FragCoord.x);vec3 o=vec3(i%2,(i/2)%3,i/6)/vec3(2,3,2),st=vec3(.5,1./3.,.5)/vec3(12,8,12);vec3 p=vec3(0),c=vec3(0);float w=0.;
for(int z=0;z<12;z++)for(int y=0;y<8;y++)for(int x=0;x<12;x++){vec3 u=o+(vec3(x,y,z)+.5)*st;vec4 d=texture(D,u);if(d.g<.2)continue;vec3 e=cap(bb(d.g)*flame*glow,12.);float l=e.r+e.g+e.b;p+=u*l;c+=e;w+=l;}
a=w>1e-4?vec4(W(p/w),w):vec4(W(o+st*6.),0);b=vec4(c/1152.*pow(1152./(1.+w*.35),.22),1);}`;

export const SCENE = HEAD + CAM + LIGHT + `in vec2 uv;out vec4 o;uniform vec4 sc[8];uniform int nS;
float x(vec3 u){vec4 d=texture(D,u);return d.r+d.a*.8+d.g*.1;}
float volT(vec3 w,vec3 d){vec3 iv=1./(d+1e-5),a=(vec3(-L*.5,0,-L*.5)-w)*iv,b=(vec3(L*.5,L,L*.5)-w)*iv,m=min(a,b),k=max(a,b);float t0=max(0.,max(m.x,max(m.y,m.z))),t1=min(k.x,min(k.y,k.z));if(t1<=t0)return 1.;float s=0.,ds=(t1-t0)/22.;for(int i=0;i<22;i++)s+=x(U(w+d*(t0+(float(i)+.5)*ds)));return exp(-s*ds*sig);}
float ht(vec2 p){return texture(NO,vec3(p*.035,.5)).g*.5+texture(NO,vec3(p*.16,.2)).r*.3+texture(NO,vec3(p*.7,.8)).g*.16+texture(NO,vec3(p*2.9,.4)).r*.05;}
vec3 brdf(vec3 n,vec3 v,vec3 l,vec3 a,float r){vec3 h=normalize(v+l);float nl=max(dot(n,l),0.),nv=max(dot(n,v),.05),nh=max(dot(n,h),0.),q=r*r*r*r,d=nh*nh*(q-1.)+1.;float k=(r+1.)*(r+1.)/8.;return nl*(a*.318+(.04+.96*pow(1.-max(dot(h,v),0.),5.))*q/(3.14*d*d)*.25/((nv*(1.-k)+k)*(nl*(1.-k)+k)));}
void main(){vec3 d=ray(uv),n;float t=hit(ro,d,n);bool g=false;if(d.y<0.){float q=-ro.y/d.y;if(q<t){t=q;n=vec3(0,1,0);g=true;}}
 if(t>9e8){vec3 k=skyAt(d);float a=atan(d.z,d.x),r=.012+.075*texture(NO,vec3(cos(a),sin(a),.3)*.33).g+.02*texture(NO,vec3(cos(a),sin(a),.7)*1.7).g;float m=smoothstep(r+.0015,r-.0015,d.y)*(.25+.75*smoothstep(-.01,r,d.y));o=vec4(mix(k,mix(skyAt(normalize(vec3(d.x,.02,d.z))),skyC*vec3(.2,.21,.2)+sunC*.03,.42/(1.+haze)),m),6e4);return;}
 vec3 w=ro+d*t,al;float ro_;float s=L/26.;
 if(g){vec2 p=w.xz/s;float h=ht(p),e=.05+t*.0015;vec2 gr=vec2(ht(p+vec2(e,0))-h,ht(p+vec2(0,e))-h)/e;n=normalize(vec3(-gr.x*.5,1,-gr.y*.5));
  float m=texture(NO,vec3(p*.012,.1)).g;al=mix(vec3(.17,.145,.115),vec3(.31,.265,.2),smoothstep(.3,.75,h*.7+m*.4));al=mix(al,vec3(.1,.105,.055),smoothstep(.55,.7,m)*.55);ro_=.93;al*=.6+.8*texture(NO,vec3(p*1.1,.7)).r*(.6+.8*texture(NO,vec3(p*4.3,.2)).r);
  float k=0.;for(int i=0;i<nS;i++){vec2 q=w.xz-sc[i].xy;float a=atan(q.y,q.x),r=length(q)/sc[i].z;float j=texture(NO,vec3(cos(a)*.4,sin(a)*.4,float(i)*.37)).g-.5;k=max(k,sc[i].w*(1.-smoothstep(.15,1.,r+j*.9*r+(h-.5)*.5)));}al*=1.-.86*k;
 }else{vec3 q=w/s;vec2 p=abs(n.y)>.5?q.xz:abs(n.x)>.5?q.zy:q.xy;float h=ht(p*2.2);al=vec3(.36,.345,.32)*(.6+.65*h);al*=.65+.35*smoothstep(0.,.5,w.y/s);float e=.02;n=normalize(n+vec3(ht(p*2.2+vec2(e,0))-h,0,ht(p*2.2+vec2(0,e))-h)/e*.05);ro_=.85;}
 vec3 v=-d,wo=w+n*.02*s,c=vec3(0);
 float sh=blocked(wo,sun,1e3)?0.:volT(wo,sun);c+=sunC*3.14*sh*brdf(n,v,sun,al,ro_);
 float ao=1.;for(int i=0;i<nBox;i++){vec3 q=box[i].xyz-w;vec3 h=half_[i];float r=length(max(abs(q)-h,0.));if(g)ao*=1.-.55*exp(-r/(h.y*.6));}
 vec3 u=U(wo);float ins=all(greaterThan(u,vec3(0)))&&all(lessThan(u,vec3(1)))?texture(S,u+n*.02).g:1.;c+=al*skyC*(.55+.45*n.y)*ao*ins*.9;
 for(int i=0;i<12;i++){vec4 a=texelFetch(K0,ivec2(i,0),0);if(a.w<.02)continue;vec3 l=a.xyz-wo;float r2=dot(l,l),r=sqrt(r2);l/=r;if(dot(n,l)<=0.||blocked(wo,l,r))continue;c+=texelFetch(K1,ivec2(i,0),0).rgb*brdf(n,v,l,al,ro_)*L*L*.9/(r2+L*L*.01);}
 float f=1.-exp(-max(0.,t-L)/L*.12*(.2+haze));vec3 hz=skyAt(normalize(vec3(d.x,.02,d.z)));o=vec4(mix(c,hz,f),min(t,6e4));}`;

export const VOLUME = HEAD + CAM + LIGHT + `in vec2 uv;layout(location=0) out vec4 o;layout(location=1) out vec4 o2;uniform sampler2D SC,PV;uniform int NS,flip;uniform float fr,detail,hist;uniform vec3 smokeC,dustC;
float ph(float m,float g){return (1.-g*g)/pow(1.+g*g-2.*g*m,1.5);}
vec4 med(vec3 u,out float n){vec4 d=texture(D,u);n=.5;if(d.r+d.a+d.g<.006)return vec4(0);vec3 q=u+texture(R,u).xyz;vec3 wp=(NX(q*2.2).gba-.5)*.075+(NX(q*5.1+.4).gba-.5)*.032;d=mix(d,texture(D,u+wp*detail),.85);
 float a=NX(q*2.6).r,b=NX(q*6.7+.3).r,c=NX(q*15.+.7).r;n=a*.5+b*.32+c*.18;float e=(1.-n)*detail;
 d.r=max(0.,d.r-e*.55*(1.-smoothstep(0.,3.,d.r)*.5))*mix(1.,smoothstep(.18,.8,n)*1.7,detail*.8);d.a=max(0.,d.a-e*.5*(1.-smoothstep(0.,3.,d.a)*.5))*mix(1.,smoothstep(.18,.8,n)*1.7,detail*.8);d.g=max(0.,d.g*(1.+(n-.62)*2.6*detail));return d;}
void main(){vec3 d=ray(uv),iv=1./(d+1e-6),a=(vec3(-L*.5,0,-L*.5)-ro)*iv,b=(vec3(L*.5,L,L*.5)-ro)*iv,m=min(a,b),k=max(a,b);float t0=max(0.,max(m.x,max(m.y,m.z))),t1=min(k.x,min(k.y,k.z));if(flip==0)t1=min(t1,texture(SC,uv).a);
 vec3 c=vec3(0);float T=1.,heat=0.,ds=L*1.15/float(NS),j=fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715)))+fr*.61803);
 float mu=dot(d,sun),p1=ph(mu,.62),p2=ph(mu,.25);
 if(t1>t0)for(float t=t0+ds*j;t<t1&&T>.012;t+=ds){vec3 u=U(ro+d*t);float n;vec4 q=med(u,n);heat+=q.g*ds/L*T;float f=min(q.g,1.)*.55*smoothstep(.25,.6,q.g),x=q.r+q.a*.8+f;if(x<.002)continue;
  vec4 s=texture(S,u);float ta=-log(max(s.r,1e-4));vec4 q2=texture(D,u+sun*.022);float loc=exp(-clamp((q2.r+q2.a-q.r-q.a)*1.1+(1.-n)*.9,0.,3.));
  vec3 li=sunC*(.42*exp(-ta)*p1+.3*exp(-ta*.4)*p2+.2*exp(-ta*.12))*loc+skyC*s.g*(.45+.7*n)+texture(G,u).rgb*(.55+.7*n);
  vec3 src=(smokeC*q.r*li+dustC*q.a*.8*li+cap(bb(q.g)*flame*glow,15.)*(f+q.r*.35))/x;float st=exp(-x*sig*ds);c+=T*src*(1.-st);T*=st;}
 vec4 r=vec4(c,T);if(hist>0.){vec4 h=texture(PV,uv);r=mix(r,h,hist);}o=r;o2=vec4(heat,0,0,1);}`;

export const COMP = HEAD + CAM + `in vec2 uv;out vec4 o;uniform sampler2D SC,VO,HE;uniform vec4 shock;uniform float shA;uniform vec2 vs;uniform int flip;
vec4 vol(vec2 p){vec4 s=vec4(0);s+=texture(VO,p)*.36;s+=texture(VO,p+vec2(1.1,.4)*vs)*.16;s+=texture(VO,p+vec2(-.4,1.1)*vs)*.16;s+=texture(VO,p+vec2(-1.1,-.4)*vs)*.16;s+=texture(VO,p+vec2(.4,-1.1)*vs)*.16;return s;}
void main(){if(flip==1){vec4 v=vol(uv);o=vec4(v.rgb,1.-v.a);return;}float h=texture(HE,uv).r;vec2 q=uv;q+=(vec2(NX(vec3(uv*5.,tm*.9)).g,NX(vec3(uv*5.+.4,tm*.9)).b)-.5)*min(h,.25)*.05;
 float r=0.;if(shA>0.){vec3 d=ray(uv),c=shock.xyz-ro;float a=dot(c,d);vec3 e=ro+d*a-shock.xyz;float b=length(e);r=exp(-pow((b-shock.w)/(L*.018),2.))*shA*step(0.,a);q+=vec2(dot(e,cr),dot(e,cu))/max(b,.01)*r*.022;}
 vec4 v=vol(q);o=vec4(texture(SC,q).rgb*(1.+r*.35)*v.a+v.rgb,1);}`;

const THRU = `float thru(vec3 w){vec3 r=ro-w;float s=0.;for(int i=0;i<10;i++){float f=(float(i)+.7)/10.;vec3 u=U(w+r*f*min(1.,L/length(r)));if(any(lessThan(u,vec3(0)))||any(greaterThan(u,vec3(1))))break;vec4 d=texture(D,u);s+=d.r+d.a;}return exp(-s*sig*L*.1);}
vec4 proj(vec3 w){vec3 d=w-ro;float z=dot(d,cf);return vec4(dot(d,cr)/tf.x,dot(d,cu)/tf.y,0,z);}`;
/** Sparks and embers: streaks that cool from white to red. */
export const SPARK_V = HEAD + CAM + `layout(location=0) in vec4 a;layout(location=1) in vec4 b;layout(location=2) in vec4 c;uniform float sig,px,shut;uniform vec3 flame;out vec2 q;out vec3 col;out float dist;` + THRU + `
void main(){vec2 k=vec2((gl_VertexID&1)*2-1,(gl_VertexID>>1)*2-1);vec4 p0=proj(a.xyz-b.xyz*shut),p1=proj(a.xyz);if(p1.w<.2||p0.w<.2||a.w<=0.){gl_Position=vec4(2,2,2,1);return;}
 vec2 s0=p0.xy/p0.w,s1=p1.xy/p1.w,as=vec2(tf.x/tf.y,1),d=(s1-s0)*as;float l=length(d);d=l>1e-5?d/l:vec2(1,0);float w=max(a.w/(p1.w*tf.y),px),dim=min(1.,a.w/(p1.w*tf.y)/px);vec2 o=(k.y>0.?s1:s0)*as+d*k.y*w+vec2(-d.y,d.x)*k.x*w;
 gl_Position=vec4(o/as,0,1);q=k;dist=length(a.xyz-ro);col=bb(b.w*1.25)*flame*c.x*6.*mix(.35,1.,dim)*thru(a.xyz);}`;
export const SPARK_F = HEAD + `in vec2 q;in vec3 col;in float dist;out vec4 o;uniform sampler2D SC;uniform vec2 rs;void main(){if(dist>texture(SC,gl_FragCoord.xy*rs).a+.05)discard;float e=1.-abs(q.x);o=vec4(min(col,vec3(60.))*e*e*(.35+.65*(q.y*.5+.5)),0);}`;
/** Debris: rough chunks lit by sun, sky and the gathered fire lights. */
export const CHUNK_V = HEAD + CAM + `layout(location=0) in vec4 a;layout(location=1) in vec4 b;layout(location=2) in vec4 c;uniform float sig;out vec3 w,nn;out float tr;` + THRU + `
vec3 cn(int i){vec3 p=vec3(i&1,(i>>1)&1,(i>>2)&1)*2.-1.;return p*(.55+.45*fract(sin(float(i)*12.9+c.y*78.2)*437.5));}
const int I[36]=int[36](0,2,1,1,2,3, 4,5,6,5,7,6, 0,1,4,1,5,4, 2,6,3,3,6,7, 0,4,2,2,4,6, 1,3,5,3,7,5);
void main(){int f=gl_VertexID/3*3;float g=b.w;vec3 x=normalize(vec3(sin(c.y*9.),cos(c.y*7.),sin(c.y*5.)+.2));float s=sin(g),k=cos(g);mat3 r=mat3(k+x.x*x.x*(1.-k),x.y*x.x*(1.-k)+x.z*s,x.z*x.x*(1.-k)-x.y*s,x.x*x.y*(1.-k)-x.z*s,k+x.y*x.y*(1.-k),x.z*x.y*(1.-k)+x.x*s,x.x*x.z*(1.-k)+x.y*s,x.y*x.z*(1.-k)-x.x*s,k+x.z*x.z*(1.-k));
 vec3 e=vec3(1.,.6+.4*fract(c.y*3.7),.5+.5*fract(c.y*5.3))*a.w,A=r*(cn(I[f])*e),B=r*(cn(I[f+1])*e),Cc=r*(cn(I[f+2])*e);nn=normalize(cross(B-A,Cc-A));w=a.xyz+r*(cn(I[gl_VertexID])*e);tr=thru(a.xyz);if(dot(nn,A)<0.)nn=-nn;vec4 p=proj(w);gl_Position=vec4(p.xy,p.w*.1,p.w);if(p.w<.2)gl_Position=vec4(2,2,2,1);}`;
export const CHUNK_F = HEAD + CAM + `in vec3 w,nn;in float tr;out vec4 o;uniform sampler2D SC,K0,K1;uniform vec3 sunC,skyC;uniform vec2 rs;void main(){vec3 n=normalize(nn);if(dot(n,ro-w)<0.||length(w-ro)>texture(SC,gl_FragCoord.xy*rs).a+.08)discard;
 vec3 c=sunC*max(dot(n,sun),0.)*texture(S,clamp(U(w),0.,1.)).r+skyC*(.6+.4*n.y);for(int i=0;i<12;i++){vec4 a=texelFetch(K0,ivec2(i,0),0);if(a.w<.02)continue;vec3 l=a.xyz-w;float r=dot(l,l);c+=texelFetch(K1,ivec2(i,0),0).rgb*max(dot(n,l)/sqrt(r),0.)*L*L*.28/(r+L*L*.006);}o=vec4(c*vec3(.2,.175,.15),tr);}`;

export const DOWN = `#version 300 es
precision highp float;in vec2 uv;out vec4 o;uniform sampler2D A;uniform vec2 px;uniform float first;void main(){vec4 s=vec4(0);for(int i=0;i<4;i++){vec4 c=texture(A,uv+(vec2(i&1,i>>1)*2.-1.)*px);if(first>0.)c=min(c,vec4(40.))/(1.+max(c.r,max(c.g,c.b))*.06);s+=c;}o=s*.25;}`;
export const UP = `#version 300 es
precision highp float;in vec2 uv;out vec4 o;uniform sampler2D A,B;uniform vec2 px;void main(){vec4 s=texture(A,uv)*4.;for(int i=0;i<4;i++){s+=texture(A,uv+(vec2(i&1,i>>1)*2.-1.)*px);vec2 e=i<2?vec2(float(i)*2.-1.,0):vec2(0,float(i)*2.-5.);s+=texture(A,uv+e*px)*2.;}o=texture(B,uv)+s/16.*.85;}`;
export const FINAL = `#version 300 es
precision highp float;in vec2 uv;out vec4 o;uniform sampler2D A,B;uniform float ex,tm;uniform int flip;
vec3 aces(vec3 c){c=mat3(.59719,.076,.0284,.35458,.90834,.13383,.04823,.01566,.83777)*c;c=(c*(c+.0245786)-.000090537)/(c*(.983729*c+.432951)+.238081);return clamp(mat3(1.60475,-.10208,-.00327,-.53108,1.10813,-.07276,-.07367,-.00605,1.07602)*c,0.,1.);}
vec3 gm(vec3 c){return mix(12.92*c,1.055*pow(max(c,1e-5),vec3(1./2.4))-.055,step(.0031308,c));}
float h(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233))+tm)*43758.5453);}
float lu(vec3 c){float l=dot(c,vec3(.3,.6,.1))*ex;return sqrt(l/(1.+l));}
vec3 fx(vec2 p){vec2 e=1./vec2(textureSize(A,0));vec3 m=texture(A,p).rgb;float a=lu(texture(A,p-e).rgb),b=lu(texture(A,p+vec2(e.x,-e.y)).rgb),c=lu(texture(A,p+vec2(-e.x,e.y)).rgb),d=lu(texture(A,p+e).rgb),k=lu(m),lo=min(k,min(min(a,b),min(c,d))),hi=max(k,max(max(a,b),max(c,d)));if(hi-lo<max(.03,hi*.1))return m;
 vec2 q=vec2(c+d-a-b,a+c-b-d);q=clamp(q/(min(abs(q.x),abs(q.y))+max((a+b+c+d)*.03,.008)),-8.,8.)*e;vec3 x=.5*(texture(A,p-q/6.).rgb+texture(A,p+q/6.).rgb),y=x*.5+.25*(texture(A,p-q*.5).rgb+texture(A,p+q*.5).rgb);float l=lu(y);return l<lo||l>hi?x:y;}
void main(){vec4 c=texture(A,uv);if(flip==1){vec3 r=gm(aces(c.rgb*ex*1.4));float a=max(c.a,max(r.r,max(r.g,r.b)));o=vec4(min(r,vec3(a)),a);return;}
 vec3 x=mix(fx(uv),texture(B,uv).rgb*.22,.16)+texture(B,uv).rgb*.012;vec2 q=uv-.5;x*=1.-dot(q,q)*.55;x=gm(aces(x*ex*1.4));x+=(h(gl_FragCoord.xy)-.5)*.016;o=vec4(x,1);}`;
