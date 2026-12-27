import * as THREE from 'three';
import { GUNS, ORBIT, PLAYER } from '../sim/data';
import { clamp, lerp } from '../sim/rng';
import { type TimeOfDay, type Weather } from '../sim/mission';
import { type World } from '../sim/world';
import { Fx } from './fx';
import { Ground } from './ground';
import { Infantry } from './infantry';
import { Post, type Env } from './post';
import { Props, Vehicles } from './props';
import { noiseTexture, type Quality, TIERS, type Tier, U } from './shared';

interface Light { sun: number; si: number; az: number; el: number; sky: number; gnd: number; ai: number; fog: number; sf: number; den: number; exp: number; night: number; glow: number }
const TOD: Record<TimeOfDay, Light> = {
  dawn: { sun: 0xffd0a4, si: 3.3, az: 0.5, el: 0.36, sky: 0x8ea3bd, gnd: 0x4d4436, ai: 1.15, fog: 0x3a4656, sf: 0x9a6e48, den: 0.0062, exp: 1.6, night: 0, glow: 0.5 },
  day: { sun: 0xfff0d8, si: 3.7, az: 2.2, el: 0.92, sky: 0x9fb2c4, gnd: 0x5a5040, ai: 1.25, fog: 0x5b646c, sf: 0x6b6459, den: 0.0036, exp: 1.25, night: 0, glow: 0.1 },
  dusk: { sun: 0xffb585, si: 2.9, az: 3.6, el: 0.3, sky: 0x7785a6, gnd: 0x4a3c34, ai: 1.05, fog: 0x34384a, sf: 0x8a604a, den: 0.0066, exp: 1.75, night: 0, glow: 1 },
  night: { sun: 0x9db9e6, si: 0.62, az: 0.9, el: 0.75, sky: 0x506488, gnd: 0x15171d, ai: 0.5, fog: 0x0b1019, sf: 0x131c2b, den: 0.0062, exp: 3.7, night: 1, glow: 1.6 },
};
const col = (h: number, k = 1): THREE.Color => new THREE.Color(h).multiplyScalar(k);
let noise: THREE.DataTexture | null = null;

export interface Rig { gun: boolean; mode: number; x: number; z: number; dist: number; yaw: number; cinematic: boolean }

/** Owns the Three.js side of one battle. Reads the world, never writes it. */
export class View {
  readonly scene = new THREE.Scene(); readonly cam = new THREE.PerspectiveCamera(24, 1, 5, 1500);
  readonly ground: Ground; readonly fx: Fx; readonly post: Post; readonly q: Quality;
  private inf: Infantry; private veh: Vehicles; private props: Props; private sun: THREE.DirectionalLight; private sd: THREE.Vector3;
  private fov = 24; private ex = 0; private ey = 0; private ez = 0; private frame = 0; private kick = 0; private hurt = 0; private W = 1; private H = 1; private fx0 = 0; private fy0 = 0; private fz0 = 0; private wasGun = false;
  info = { calls: 0, tris: 0 };
  constructor(readonly r: THREE.WebGLRenderer, private w: World, tod: TimeOfDay, wx: Weather, readonly tier: Tier) {
    const q = this.q = TIERS[tier]!, L = TOD[tod], haze = wx === 'haze' ? 2.1 : wx === 'rain' ? 2.6 : 1, dim = wx === 'rain' ? 0.45 : wx === 'haze' ? 0.82 : 1;
    U.uNoise.value = noise ??= noiseTexture(); U.uGlow.value = L.glow;
    r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFShadowMap; r.shadowMap.autoUpdate = false; r.autoClear = false; r.toneMapping = THREE.NoToneMapping; r.outputColorSpace = THREE.LinearSRGBColorSpace; r.setClearColor(0x05070a, 1); r.info.autoReset = false;
    this.sd = new THREE.Vector3(Math.cos(L.az) * Math.cos(L.el), Math.sin(L.el), Math.sin(L.az) * Math.cos(L.el));
    const s = this.sun = new THREE.DirectionalLight(L.sun, L.si * dim); s.castShadow = true; s.shadow.mapSize.set(q.shadow, q.shadow); s.shadow.bias = -0.0004; s.shadow.normalBias = 0.12; s.shadow.radius = 2.2; this.scene.add(s, s.target);
    this.scene.add(new THREE.HemisphereLight(L.sky, L.gnd, L.ai * (wx === 'rain' ? 1.1 : 1)));
    const sc = col(L.sun, L.si * dim), am = col(L.sky, L.ai * 0.42), env: Env = { fog: col(L.fog), sunFog: col(L.sf, dim), density: L.den * haze, sun: this.sd, exposure: L.exp, night: L.night };
    this.ground = new Ground(w, this.scene, sc, tier === 2); this.props = new Props(this.scene, w); this.props.tuft.mesh.visible = q.tufts; this.props.tuft.mesh.count = tier === 2 ? this.props.tuft.n : Math.min(900, this.props.tuft.n); this.inf = new Infantry(this.scene, w); this.veh = new Vehicles(this.scene, w);
    this.fx = new Fx(this.scene, w, this.ground, q, this.sd, sc, am); this.post = new Post(r, q, env, s);
    // Points outside the light circle never fall back to black: the first frame needs a shadow map.
    r.shadowMap.needsUpdate = true;
  }
  resize(w: number, h: number, dpr: number): void { this.W = w; this.H = h; this.r.setPixelRatio(1); this.r.setSize(Math.round(w * dpr), Math.round(h * dpr), false); this.post.size(Math.round(w * dpr), Math.round(h * dpr)); this.cam.aspect = w / h; }
  recoil(k: number): void { this.kick += k; }
  hit(): void { this.hurt = 1; this.kick += 3; }

  update(rig: Rig, al: number, dt: number): void {
    const w = this.w, g = w.gs, c = this.cam, t = w.t, T = w.time, narrow = this.cam.aspect < 1 ? 1 / Math.max(0.55, this.cam.aspect) : 1; this.frame++;
    U.uTime.value = T % 1000; U.uThermal.value = rig.mode >= 2 ? 1 : 0; U.uFow.value = w.opts.fog ? (rig.gun ? 0.55 : 1) : 0;
    this.kick *= Math.exp(-dt * 7); this.hurt *= Math.exp(-dt * 2.2);
    const sh = this.fx.shake;
    if (rig.gun) {
      const a = g.pa + (g.a - g.pa) * al, gx = g.cx + Math.cos(a) * ORBIT.radius, gz = g.cz - Math.sin(a) * ORBIT.radius, ty = t.height(rig.x, rig.z), k = 1 - Math.exp(-dt * 9), d = GUNS[g.gun]!;
      if (!this.wasGun) this.fov = d.fov * 1.6 * narrow; this.fov = lerp(this.fov, d.fov * narrow, k);
      const vib = 0.05 + sh * 0.8;
      this.ex = rig.x + Math.sin(T * 5.3) * vib * 0.5 + Math.sin(T * 41) * this.kick * 0.5; this.ey = ty + Math.sin(T * 6.7) * vib * 0.5 + this.kick * 1.6; this.ez = rig.z + Math.cos(T * 4.6) * vib * 0.5 + Math.cos(T * 37) * this.kick * 0.5;
      c.position.set(gx, ORBIT.alt, gz); c.near = 150; c.far = 1500;
    } else {
      const el = 0.93, k = this.wasGun || !this.frame ? 1 : 1 - Math.exp(-dt * 12), ty = t.height(clamp(rig.x, 0, 511), clamp(rig.z, 0, 511));
      this.ex = this.fx0 = lerp(this.fx0, rig.x, this.frame < 3 ? 1 : k); this.ey = this.fy0 = lerp(this.fy0, ty, this.frame < 3 ? 1 : k * 0.5); this.ez = this.fz0 = lerp(this.fz0, rig.z, this.frame < 3 ? 1 : k);
      this.fov = 24 * Math.min(1.5, narrow); const s = sh * 0.5; this.ex += Math.sin(T * 47) * s; this.ey += Math.sin(T * 53) * s;
      c.position.set(this.ex + Math.sin(rig.yaw) * Math.cos(el) * rig.dist, this.ey + Math.sin(el) * rig.dist, this.ez + Math.cos(rig.yaw) * Math.cos(el) * rig.dist); c.near = Math.max(2, rig.dist * 0.15); c.far = 1500;
    }
    this.wasGun = rig.gun; c.fov = this.fov; c.lookAt(this.ex, this.ey, this.ez); c.updateProjectionMatrix(); c.updateMatrixWorld();
    // One shadow map fitted to the view and snapped to its texels.
    const dist = c.position.distanceTo(this.sun.target.position.set(this.ex, this.ey, this.ez)), half = Math.tan((c.fov * Math.PI) / 360) * dist, ext = clamp(half * Math.max(1.25, c.aspect) * 1.18, 34, 330), S = this.sun.shadow.camera, tx = (ext * 2) / this.q.shadow, L = this.sd;
    const rx = -L.z, rz = L.x, rl = Math.hypot(rx, rz), ux = -L.y * (L.x / rl), uy = rl, uz = -L.y * (L.z / rl), X = this.ex * (rx / rl) + this.ez * (rz / rl), Y = this.ex * ux + this.ey * uy + this.ez * uz, qx = Math.round(X / tx) * tx - X, qy = Math.round(Y / tx) * tx - Y;
    this.sun.target.position.set(this.ex + (rx / rl) * qx + ux * qy, this.ey + uy * qy, this.ez + (rz / rl) * qx + uz * qy); this.sun.target.updateMatrixWorld();
    this.sun.position.copy(L).multiplyScalar(420).add(this.sun.target.position); S.left = S.bottom = -ext; S.right = S.top = ext; S.near = 60; S.far = 900; S.updateProjectionMatrix();
    this.sun.castShadow = true; if (this.frame % this.q.shadowEvery === 0 || this.frame < 4) this.r.shadowMap.needsUpdate = rig.mode < 2;

    this.inf.begin(); this.veh.begin();
    for (const s of w.squads) {
      if (!w.knows(PLAYER, s) && !(s.dead && w.visible(0, s.x, s.z))) continue;
      if (Math.abs(s.x - this.ex) + Math.abs(s.z - this.ez) > 620) continue;
      if (s.def.vehicle) this.veh.squad(s, al, dt); else if (s.garrison < 0) { this.inf.squad(s, al, dt); if (s.kind === 'mortar') this.veh.mortar(s); }
    }
    this.inf.end(); this.veh.end(); this.props.update(T, this.ex, this.ez, c, dist, L); this.ground.update(dt, w.opts.fog);
    this.fx.update(dt, al, c, this.ex, this.ez, true);
  }
  render(rig: Rig): void {
    this.r.info.reset(); this.post.render(this.scene, this.cam, this.fx, rig.mode, rig.gun ? 0 : 0.85, this.hurt); this.info.calls = this.r.info.render.calls; this.info.tris = this.r.info.render.triangles;
  }
  /** Screen point to ground. */
  pick(px: number, py: number, out: { x: number; z: number }): boolean {
    const v = new THREE.Vector3((px / this.W) * 2 - 1, 1 - (py / this.H) * 2, 0.5).unproject(this.cam).sub(this.cam.position).normalize(), o = this.cam.position, t = this.w.t;
    if (v.y > -0.01) return false;
    let k = Math.max(0, (o.y - t.maxH - 15) / -v.y);
    for (let i = 0; i < 400; i++, k += 0.8) { const x = o.x + v.x * k, y = o.y + v.y * k, z = o.z + v.z * k; if (y <= t.height(x, z)) { out.x = clamp(x, 0, 511); out.z = clamp(z, 0, 511); return x > -30 && z > -30 && x < 542 && z < 542; } if (y < -20) return false; }
    return false;
  }
  private pv = new THREE.Vector3();
  /** World point to CSS pixels; false when behind the camera. */
  project(x: number, y: number, z: number, out: { x: number; y: number }): boolean {
    const v = this.pv.set(x, y, z).project(this.cam); out.x = (v.x * 0.5 + 0.5) * this.W; out.y = (0.5 - v.y * 0.5) * this.H; return v.z < 1;
  }
  dispose(): void {
    this.post.dispose(); this.sun.shadow.dispose();
    this.scene.traverse((o) => { if (o instanceof THREE.Mesh) { o.geometry.dispose(); const m = o.material as THREE.Material | THREE.Material[]; if (Array.isArray(m)) m.forEach((q) => q.dispose()); else m.dispose(); } if (o instanceof THREE.InstancedMesh) o.dispose(); });
    this.fx.mesh.geometry.dispose(); this.fx.mat.dispose();
  }
}
