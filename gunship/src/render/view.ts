import * as THREE from 'three';
import { GUNS, ORBIT, PLAYER } from '../sim/data';
import { clamp, lerp } from '../sim/rng';
import { type World } from '../sim/world';
import { type Atmos, derive, drift, type Look } from './atmos';
import { Fx } from './fx';
import { Ground } from './ground';
import { Infantry } from './infantry';
import { Post } from './post';
import { Props, Vehicles } from './props';
import { AU, noiseTexture, type Quality, setRays, TIERS, type Tier, U } from './shared';

let noise: THREE.DataTexture | null = null;

export interface Rig { gun: boolean; mode: number; x: number; z: number; dist: number; yaw: number; cinematic: boolean; el?: number }

/** Owns the Three.js side of one battle. Reads the world, never writes it. */
export class View {
  readonly scene = new THREE.Scene(); readonly cam = new THREE.PerspectiveCamera(24, 1, 5, 1500);
  readonly ground: Ground; readonly fx: Fx; readonly post: Post; readonly q: Quality;
  private inf: Infantry; private veh: Vehicles; private props: Props; private sun: THREE.DirectionalLight; private sd = new THREE.Vector3(0, 1, 0); private hemi = new THREE.HemisphereLight(0xffffff, 0xffffff, 1); readonly look: Look = { exposure: 1, night: 0, glow: 0, el: 0 }; private step = 0;
  private fov = 24; private ex = 0; private ey = 0; private ez = 0; private frame = 0; private kick = 0; private hurt = 0; private W = 1; private H = 1; private fx0 = 0; private fy0 = 0; private fz0 = 0; private wasGun = false;
  info = { calls: 0, tris: 0 };
  constructor(readonly r: THREE.WebGLRenderer, private w: World, readonly atm: Atmos, readonly tier: Tier) {
    const q = this.q = TIERS[tier]!; setRays(q.rays); U.uNoise.value = noise ??= noiseTexture();
    r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFShadowMap; r.shadowMap.autoUpdate = false; r.autoClear = false; r.toneMapping = THREE.NoToneMapping; r.outputColorSpace = THREE.LinearSRGBColorSpace; r.setClearColor(0x05070a, 1); r.info.autoReset = false;
    const s = this.sun = new THREE.DirectionalLight(0xffffff, 1); s.castShadow = true; s.shadow.mapSize.set(q.shadow, q.shadow); s.shadow.bias = -0.0004; s.shadow.normalBias = 0.12; s.shadow.radius = 2.2; this.scene.add(s, s.target, this.hemi); this.relight();
    this.ground = new Ground(w, this.scene, tier === 2, tier === 0); this.props = new Props(this.scene, w); this.props.tuft.mesh.visible = q.tufts; this.props.tuft.mesh.count = tier === 2 ? this.props.tuft.n : Math.min(900, this.props.tuft.n); this.inf = new Infantry(this.scene, w); this.veh = new Vehicles(this.scene, w);
    this.fx = new Fx(this.scene, w, this.ground, q, atm); this.post = new Post(r, q, s);
    // Points outside the light circle never fall back to black: the first frame needs a shadow map.
    r.shadowMap.needsUpdate = true;
  }
  private lh = -1;
  /** Apply the atmosphere settings. Call after changing them. */
  relight(): void {
    derive(this.atm, this.look, this.sun.color, this.hemi.color, this.hemi.groundColor); this.lh = this.atm.hour; U.uGlow.value = this.look.glow; this.sd.copy(AU.uSunD.value);
    const a = this.hemi.color, s = this.sun.color; this.ground?.edge.color.setScalar(Math.min(1, (a.r + a.g + a.b) * 0.42 + (s.r + s.g + s.b) * 0.018));
  }
  resize(w: number, h: number, dpr: number): void { this.W = w; this.H = h; this.r.setPixelRatio(1); this.r.setSize(Math.round(w * dpr), Math.round(h * dpr), false); this.post.size(Math.round(w * dpr), Math.round(h * dpr)); this.cam.aspect = w / h; }
  /** Share of the rain and dust to draw; auto quality lowers it. */
  load = 1;
  recoil(k: number): void { this.kick += k; }
  hit(): void { this.hurt = 1; this.kick += 3; }

  update(rig: Rig, al: number, dt: number): void {
    const w = this.w, g = w.gs, c = this.cam, t = w.t, T = w.time, narrow = this.cam.aspect < 1 ? 1 / Math.max(0.55, this.cam.aspect) : 1; this.frame++;
    U.uTime.value = T % 1000; U.uThermal.value = rig.mode === 2 || rig.mode === 3 ? 1 : 0; this.step = dt; drift(this.atm, dt); if (Math.abs(this.atm.hour - this.lh) > 0.012) this.relight(); U.uFow.value = w.opts.fog ? (rig.gun ? 0.55 : 1) : 0;
    this.kick *= Math.exp(-dt * 7); this.hurt *= Math.exp(-dt * 2.2);
    const sh = this.fx.shake;
    if (rig.gun) {
      const a = g.pa + (g.a - g.pa) * al, gx = g.cx + Math.cos(a) * ORBIT.radius, gz = g.cz - Math.sin(a) * ORBIT.radius, ty = t.height(rig.x, rig.z), k = 1 - Math.exp(-dt * 9), d = GUNS[g.gun]!;
      if (!this.wasGun) this.fov = d.fov * 1.6 * narrow; this.fov = lerp(this.fov, d.fov * narrow, k);
      const vib = 0.05 + sh * 0.8;
      this.ex = rig.x + Math.sin(T * 5.3) * vib * 0.5 + Math.sin(T * 41) * this.kick * 0.5; this.ey = ty + Math.sin(T * 6.7) * vib * 0.5 + this.kick * 1.6; this.ez = rig.z + Math.cos(T * 4.6) * vib * 0.5 + Math.cos(T * 37) * this.kick * 0.5;
      c.position.set(gx, ORBIT.alt, gz); c.near = 150; c.far = 1500;
    } else {
      const el = rig.el ?? 0.93, k = this.wasGun || !this.frame ? 1 : 1 - Math.exp(-dt * 12), ty = t.height(clamp(rig.x, 0, 511), clamp(rig.z, 0, 511));
      this.ex = this.fx0 = lerp(this.fx0, rig.x, this.frame < 3 ? 1 : k); this.ey = this.fy0 = lerp(this.fy0, ty, this.frame < 3 ? 1 : k * 0.5); this.ez = this.fz0 = lerp(this.fz0, rig.z, this.frame < 3 ? 1 : k);
      this.fov = 24 * Math.min(1.5, narrow); const s = sh * 0.5; this.ex += Math.sin(T * 47) * s; this.ey += Math.sin(T * 53) * s;
      c.position.set(this.ex + Math.sin(rig.yaw) * Math.cos(el) * rig.dist, this.ey + Math.sin(el) * rig.dist, this.ez + Math.cos(rig.yaw) * Math.cos(el) * rig.dist); c.near = Math.max(2, rig.dist * 0.15); c.far = 2600; const low = t.height(clamp(c.position.x, 0, 511), clamp(c.position.z, 0, 511)) + 3; if (c.position.y < low) c.position.y = low;
    }
    this.wasGun = rig.gun; c.fov = this.fov; c.lookAt(this.ex, this.ey, this.ez); c.updateProjectionMatrix(); c.updateMatrixWorld();
    // One shadow map fitted to the view and snapped to its texels.
    const dist = c.position.distanceTo(this.sun.target.position.set(this.ex, this.ey, this.ez)), half = Math.tan((c.fov * Math.PI) / 360) * dist, ext = clamp(half * Math.max(1.25, c.aspect) * 1.18, 34, 330), S = this.sun.shadow.camera, tx = (ext * 2) / this.q.shadow, L = this.sd;
    const rx = -L.z, rz = L.x, rl = Math.hypot(rx, rz), ux = -L.y * (L.x / rl), uy = rl, uz = -L.y * (L.z / rl), X = this.ex * (rx / rl) + this.ez * (rz / rl), Y = this.ex * ux + this.ey * uy + this.ez * uz, qx = Math.round(X / tx) * tx - X, qy = Math.round(Y / tx) * tx - Y;
    this.sun.target.position.set(this.ex + (rx / rl) * qx + ux * qy, this.ey + uy * qy, this.ez + (rz / rl) * qx + uz * qy); this.sun.target.updateMatrixWorld();
    this.sun.position.copy(L).multiplyScalar(420).add(this.sun.target.position); S.left = S.bottom = -ext; S.right = S.top = ext; S.near = 60; S.far = 900; S.updateProjectionMatrix();
    this.sun.castShadow = true; if (this.frame % this.q.shadowEvery === 0 || this.frame < 4) this.r.shadowMap.needsUpdate = U.uThermal.value < 0.5;

    this.inf.begin(); this.veh.begin();
    for (const s of w.squads) {
      if (!w.knows(PLAYER, s) && !(s.dead && w.visible(0, s.x, s.z))) continue;
      if (Math.abs(s.x - this.ex) + Math.abs(s.z - this.ez) > 620) continue;
      if (s.def.vehicle) this.veh.squad(s, al, dt); else if (s.garrison < 0) { this.inf.squad(s, al, dt); if (s.kind === 'mortar') this.veh.mortar(s); }
    }
    this.inf.end(); this.veh.end(); this.props.update(T, this.ex, this.ez, c, dist, L); this.ground.update(dt, w.opts.fog, this.atm.bounce);
    this.fx.update(dt, al, c, this.ex, this.ez, true); this.fx.air.update(dt, this.atm, c, this.ex, this.ey, this.ez, ext, this.load, this.post.res.y);
  }
  render(rig: Rig): void {
    this.r.info.reset(); this.post.render(this.scene, this.cam, this.fx, this.atm, this.look, rig.mode, rig.gun || rig.cinematic ? 0 : 0.85, this.hurt, this.step); this.info.calls = this.r.info.render.calls; this.info.tris = this.r.info.render.triangles;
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
    this.fx.mesh.geometry.dispose(); this.fx.mat.dispose(); this.fx.air.dispose();
  }
}
