import loadCore from './traffic.wasm?init';

type Core = {
  memory: WebAssembly.Memory;
  reset(density: number, seed: number): void;
  setAutopilot(enabled: number): void;
  steer(direction: number): number;
  advance(throttle: number): void;
  vehicles(): number;
  vehicleCount(): number;
  playerLane(): number;
  metres(): number;
  overtakes(): number;
};

export const drivers = [
  { name: 'YOU', color: '#40fff1' },
  { name: 'NOVA', color: '#ff597a' },
  { name: 'APEX', color: '#ffbd54' },
  { name: 'VEX', color: '#b98aff' },
];

export const defaults = { density: 1, trails: true, labels: true, scanlines: true };
export type Options = typeof defaults;
export type Direction = 'left' | 'right' | 'up' | 'down';
export type LogEntry = { id: number; time: string; text: string; driver?: number };
export type Readout = ReturnType<Simulation['read']>;
export const pad = (n: number) => String(Math.floor(n)).padStart(2, '0');
export const shortTime = (s: number) => `${pad(s / 60)}:${pad(s % 60)}`;

const emptyKeys = () => ({ left: false, right: false, up: false, down: false });
const historyLength = 36;
const chartLength = 151;

export class Simulation {
  static async create() {
    const instance = await loadCore();
    return new Simulation(instance.exports as unknown as Core);
  }

  private readonly core: Core;
  private readonly lanes: Float32Array[] = [];
  private readonly speeds: number[] = [];
  private readonly ahead: boolean[] = [];
  private entries: LogEntry[] = [];
  private nextId = 0;
  private nextMove = 0;
  private tappedUntil = 0;
  private throttle = 0;
  private tick = 0;
  options = { ...defaults };
  cars!: Float32Array;
  keys = emptyKeys();
  paused = false;
  autopilot = true;
  menuOpen = false;

  private constructor(core: Core) {
    this.core = core;
    this.reset();
    // Join a running simulation, with real samples already in the trace and log.
    for (let i = 0; i < 37 * 60; i++) this.step();
  }

  get seconds() { return this.tick / 60; }
  get metres() { return this.core.metres(); }
  get stopped() { return this.paused || this.menuOpen; }

  reset() {
    this.core.reset(this.options.density, 152);
    this.cars = new Float32Array(this.core.memory.buffer, this.core.vehicles(), 3 * this.core.vehicleCount());
    this.paused = false;
    this.autopilot = true;
    this.tick = 0;
    this.nextMove = 0;
    this.clearKeys();
    this.entries = [];
    this.speeds.length = 0;
    this.speeds.push(this.cars[2] * 3.6);
    drivers.forEach((_, i) => { this.ahead[i] = this.cars[i * 3 + 1] > 0; });
    for (let frame = 0; frame < historyLength; frame++) {
      this.lanes[frame] = new Float32Array(this.core.vehicleCount());
      this.recordLanes(frame);
    }
    this.log('Engine online');
    this.log('3 racers joined');
    this.log('Autopilot enabled');
  }

  configure(options: Options) {
    const reset = options.density !== this.options.density;
    this.options = options;
    if (reset) {
      const paused = this.paused;
      this.reset();
      this.paused = paused;
    }
    else this.log('Display updated');
  }

  pause() {
    this.paused = !this.paused;
    this.clearKeys();
    this.log(this.paused ? 'Simulation paused' : 'Simulation resumed');
  }

  setAutopilot(active: boolean) {
    if (active === this.autopilot) return;
    this.clearKeys();
    this.autopilot = active;
    this.core.setAutopilot(+active);
    this.log(active ? 'Autopilot enabled' : 'Manual control');
  }

  clearKeys() {
    this.keys = emptyKeys();
    this.throttle = 0;
    this.tappedUntil = 0;
  }

  press(key: Direction) {
    if (this.stopped || this.keys[key]) return;
    this.setAutopilot(false);
    this.keys[key] = true;
    if (key === 'left' || key === 'right') {
      this.steer(key === 'left' ? -1 : 1);
    } else {
      this.throttle = key === 'up' ? 1 : -1;
      this.tappedUntil = this.tick + 8;
    }
  }

  private steer(direction: number) {
    const result = this.core.steer(direction);
    this.nextMove = this.tick + 28;
    if (result < 0) this.log('Lane occupied');
    if (result > 0) this.log(`Lane change: ${pad(this.core.playerLane() + 1)}`);
  }

  private log(text: string, driver?: number) {
    const time = shortTime(this.seconds);
    const last = this.entries[this.entries.length - 1];
    if (last?.time === time && last.text === text) return;
    this.entries = [...this.entries.slice(-49), { id: this.nextId++, time, text, driver }];
  }

  private recordLanes(slot: number) {
    const lanes = this.lanes[slot];
    for (let i = 0; i < lanes.length; i++) lanes[i] = this.cars[i * 3];
  }

  laneAt(id: number, framesAgo: number) {
    return this.lanes[(this.tick + historyLength - framesAgo) % historyLength][id];
  }

  step() {
    if (this.stopped) return;
    const side = +this.keys.right - +this.keys.left;
    if (side && this.tick >= this.nextMove) this.steer(side);
    if (this.tick >= this.tappedUntil) this.throttle = +this.keys.up - +this.keys.down;
    const prevLane = this.core.playerLane();
    const prevPasses = this.core.overtakes();
    const prevKm = Math.floor(this.metres / 1000);
    this.core.advance(this.throttle);
    this.tick++;
    this.recordLanes(this.tick % historyLength);
    if (this.tick % 12 === 0) {
      this.speeds.push(this.cars[2] * 3.6);
      if (this.speeds.length > chartLength) this.speeds.shift();
    }
    if (this.core.playerLane() !== prevLane) this.log(`Lane change: ${pad(this.core.playerLane() + 1)}`);
    if (prevKm < Math.floor(this.metres / 1000)) this.log(`Distance: ${prevKm + 1} km`);
    const passes = this.core.overtakes();
    if (prevPasses !== passes && passes % 10 === 0) this.log(`${passes} overtakes`);
    for (let i = 1; i < drivers.length; i++) {
      const lead = this.cars[i * 3 + 1];
      if (Math.abs(lead) < 1 || this.ahead[i] === (lead > 0)) continue;
      this.ahead[i] = lead > 0;
      this.log(lead > 0 ? `${drivers[i].name} passed you` : `Overtook ${drivers[i].name}`, i);
    }
  }

  read() {
    const standings = drivers.map((driver, index) => ({
      ...driver, index, speed: Math.round(this.cars[index * 3 + 2] * 3.6), lead: this.cars[index * 3 + 1],
    })).sort((a, b) => b.lead - a.lead);
    return {
      standings, seconds: this.seconds, speed: Math.round(this.cars[2] * 3.6),
      km: (this.metres / 1000).toFixed(2), passes: this.core.overtakes(),
      autopilot: this.autopilot, keys: { ...this.keys }, paused: this.paused,
      entries: this.entries, trace: this.speeds.slice(), options: this.options,
    };
  }
}