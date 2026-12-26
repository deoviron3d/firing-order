import { roadTile } from './city';
import { drivers, type Simulation } from './simulation';

type Dot = { id: number; x: number; y: number; speed: number; radius: number; color: string };
const tau = Math.PI * 2;

export class Highway {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private sim: Simulation;
  private tile!: ReturnType<typeof roadTile>;
  private width = 0;
  private height = 0;
  private lane = 0;
  private edge = 0;
  private scale = 1;
  private dpr = 1;
  private observer: ResizeObserver;

  constructor(canvas: HTMLCanvasElement, simulation: Simulation) {
    this.canvas = canvas;
    this.sim = simulation;
    this.ctx = canvas.getContext('2d', { alpha: false })!;
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(canvas);
    this.resize();
  }

  destroy() { this.observer.disconnect(); }

  private resize() {
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (!width || !height || (this.width === width && this.height === height && this.dpr === dpr)) return;
    this.width = width;
    this.height = height;
    this.dpr = dpr;
    this.scale = Math.max(Math.min(.69, height / 465), Math.min(1.38, width / 660, height / 660));
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const road = Math.min(width - 56, height * 1.13, width * (width < 500 ? .79 : width < 680 ? .735 : .68));
    this.edge = Math.round((width - road) / 2);
    this.lane = (width - 2 * this.edge) / 5;
    this.tile = roadTile(width, road, this.scale, dpr);
    this.draw();
  }

  draw() {
    if (!this.tile) return;
    const { ctx, width, height, scale, sim, tile } = this;
    const pixelsPerMetre = height / 264;
    const scroll = Math.round(sim.metres * pixelsPerMetre * this.dpr) / this.dpr;
    for (let y = scroll % tile.height - tile.height; y < height; y += tile.height) {
      ctx.drawImage(tile.canvas, 0, y, width, tile.height);
    }

    const racers: Dot[] = [];
    const data = sim.cars;
    for (let i = data.length / 3 - 1; i >= 0; i--) {
      const offset = i * 3;
      const y = height * .655 - data[offset + 1] * pixelsPerMetre;
      if (y < -150 || y > height + 56) continue;
      const racer = i < drivers.length;
      const dot = {
        id: i, y, x: this.edge + (data[offset] + .5) * this.lane, speed: data[offset + 2],
        radius: scale * (racer ? (i === 0 ? 9.7 : 7.8) : 4.8),
        color: racer ? drivers[i].color : '#aac8d0',
      };
      if (sim.options.trails) this.trail(dot, racer);
      if (racer) racers.push(dot);
      else this.light(dot, false);
    }
    for (const dot of racers) {
      this.light(dot, true);
      if (dot.id === 0) this.target(dot);
    }
    if (sim.options.labels) for (const dot of racers) this.label(dot);

    const vignette = ctx.createLinearGradient(0, 0, 0, height);
    vignette.addColorStop(0, 'rgba(2,8,11,.45)');
    vignette.addColorStop(.1, 'rgba(2,8,11,0)');
    vignette.addColorStop(.89, 'rgba(2,8,11,0)');
    vignette.addColorStop(1, 'rgba(2,8,11,.4)');
    ctx.fillStyle = vignette;
    ctx.fillRect(0, 0, width, height);
  }

  private trail(dot: Dot, racer: boolean) {
    const { ctx, scale, sim } = this;
    const { x, y, radius, speed, id, color } = dot;
    if (speed < .1) return;
    const length = (racer ? (id === 0 ? 2.9 : 2.25) : 1.45) * scale * speed;
    const samples = racer ? 32 : 12;
    // Use historical lane positions, so streaks actually bend through turns.
    for (const layer of racer ? [0, 1] : [0]) {
      const gradient = ctx.createLinearGradient(0, y, 0, y + length);
      gradient.addColorStop(0, color + (racer ? (layer ? 'd0' : '52') : '54'));
      gradient.addColorStop(.42, color + (racer ? (layer ? '62' : '29') : '1a'));
      gradient.addColorStop(1, color + '00');
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.moveTo(x, y);
      for (let j = 0; j <= samples * 2; j++) {
        const k = j <= samples ? j : samples * 2 - j;
        const t = k / samples;
        const centre = this.edge + (.5 + sim.laneAt(id, k)) * this.lane;
        const half = radius * (1 - t * .8) * (layer ? .36 : 1);
        ctx.lineTo(centre + (j <= samples ? half : -half), y + length * t);
      }
      ctx.fill();
    }
  }

  private light(dot: Dot, racer: boolean) {
    const { ctx } = this;
    const { x, y, color, radius } = dot;
    const size = radius * (racer ? 4.5 : 3.5);
    const halo = ctx.createRadialGradient(x, y, 0, x, y, size);
    halo.addColorStop(0, color + (racer ? 'ec' : '6a'));
    halo.addColorStop(.35, color + (racer ? '50' : '23'));
    halo.addColorStop(.7, color + (racer ? '12' : '09'));
    halo.addColorStop(1, color + '00');
    ctx.fillStyle = halo;
    ctx.fillRect(x - size, y - size, size * 2, size * 2);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, tau);
    ctx.fill();
    if (racer) {
      ctx.lineWidth = this.scale * 1.4;
      ctx.strokeStyle = '#ffffff65';
      ctx.stroke();
    }
  }

  private target(dot: Dot) {
    const { ctx, scale, sim } = this;
    const pulse = Math.sin(sim.seconds * 3.3);
    ctx.strokeStyle = dot.color;
    ctx.lineWidth = 1.6 * scale;
    for (let i = 0; i < 4; i++) {
      const angle = i * Math.PI / 2;
      ctx.beginPath();
      ctx.arc(dot.x, dot.y, (17.8 + pulse * .9) * scale, angle + .15, angle + 1.42);
      ctx.stroke();
    }
  }

  private label(dot: Dot) {
    const { ctx, scale } = this;
    const player = dot.id === 0;
    const s = Math.max(this.height < 400 ? .68 : .8, scale);
    const y = dot.y - (player ? 25 : 14) * scale;
    const text = drivers[dot.id].name;
    ctx.fillStyle = dot.color;
    ctx.beginPath();
    ctx.moveTo(dot.x, y);
    ctx.lineTo(dot.x - 4 * s, y - 5 * s);
    ctx.lineTo(dot.x + 4 * s, y - 5 * s);
    ctx.fill();
    ctx.font = `700 ${Math.round((player ? 14 : 12) * s)}px "JetBrains Mono", monospace`;
    ctx.letterSpacing = `${s}px`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.strokeStyle = 'rgba(5,14,17,.88)';
    ctx.lineWidth = 4;
    ctx.lineJoin = 'round';
    ctx.strokeText(text, dot.x, y - 10 * s);
    ctx.fillText(text, dot.x, y - 10 * s);
  }
}