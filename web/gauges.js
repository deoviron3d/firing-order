// Firing Order — the instrument cluster.
//
// Two round analog dials (tachometer + speedometer), a strip of shift lights and
// a numbered gear ladder, drawn as plain SVG so they stay crisp at any screen
// size and need no libraries. app.js pushes telemetry in through update() once
// per animation frame; everything here is maths and attribute writes, no layout
// thrash: the needle rotates and the coloured arc is revealed with a dashoffset.
//
// Geometry lives in a 200×200 viewBox. Each dial is a 270° sweep starting at the
// lower left (-135° from 12 o'clock) and ending at the lower right, the way a
// real gauge does.

const D2R = Math.PI / 180;
const A0 = -135, A1 = 135;              // needle sweep, degrees from 12 o'clock
const CX = 100, CY = 100, R = 86;       // dial centre and arc radius
const ARC_LEN = R * (A1 - A0) * D2R;    // exact length of that sweep
const LED_N = 15;                       // shift lights

const polar = (r, deg) => [CX + r * Math.sin(deg * D2R), CY - r * Math.cos(deg * D2R)];
const clamp01 = (f) => (f < 0 ? 0 : f > 1 ? 1 : f);
const angleFor = (f) => A0 + (A1 - A0) * clamp01(f);

// A circular arc from angle `from` to angle `to`, drawn clockwise.
function arcPath(r, from, to) {
  const [x0, y0] = polar(r, from), [x1, y1] = polar(r, to);
  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 ${Math.abs(to - from) > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

// One round dial: black face, tick ring, redline zone, a gradient arc that
// tracks the value, and a tapered needle. setScale() rebuilds the face when the
// car changes; set() is the per-frame call.
function dial(svg, uid) {
  const scale = { max: 1, major: 1, redFrom: Infinity, fmt: (v) => String(Math.round(v)) };
  let needle = null, fill = null;

  function build() {
    const p = [`<defs>
      <radialGradient id="${uid}Face" cx="50%" cy="32%" r="76%">
        <stop offset="0" stop-color="#20242d"/><stop offset=".6" stop-color="#14171d"/><stop offset="1" stop-color="#0a0c10"/>
      </radialGradient>
      <radialGradient id="${uid}Hub" cx="38%" cy="30%" r="80%">
        <stop offset="0" stop-color="#5b6474"/><stop offset="1" stop-color="#1b1f27"/>
      </radialGradient>
      <linearGradient id="${uid}Arc" gradientUnits="userSpaceOnUse" x1="16" y1="152" x2="184" y2="64">
        <stop offset="0" stop-color="#2fae5f"/><stop offset=".45" stop-color="#8fd14f"/>
        <stop offset=".72" stop-color="#ffb000"/><stop offset="1" stop-color="#ff4040"/>
      </linearGradient>
    </defs>
    <circle cx="${CX}" cy="${CY}" r="97" fill="url(#${uid}Face)" stroke="#2b3140" stroke-width="1.5"/>
    <path d="${arcPath(92, -66, 66)}" fill="none" stroke="#ffffff" stroke-opacity=".07" stroke-width="3" stroke-linecap="round"/>
    <path d="${arcPath(R, A0, A1)}" fill="none" stroke="#242933" stroke-width="8" stroke-linecap="round"/>`];

    // redline zone: a dim wedge on the track plus a bright rule outside it
    if (scale.redFrom < scale.max) {
      const a = angleFor(scale.redFrom / scale.max);
      p.push(`<path d="${arcPath(R, a, A1)}" fill="none" stroke="#ff4040" stroke-opacity=".30" stroke-width="8"/>`);
      p.push(`<path d="${arcPath(93.5, a, A1)}" fill="none" stroke="#ff5a52" stroke-width="2.5"/>`);
    }

    p.push(`<path d="${arcPath(R, A0, A1)}" fill="none" stroke="url(#${uid}Arc)" stroke-width="8"
             stroke-linecap="round" stroke-dasharray="${ARC_LEN.toFixed(2)}"
             stroke-dashoffset="${ARC_LEN.toFixed(2)}" opacity="0" data-role="fill"/>`);

    // tick ring: majors carry a number, minors are short
    const minor = scale.major / 2;
    for (let v = 0; v <= scale.max * 1.0001; v += minor) {
      const a = angleFor(v / scale.max);
      const major = Math.abs(v / scale.major - Math.round(v / scale.major)) < 1e-6;
      const red = v >= scale.redFrom;
      const [x0, y0] = polar(R - 7, a), [x1, y1] = polar(R - (major ? 18 : 13), a);
      p.push(`<line x1="${x0.toFixed(2)}" y1="${y0.toFixed(2)}" x2="${x1.toFixed(2)}" y2="${y1.toFixed(2)}"
               stroke="${red ? '#ff5a52' : '#98a1b3'}" stroke-width="${major ? 2.4 : 1.3}" stroke-linecap="round"
               stroke-opacity="${red ? 1 : .8}"/>`);
      if (!major) continue;
      const [tx, ty] = polar(R - 31, a);
      p.push(`<text x="${tx.toFixed(2)}" y="${(ty + 4).toFixed(2)}" text-anchor="middle" font-size="11.5"
               font-weight="700" fill="${red ? '#ff6a60' : '#c9d0de'}">${scale.fmt(v)}</text>`);
    }

    // needle: tapered blade with a short counterweight tail, then the hub
    p.push(`<g data-role="needle">
      <path d="M${CX - 3.4} ${CY + 9} L${CX - 1.1} ${CY - 74} L${CX + 1.1} ${CY - 74} L${CX + 3.4} ${CY + 9} Z"
        fill="#ff8a3c" stroke="#3a1a06" stroke-width=".5"/>
      <path d="M${CX - 2.4} ${CY + 9} L${CX + 2.4} ${CY + 9} L${CX + 1.5} ${CY + 15} L${CX - 1.5} ${CY + 15} Z" fill="#a3541f"/>
    </g>
    <circle cx="${CX}" cy="${CY}" r="9" fill="url(#${uid}Hub)" stroke="#39404f" stroke-width="1.4"/>
    <circle cx="${CX}" cy="${CY}" r="2.4" fill="#0c0e12"/>`);

    svg.innerHTML = p.join('');
    needle = svg.querySelector('[data-role="needle"]');
    fill = svg.querySelector('[data-role="fill"]');
    set(0);
  }

  function set(f) {
    f = clamp01(f);
    needle.setAttribute('transform', `rotate(${angleFor(f).toFixed(2)} ${CX} ${CY})`);
    fill.setAttribute('stroke-dashoffset', (ARC_LEN * (1 - f)).toFixed(2));
    fill.setAttribute('opacity', f > 0.004 ? '1' : '0');
  }

  return { setScale(max, major, redFrom, fmt) { Object.assign(scale, { max, major, redFrom, fmt }); build(); }, set };
}

export function createCluster(root) {
  const ledRow = root.querySelector('#shiftlights');
  const gearOut = root.querySelector('#gear');
  const rpmOut = root.querySelector('#rpm');
  const kmhOut = root.querySelector('#speed');
  const ladder = root.querySelector('#ladder');
  const leds = [];
  for (let i = 0; i < LED_N; i++) {
    const b = document.createElement('i');
    const t = i / (LED_N - 1);
    b.style.setProperty('--c', t < 0.55 ? '#2fae5f' : t < 0.8 ? '#ffb000' : '#ff4040');
    ledRow.appendChild(b);
    leds.push(b);
  }

  const tach = dial(root.querySelector('#tach'), 'tach');
  const speedo = dial(root.querySelector('#speedD'), 'spd');
  let lit = -1, redline = 6500, gaugeMax = 7200, spMax = 300, cells = [];
  let lastDigits = -1e9, lastGear = -1;
  speedo.setScale(spMax, 50, Infinity, (v) => String(v));

  // Called whenever a different engine is loaded: the scales follow the car.
  function setEngine({ redline: rl, gears }) {
    redline = Math.max(1000, rl || 6500);
    gaugeMax = Math.ceil((redline * 1.12) / 1000) * 1000;
    tach.setScale(gaugeMax, 1000, redline, (v) => String(Math.round(v / 1000)));
    ladder.textContent = '';
    cells = [];
    for (let g = 0; g <= Math.max(1, gears || 6); g++) {
      const i = document.createElement('i');
      i.dataset.n = g === 0 ? 'N' : String(g);
      ladder.appendChild(i);
      cells.push(i);
    }
    lastGear = -1;
    setGear(0);
  }

  function setGear(g) {
    gearOut.textContent = g === 0 ? 'N' : String(g);
    for (let i = 0; i < cells.length; i++) cells[i].classList.toggle('on', i === g);
  }

  function update({ now, rpm, kmh, gear, limiter }) {
    tach.set(rpm / gaugeMax);
    if (kmh > spMax - 5) {                        // a quick car can outgrow the scale
      spMax = Math.ceil((kmh + 40) / 50) * 50;
      speedo.setScale(spMax, 50, Infinity, (v) => String(v));
    }
    speedo.set(kmh / spMax);

    // The needles sweep every frame; the numbers refresh about 8× a second and
    // only when they change, so they stay readable instead of flickering.
    if (now - lastDigits > 120) {
      lastDigits = now;
      const rt = String(Math.round(rpm / 10) * 10), st = String(Math.round(kmh));
      if (rpmOut.textContent !== rt) rpmOut.textContent = rt;
      if (kmhOut.textContent !== st) kmhOut.textContent = st;
    }
    if (gear !== lastGear) { lastGear = gear; setGear(gear); }   // a shift lights up at once

    const n = Math.round(clamp01(rpm / (redline * 0.985)) * LED_N);
    if (n !== lit) {
      for (let i = 0; i < LED_N; i++) leds[i].classList.toggle('on', i < n);
      lit = n;
    }
    root.classList.toggle('limiter', !!limiter);
    root.style.setProperty('--f', clamp01(rpm / gaugeMax).toFixed(3));
  }

  return { setEngine, update };
}
