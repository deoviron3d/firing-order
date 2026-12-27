// The highway screen: a top-down road in text, drawn from the engine core's traffic snapshot.
export const ROWS = 12, ROW_M = 8, AHEAD_M = 64;
const LANE = 8;   // characters per lane

export function drawRoad(s) {
  const rows = Array.from({ length: ROWS }, (_, r) => {
    const gap = r % 2 ? ':' : ' ';   // dashed lane lines
    return ['|', ' '.repeat(LANE), gap, ' '.repeat(LANE), gap, ' '.repeat(LANE), '|'].join('').split('');
  });
  const put = (lat, metres, text) => {
    const r = Math.round((AHEAD_M - metres) / ROW_M); if (r < 0 || r >= ROWS) return;
    const col = 1 + Math.round(lat * (LANE + 1)) + 1;
    for (let i = 0; i < text.length; i++) if (col + i > 0 && col + i < rows[r].length - 1) rows[r][col + i] = text[i];
  };
  for (const [, lat, metres, , acc, , , kind, flags] of s.cars) {
    const body = kind === 3 ? 'PO' : flags & 1 ? 'RR' : kind === 1 ? 'TT' : kind === 2 ? '>>' : '##';
    const left = flags & 4 ? '<' : ' ', right = flags & 8 ? '>' : flags & 16 ? '!' : acc < -3 ? '*' : ' ';
    put(lat, metres, `${left}[${body}]${right}`);
  }
  put(s.meLat, 0, ' /ME\\ ');
  return rows.map((r) => r.join('')).join('\n');
}

export function statusLine(s) {
  const [race, won, me, them, go, police, , fines] = s.status;
  if (s.flash > 0) return 'CRASH';
  if (police === 2) return 'POLICE: brake and stop';
  if (race === 1) return `RACE! GO in ${Math.ceil(go)}`;
  if (race === 2) return `RACE to 400 m: you ${Math.round(me)} · rival ${Math.round(them)}`;
  if (race === 3) return won === 1 ? 'YOU WON THE RACE' : won === 2 ? 'RIVAL WINS' : 'RACE CALLED OFF';
  if (police === 1) return 'POLICE closing in behind you';
  return fines ? `FINES ${fines}` : 'Pull out late and overtake to score';
}

export function scoreLine(s) { return `SCORE ${Math.round(s.score)} · x${s.combo + 1} · NEAR ${s.near} · CRASH ${s.crashes}`; }
