import { useEffect, useRef } from 'react';
import mask from './land.png';

const rad = Math.PI / 180;
type Point = [number, number, number];
const land: Point[] = [];

function sphere(longitude: number, latitude: number): Point {
  const cos = Math.cos(latitude * rad);
  return [Math.sin(longitude * rad) * cos, Math.sin(latitude * rad), Math.cos(longitude * rad) * cos];
}

// Sample a Natural Earth land mask with approximately equal spacing on the sphere.
const image = new Image();
image.onload = () => {
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(image, 0, 0);
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  for (let row = 0; row < 110; row++) {
    const lat = 90 - 180 * (row + .5) / 110;
    const count = Math.round(220 * Math.cos(lat * rad));
    for (let col = 0; col < count; col++) {
      const lon = -180 + 360 * col / count;
      const y = Math.floor((90 - lat) * 2);
      const x = Math.floor((lon + 180) * 2);
      if (pixels[4 * (y * canvas.width + x)]) land.push(sphere(lon, lat));
    }
  }
};
image.src = mask;

function draw(canvas: HTMLCanvasElement, time: number) {
  const ctx = canvas.getContext('2d')!;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return;
  const dpr = Math.max(2, window.devicePixelRatio);
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const r = Math.min(w * .363, h * .46);
  ctx.translate(w / 2, h / 2);

  ctx.fillStyle = '#45666c';
  for (const s of [-1, 1]) {
    for (let j = -2; j <= 2; j++) ctx.fillRect(s * (w / 2 - 7), j * 10, s * (j ? 4 : 7), 1);
    for (const k of [-1, 1]) {
      const x = s * (w / 2 - 9);
      const y = k * (h / 2 - 10);
      ctx.fillRect(x, y - 3, 1, 7);
      ctx.fillRect(x - 3, y, 7, 1);
    }
  }

  const longitude = (101 + 14 * Math.sin(time * .13)) * rad;
  const latitude = 24 * rad;
  const sinX = Math.sin(longitude), cosX = Math.cos(longitude);
  const sinY = Math.sin(latitude), cosY = Math.cos(latitude);
  function project([x, y, z]: Point): Point {
    const depth = x * sinX + z * cosX;
    return [r * (x * cosX - z * sinX), r * (depth * sinY - y * cosY), depth * cosY + y * sinY];
  }

  const orb = ctx.createRadialGradient(0, 0, r * .4, 0, 0, r);
  orb.addColorStop(0, '#0a171b');
  orb.addColorStop(.88, '#0e2126');
  orb.addColorStop(1, '#173337');
  ctx.fillStyle = orb;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, 2 * Math.PI);
  ctx.fill();
  ctx.strokeStyle = '#50888d';
  ctx.lineWidth = .75;
  ctx.stroke();
  ctx.beginPath();
  for (let line = -180; line < 180; line += 15) {
    let connected = false;
    for (let lat = -90; lat <= 90; lat += 5) {
      const [x, y, z] = project(sphere(line, lat));
      if (z > 0) {
        if (connected) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
      }
      connected = z > 0;
    }
  }
  for (let lat = -75; lat <= 75; lat += 15) {
    let connected = false;
    for (let lon = -180; lon <= 180; lon += 5) {
      const [x, y, z] = project(sphere(lon, lat));
      if (z > 0) {
        if (connected) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
      }
      connected = z > 0;
    }
  }
  ctx.strokeStyle = '#2e555b';
  ctx.lineWidth = .53;
  ctx.stroke();
  ctx.fillStyle = '#92d4d8';
  for (const point of land) {
    const [x, y, z] = project(point);
    if (z < .04) continue;
    const d = (r / 71) * (.68 + z * .72);
    ctx.fillRect(x - d / 2, y - d / 2, d, d);
  }

  ctx.beginPath();
  ctx.ellipse(0, 0, r * 1.33, r * .23, -.38, -.77, Math.PI + .77);
  ctx.strokeStyle = '#79c8ce91';
  ctx.lineWidth = 1;
  ctx.stroke();
  const [tx, ty] = project(sphere(139.69, 35.67));
  const wave = (time / 2.2) % 1;
  ctx.beginPath();
  ctx.arc(tx, ty, 5 + wave * 12, 0, 2 * Math.PI);
  ctx.strokeStyle = `rgba(89,255,247,${1 - wave})`;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(tx, ty, 3.1, 0, 2 * Math.PI);
  ctx.fillStyle = '#71fff9';
  ctx.shadowColor = '#20fffa';
  ctx.shadowBlur = 13;
  ctx.fill();
  ctx.shadowBlur = 0;
}

export function Globe({ seconds }: { seconds: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const time = useRef(seconds);
  useEffect(() => {
    const render = () => draw(ref.current!, time.current);
    const observer = new ResizeObserver(render);
    observer.observe(ref.current!);
    image.addEventListener('load', render);
    return () => {
      observer.disconnect();
      image.removeEventListener('load', render);
    };
  }, []);
  useEffect(() => {
    time.current = seconds;
    if (ref.current) draw(ref.current, seconds);
  }, [seconds]);
  return <canvas ref={ref} className="absolute inset-0 h-full w-full" aria-label="Globe tracking Tokyo, Japan" />;
}