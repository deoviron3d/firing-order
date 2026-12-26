type Brush = CanvasRenderingContext2D;

// Draw the streets, rooftops and highway once, then scroll this seamless tile
// behind the moving vehicles. All distances are in logical canvas pixels.
export function roadTile(width: number, road: number, scale: number, dpr: number) {
  const canvas = document.createElement('canvas');
  const height = Math.round(1152 * scale);
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const ctx = canvas.getContext('2d', { alpha: false })!;
  ctx.scale(dpr, dpr);
  ctx.fillStyle = '#071114';
  ctx.fillRect(0, 0, width, height);
  const left = Math.round((width - road) / 2);
  const right = width - left;

  for (const side of [0, 1]) {
    ctx.save();
    if (side) {
      ctx.translate(width, 0);
      ctx.scale(-1, 1);
    }
    const band = left / scale;
    ctx.scale(scale, height / 1152);
    cityBlocks(ctx, band, 63 + side * 241);
    guardRail(ctx, band);
    ctx.restore();
  }

  const pavement = ctx.createLinearGradient(left, 0, right, 0);
  pavement.addColorStop(0, '#10272b');
  pavement.addColorStop(.07, '#0a191d');
  pavement.addColorStop(.32, '#091519');
  pavement.addColorStop(.5, '#09161a');
  pavement.addColorStop(.68, '#091519');
  pavement.addColorStop(.93, '#0a191d');
  pavement.addColorStop(1, '#10272b');
  ctx.fillStyle = pavement;
  ctx.fillRect(left, 0, right - left, height);

  const lane = (right - left) / 5;
  ctx.fillStyle = 'rgba(96,193,197,.105)';
  for (let x = left + 5; x < right - 1; x += 8) {
    for (let y = 0; y < height; y += 8) ctx.fillRect(x, y, 1, 1);
  }
  for (let i = 1; i < 5; i++) {
    const x = Math.round(left + lane * i);
    ctx.fillStyle = '#34535b';
    const dash = height / 32;
    for (let j = 0; j < 32; j++) {
      ctx.fillRect(x - 1, Math.round((j + .24) * dash), 2, Math.round(.53 * dash));
    }
  }
  return { canvas, height };
}

function cityBlocks(ctx: Brush, width: number, seed: number) {
  const random = () => {
    seed = Math.imul(seed, 1664525) + 1013904223 | 0;
    return (seed >>> 0) / 4294967296;
  };
  const number = (min: number, max: number) => Math.round(min + random() * (max - min));
  const colors = ['#0e2126', '#0b1a1f', '#0e1e22', '#10252a', '#0d1e22'];
  function building(x: number, y: number, w: number, h: number) {
    if (Math.max(w, h) > number(42, 80)) {
      const wide = w > h;
      const split = Math.floor((wide ? w : h) * (.35 + random() * .3));
      const gap = number(3, 7);
      if (wide) {
        building(x, y, split - gap, h);
        building(x + split, y, w - split, h);
      } else {
        building(x, y, w, split - gap);
        building(x, y + split, w, h - split);
      }
      return;
    }
    if (random() < .09 || h < 7 || w < 7) return;
    ctx.fillStyle = colors[number(0, colors.length - 1)];
    ctx.fillRect(x, y, w, h);
    ctx.lineWidth = .8;
    ctx.strokeStyle = '#1a353b';
    ctx.strokeRect(x, y, w, h);
    if (random() < .5) {
      ctx.strokeStyle = '#21434a';
      ctx.strokeRect(x + 4, y + 4, w - 8, h - 8);
      ctx.fillStyle = '#09171a';
      ctx.fillRect(x + 5, y + 5, (w - 8) * .45, (h - 8) * .48);
    } else {
      ctx.fillStyle = '#1b3c41';
      for (let l = 5; l < h - 4; l += 5) ctx.fillRect(x + 4, y + l, w - 8, .8);
    }
    for (let p = 0; p < 4; ++p) {
      ctx.fillStyle = random() < .3 ? '#39747a' : '#22484d';
      ctx.fillRect(x + number(1, w - 3), y + number(1, h - 3), 1.6, 1.6);
    }
  }
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, width, 1152);
  ctx.clip();
  for (let column = 0; column < width + 120; column += 94) {
    const x = width - 30 - column;
    const blockWidth = number(74, 82);
    for (let row = -1; row < 9; row++) {
      const y = row * 144 + Math.round(column / 94 % 3) * 42;
      building(x - blockWidth, y + 6, blockWidth, 132);
      ctx.fillStyle = '#173239';
      ctx.fillRect(x - blockWidth - 6, y, blockWidth + 12, .8);
      ctx.fillRect(x + 5, y, .8, 144);
      for (let i = 0; i < 10; i++) {
        ctx.fillStyle = random() < .14 ? '#468388' : '#183038';
        ctx.fillRect(x + 8, y + i * 15, 1, number(2, 6));
      }
    }
  }
  for (const y of [200, 816]) {
    ctx.beginPath();
    ctx.moveTo(-1, y + 117);
    ctx.lineTo(width - 71, y + 46);
    ctx.lineTo(width - 71, y);
    ctx.lineTo(width, y - 71);
    ctx.strokeStyle = '#1a3940';
    ctx.lineWidth = 15;
    ctx.stroke();
    ctx.strokeStyle = '#09171a';
    ctx.lineWidth = 13;
    ctx.stroke();
    ctx.strokeStyle = '#21454a';
    ctx.setLineDash([8, 4]);
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.setLineDash([]);
  }
  const shade = ctx.createLinearGradient(0, 0, width, 0);
  shade.addColorStop(0, 'rgba(3,10,13,.42)');
  shade.addColorStop(.72, 'rgba(3,10,13,.09)');
  shade.addColorStop(1, 'rgba(3,10,13,.8)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, width, 1152);
  ctx.restore();
}

function guardRail(ctx: Brush, edge: number) {
  ctx.save();
  ctx.translate(edge, 0);
  ctx.fillStyle = '#0a181c';
  ctx.fillRect(-25, 0, 25, 1152);
  ctx.fillStyle = '#28494e';
  ctx.fillRect(-24, 0, 1, 1152);
  ctx.fillRect(-7, 0, 1, 1152);
  ctx.beginPath();
  for (let y = -12; y < 1164; y += 12) {
    ctx.moveTo(-21, y);
    ctx.lineTo(-10, y - 7);
  }
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#1d3b40';
  ctx.stroke();
  ctx.fillStyle = '#69989d';
  ctx.fillRect(-2, 0, 2, 1152);
  for (let y = 16; y < 1152; y += 96) {
    ctx.fillStyle = '#162e32';
    ctx.fillRect(-7, y, 5, 66);
    ctx.shadowBlur = 8;
    ctx.shadowColor = '#5af5fc';
    ctx.fillStyle = '#7de1e3';
    ctx.fillRect(-5, y, 2.5, 23);
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#519196';
    ctx.fillRect(-25, y + 14, 3, 8);
  }
  for (let y = 105; y < 1152; y += 288) {
    ctx.fillStyle = '#091417';
    ctx.fillRect(-64, y - 12, 31, 54);
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#204146';
    ctx.strokeRect(-64, y - 12, 31, 54);
    for (let i = 0; i < 3; i++) {
      const k = y + i * 10;
      ctx.fillStyle = ['#62a5aa', '#40777d', '#24464d'][i];
      ctx.beginPath();
      ctx.moveTo(-57, k + 6);
      ctx.lineTo(-48, k);
      ctx.lineTo(-39, k + 6);
      ctx.lineTo(-39, k + 10);
      ctx.lineTo(-48, k + 4);
      ctx.lineTo(-57, k + 10);
      ctx.fill();
    }
  }
  ctx.restore();
}