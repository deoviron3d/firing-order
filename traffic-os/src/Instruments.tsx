import { memo, useEffect, useId, useState } from 'react';
import { Activity, Cpu, Flag, Gauge, Globe2, MapPin, Terminal, type LucideIcon } from 'lucide-react';
import { Globe } from './Globe';
import { drivers, pad, shortTime, type LogEntry, type Readout } from './simulation';

export function Heading({ icon: Icon, title }: { icon: LucideIcon; title: string }) {
  return (
    <h2 className="instrument-heading flex items-center">
      <Icon aria-hidden="true" strokeWidth={1.7} />
      {title}
      <span className="heading-rule grow" />
    </h2>
  );
}

export function Telemetry({ data }: { data: Readout }) {
  const { speed, km, passes, seconds } = data;
  const digits = String(speed).padStart(3, '0');
  return (
    <section className="telemetry instrument" aria-label="Player telemetry">
      <Heading icon={Gauge} title="Telemetry" />
      <div className="speed flex items-baseline" aria-label={`${speed} kilometres per hour`}>
        <div className="speed-value flex" aria-hidden="true">
          {digits.split('').map((d, i) => (
            <span className={i < 3 - String(speed).length ? 'zero' : ''} key={i}>{d}</span>
          ))}
        </div>
        <span className="speed-unit">KM/H</span>
      </div>
      <div className="speed-meter" aria-hidden="true">
        <div className="meter-bars flex">
          {Array.from({ length: 40 }, (_, i) => <i key={i} className={i < Math.round(speed / 6) ? 'lit' : ''} />)}
        </div>
        <div className="meter-scale flex justify-between">
          {[0, 60, 120, 180, 240].map(n => <span key={n}>{n}</span>)}
        </div>
      </div>
      <dl className="metrics grid grow">
        <div><dt>Distance</dt><dd>{km} <span>km</span></dd></div>
        <div><dt>Overtakes</dt><dd>{String(passes).padStart(3, '0')}</dd></div>
        <div><dt>Run time</dt><dd>{pad(seconds / 3600)}:{shortTime(seconds % 3600)}</dd></div>
      </dl>
    </section>
  );
}

export function SpeedChart({ values }: { values: number[] }) {
  const fillId = useId();
  const x0 = 300 - 2 * (values.length - 1);
  const coords = values.map((v, i) => `${x0 + 2 * i},${(120 - v / 2).toFixed(1)}`).join(' ');
  return (
    <section className="chart instrument" aria-label="Speed history for the past 30 seconds">
      <Heading icon={Activity} title="Speed trace" />
      <div className="chart-body relative grow">
        {[240, 160, 80, 0].map((v, i) => (
          <span key={v} className="axis-y absolute" style={{ top: `${i / 3 * 100}%` }}>{v}</span>
        ))}
        <svg viewBox="0 0 300 120" preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
          <defs>
            <linearGradient id={fillId} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="#50f4ed" stopOpacity=".23" />
              <stop offset="100%" stopColor="#50f4ed" stopOpacity=".014" />
            </linearGradient>
          </defs>
          <g className="grid-lines" fill="none">
            <path d="M0 0H300M0 40H300M0 80H300M0 120H300" />
            <path d="M0 0V120 M50 0V120 M100 0V120 M150 0V120 M200 0V120 M250 0V120 M300 0V120" />
            <path strokeDasharray="2,5" d="M0 20H300M0 60H300M0 100H300" />
          </g>
          <polygon points={`${x0},120 ${coords} 300,120`} fill={`url(#${fillId})`} />
          <polyline points={coords} fill="none" stroke="#5feeea" strokeWidth="1.6" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
        </svg>
        <i className="graph-end absolute" style={{ top: `${100 - values[values.length - 1] / 2.4}%` }} />
        <div className="axis-x absolute flex w-full justify-between">
          <span>-30s</span><span>-15s</span><span>NOW</span>
        </div>
      </div>
    </section>
  );
}

export const EventLog = memo(function EventLog({ entries }: { entries: LogEntry[] }) {
  return (
    <section className="events instrument">
      <Heading icon={Terminal} title="Event log" />
      <ol className="log-scroll flex grow flex-col-reverse overflow-y-auto" aria-label="Recent events" tabIndex={0}>
        {entries.slice().reverse().map(entry => {
          const driver = entry.driver === undefined ? null : drivers[entry.driver];
          const [before, after] = driver ? entry.text.split(driver.name) : [entry.text, ''];
          return (
            <li key={entry.id} className="log-entry whitespace-nowrap">
              <time>[{entry.time}]</time>{before}
              {driver && <span style={{ color: driver.color }}>{driver.name}</span>}{after}
            </li>
          );
        })}
      </ol>
    </section>
  );
});

export function Location({ seconds }: { seconds: number }) {
  return (
    <section className="location instrument">
      <Heading icon={Globe2} title="World view" />
      <div className="globe relative min-h-0 grow">
        <Globe seconds={seconds} />
      </div>
      <div className="place-name flex items-center justify-center"><MapPin size={14} /> Tokyo, Japan</div>
      <div className="coordinates text-center">35.6762&deg; N &nbsp;139.6503&deg; E</div>
    </section>
  );
}

export function Leaderboard({ standings }: { standings: Readout['standings'] }) {
  return (
    <section className="ranking instrument" aria-label="Race standings">
      <Heading icon={Flag} title="Leaderboard" />
      <div className="rank-row rank-labels"><span>Pos</span><span>Driver</span><span>KM/H</span></div>
      <ol className="relative grow">
        {standings.map((driver, pos) => (
          <li key={driver.name} className={`rank-row driver absolute w-full ${driver.index === 0 ? 'me' : ''}`}
            style={{ transform: `translateY(${pos * 100}%)` }}>
            <span className="driver-number">{pad(pos + 1)}</span>
            <span className="driver-name flex items-center">
              <i className="light-dot" style={{ color: driver.color }} />{driver.name}
            </span>
            <span>{driver.speed}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function LocalClock() {
  const [date, setDate] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setDate(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <time className="system-clock flex items-center">
      <span className="date uppercase">{date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}</span>
      <b>{pad(date.getHours())}:{pad(date.getMinutes())}:{pad(date.getSeconds())}</b>
    </time>
  );
}

export const StatusBar = memo(function StatusBar({ fps }: { fps: number }) {
  return (
    <footer className="statusbar grid items-center uppercase">
      <div className="system-info flex items-center">
        <Cpu size={15} strokeWidth={1.7} />C++ engine <span className="fps">{fps} FPS</span>
      </div>
      <div className="legend flex items-center justify-center">
        <span><i className="light-dot" style={{ color: drivers[0].color }} />Player</span>
        <span>
          <span className="multiple-dots flex">{drivers.slice(1).map(d => <i key={d.name} style={{ color: d.color }} />)}</span>
          Racers
        </span>
        <span><i className="light-dot" style={{ color: '#aac8d0' }} />Traffic</span>
      </div>
      <LocalClock />
    </footer>
  );
});