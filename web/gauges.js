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
function dial(svg, uid, unit) {
  const scale = { max: 1, major: 1, redFrom: Infinity, fmt: (v) => String(Math.round(v)) };
  let needle = null, fill = null, bloom = null;

  function build() {
    const p = [`<defs>
      <radialGradient id="${uid}Face" cx="50%" cy="26%" r="82%">
        <stop offset="0" stop-color="#1b2530"/><stop offset=".45" stop-color="#111922"/>
        <stop offset=".8" stop-color="#0a0f16"/><stop offset="1" stop-color="#05080c"/>
      </radialGradient>
      <linearGradient id="${uid}Bezel" x1="0" y1="0" x2=".75" y2="1">
        <stop offset="0" stop-color="#6a7b93"/><stop offset=".28" stop-color="#2c3745"/>
        <stop offset=".62" stop-color="#161d26"/><stop offset="1" stop-color="#48586e"/>
      </linearGradient>
      <linearGradient id="${uid}Glass" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#cfe2ff" stop-opacity=".16"/><stop offset="1" stop-color="#cfe2ff" stop-opacity="0"/>
      </linearGradient>
      <radialGradient id="${uid}Hub" cx="36%" cy="28%" r="86%">
        <stop offset="0" stop-color="#7d8ba0"/><stop offset=".55" stop-color="#39434f"/><stop offset="1" stop-color="#12161c"/>
      </radialGradient>
      <linearGradient id="${uid}Needle" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#ffcf7a"/><stop offset=".45" stop-color="#ff8f2e"/><stop offset="1" stop-color="#e0561a"/>
      </linearGradient>
      <linearGradient id="${uid}Arc" gradientUnits="userSpaceOnUse" x1="16" y1="152" x2="184" y2="64">
        <stop offset="0" stop-color="#25c46a"/><stop offset=".42" stop-color="#a8dc3f"/>
        <stop offset=".7" stop-color="#ffb000"/><stop offset="1" stop-color="#ff3f36"/>
      </linearGradient>
    </defs>
    <!-- machined bezel: light from the upper left, shadow at the lower right -->
    <circle cx="${CX}" cy="${CY}" r="98" fill="url(#${uid}Bezel)"/>
    <circle cx="${CX}" cy="${CY}" r="94.5" fill="url(#${uid}Face)" stroke="#05080c" stroke-width="2.5"/>
    <circle cx="${CX}" cy="${CY}" r="90" fill="none" stroke="#ffffff" stroke-opacity=".05" stroke-width="1"/>
    <path d="${arcPath(88, -74, 74)}" fill="none" stroke="url(#${uid}Glass)" stroke-width="6" stroke-linecap="round" opacity=".7"/>
    <path d="${arcPath(R, A0, A1)}" fill="none" stroke="#161d26" stroke-width="9" stroke-linecap="round"/>`];

    // redline zone: a dim wedge on the track, a bright rule and a lit edge
    if (scale.redFrom < scale.max) {
      const a = angleFor(scale.redFrom / scale.max);
      p.push(`<path d="${arcPath(R, a, A1)}" fill="none" stroke="#ff3f36" stroke-opacity=".26" stroke-width="9"/>`);
      p.push(`<path d="${arcPath(91.5, a, A1)}" fill="none" stroke="#ff5a52" stroke-width="2.5"/>`);
      p.push(`<path d="${arcPath(80, a, A1)}" fill="none" stroke="#ff5a52" stroke-opacity=".5" stroke-width="1"/>`);
    }

    // the lit value: a wide soft bloom under a crisp arc, both revealed by one
    // dashoffset that update() writes each frame
    p.push(`<path d="${arcPath(R, A0, A1)}" fill="none" stroke="url(#${uid}Arc)" stroke-width="17"
             stroke-linecap="round" stroke-dasharray="${ARC_LEN.toFixed(2)}"
             stroke-dashoffset="${ARC_LEN.toFixed(2)}" opacity="0" data-role="bloom"/>`);
    p.push(`<path d="${arcPath(R, A0, A1)}" fill="none" stroke="url(#${uid}Arc)" stroke-width="8"
             stroke-linecap="round" stroke-dasharray="${ARC_LEN.toFixed(2)}"
             stroke-dashoffset="${ARC_LEN.toFixed(2)}" opacity="0" data-role="fill"/>`);

    // unit caption, printed on the face the way a real gauge does
    p.push(`<text x="${CX}" y="70" text-anchor="middle" font-size="7.5" font-weight="800" letter-spacing="1.5"
      fill="#6a7891">${unit}</text>`);

    // tick ring: majors carry a number, minors are short
    const minor = scale.major / 2;
    for (let v = 0; v <= scale.max * 1.0001; v += minor) {
      const a = angleFor(v / scale.max);
      const major = Math.abs(v / scale.major - Math.round(v / scale.major)) < 1e-6;
      const red = v >= scale.redFrom;
      const [x0, y0] = polar(79, a), [x1, y1] = polar(major ? 68 : 73.5, a);
      p.push(`<line x1="${x0.toFixed(2)}" y1="${y0.toFixed(2)}" x2="${x1.toFixed(2)}" y2="${y1.toFixed(2)}"
               stroke="${red ? '#ff5a52' : '#aab6c9'}" stroke-width="${major ? 2.6 : 1.2}" stroke-linecap="round"
               stroke-opacity="${red ? 1 : .75}"/>`);
      if (!major) continue;
      const [tx, ty] = polar(56, a);
      p.push(`<text x="${tx.toFixed(2)}" y="${(ty + 4).toFixed(2)}" text-anchor="middle" font-size="12"
               font-weight="800" fill="${red ? '#ff6a60' : '#dbe4f0'}">${scale.fmt(v)}</text>`);
    }

    // needle: tapered blade with a highlight ridge, short counterweight, then hub
    p.push(`<g data-role="needle">
      <path d="M${CX - 3.6} ${CY + 10} L${CX - 1.2} ${CY - 80} L${CX + 1.2} ${CY - 80} L${CX + 3.6} ${CY + 10} Z"
        fill="url(#${uid}Needle)" stroke="#40190a" stroke-width=".6"/>
      <path d="M${CX - .6} ${CY - 76} L${CX + .6} ${CY - 76} L${CX + 1.4} ${CY + 8} L${CX - 1.4} ${CY + 8} Z"
        fill="#ffe6b4" opacity=".55"/>
      <path d="M${CX - 2.6} ${CY + 10} L${CX + 2.6} ${CY + 10} L${CX + 1.7} ${CY + 17} L${CX - 1.7} ${CY + 17} Z"
        fill="#8f4a18"/>
    </g>
    <circle cx="${CX}" cy="${CY}" r="10.5" fill="#080b0f" opacity=".7"/>
    <circle cx="${CX}" cy="${CY}" r="9" fill="url(#${uid}Hub)" stroke="#414d5e" stroke-width="1.2"/>
    <circle cx="${CX}" cy="${CY}" r="2.6" fill="#0a0d12"/>`);

    svg.innerHTML = p.join('');
    needle = svg.querySelector('[data-role="needle"]');
    fill = svg.querySelector('[data-role="fill"]');
    bloom = svg.querySelector('[data-role="bloom"]');
    set(0);
  }

  function set(f) {
    f = clamp01(f);
    const off = (ARC_LEN * (1 - f)).toFixed(2);
    needle.setAttribute('transform', `rotate(${angleFor(f).toFixed(2)} ${CX} ${CY})`);
    fill.setAttribute('stroke-dashoffset', off);
    bloom.setAttribute('stroke-dashoffset', off);
    const vis = f > 0.004 ? '1' : '0';
    fill.setAttribute('opacity', vis);
    bloom.setAttribute('opacity', f > 0.004 ? '.22' : '0');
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

  const tach = dial(root.querySelector('#tach'), 'tach', 'RPM \u00d71000');
  const speedo = dial(root.querySelector('#speedD'), 'spd', 'KM/H');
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
