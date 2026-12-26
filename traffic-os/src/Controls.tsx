import { useEffect, useRef, useState } from 'react';
import {
  ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Keyboard, Maximize, Minimize,
  Pause, Play, RotateCcw, Settings, SlidersHorizontal, X,
} from 'lucide-react';
import { Heading } from './Instruments';
import type { Direction, Options, Readout } from './simulation';

interface ToolbarProps {
  paused: boolean;
  expanded: boolean;
  pause(): void;
  reset(): void;
  settings(): void;
  fullscreen(): void;
}

export function Toolbar({ paused, expanded, pause, reset, settings, fullscreen }: ToolbarProps) {
  return (
    <header className="toolbar flex items-center">
      <h1 className="brand flex items-center">
        <svg viewBox="0 0 46 28" fill="currentColor" aria-hidden="true">
          <path d="M13 1h8L8 27H0z" opacity=".42" />
          <path d="M25 1h8L20 27h-8z" opacity=".7" />
          <path d="M37 1h8L32 27h-8z" />
        </svg>
        TRAFFIC<span>_OS</span>
      </h1>
      <div className="prompt flex items-center whitespace-nowrap">
        <span>driver@linux</span>:~$&nbsp;./traffic<i aria-hidden="true" />
      </div>
      <div className="toolbar-actions ml-auto flex items-center">
        <div className={`state flex items-center ${paused ? 'paused' : ''}`} role="status">
          <i className="light-dot" /> <span>{paused ? 'Paused' : 'Running'}</span>
        </div>
        <button type="button" className="tool-btn pause" onClick={pause} aria-keyshortcuts="Space"
          aria-label={paused ? 'Resume' : 'Pause'} title={paused ? 'Resume (Space)' : 'Pause (Space)'}>
          {paused ? <Play fill="currentColor" /> : <Pause fill="currentColor" />}
          <span>{paused ? 'Resume' : 'Pause'}</span>
        </button>
        <button type="button" className="tool-btn" onClick={reset} title="Reset (R)" aria-label="Reset" aria-keyshortcuts="R">
          <RotateCcw /><span>Reset</span>
        </button>
        <span className="tool-separator" />
        <button type="button" className="tool-icon" onClick={settings} aria-label="Settings" title="Settings"><Settings /></button>
        <button type="button" className="tool-icon" onClick={fullscreen} aria-keyshortcuts="F" aria-label={expanded ? 'Exit fullscreen' : 'Fullscreen'}
          title={expanded ? 'Exit fullscreen (F)' : 'Fullscreen (F)'}>
          {expanded ? <Minimize /> : <Maximize />}
        </button>
      </div>
    </header>
  );
}

function Switch({ active }: { active: boolean }) {
  return <span className={`switch ${active ? 'on' : ''}`} aria-hidden="true"><i /></span>;
}

const arrows = { left: ArrowLeft, right: ArrowRight, up: ArrowUp, down: ArrowDown };
const descriptions = { left: 'Steer left', right: 'Steer right', up: 'Accelerate', down: 'Brake' };
type Drive = (key: Direction, pressed: boolean) => void;

function ArrowKey({ direction, data, drive }: { direction: Direction; data: Readout; drive: Drive }) {
  const Icon = arrows[direction];
  return (
    <button type="button" aria-label={descriptions[direction]} title={descriptions[direction]} disabled={data.paused}
      className={`keycap arrow-key ${data.keys[direction] ? 'pressed' : ''}`}
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drive(direction, true);
      }}
      onClick={event => {
        if (event.detail !== 0) return;
        drive(direction, true);
        drive(direction, false);
      }}
      onLostPointerCapture={() => drive(direction, false)}
      onContextMenu={event => event.preventDefault()}>
      <Icon strokeWidth={2.1} />
    </button>
  );
}

interface ControlProps {
  data: Readout;
  drive: Drive;
  pause(): void;
  toggleAuto(): void;
}

export function Controls({ data, drive, pause, toggleAuto }: ControlProps) {
  return (
    <section className="controls instrument">
      <Heading icon={Keyboard} title="Controls" />
      <div className="input-grid grid grow">
        <div className="input-row steer-row">
          <span>Steer</span>
          <div className="arrow-pair flex">
            <ArrowKey data={data} direction="left" drive={drive} />
            <ArrowKey data={data} direction="right" drive={drive} />
          </div>
        </div>
        <div className="input-row accel-row">
          <span>Accelerate</span><ArrowKey data={data} direction="up" drive={drive} />
        </div>
        <div className="input-row brake-row">
          <span>Brake</span><ArrowKey data={data} direction="down" drive={drive} />
        </div>
        <div className="input-row pause-row">
          <span>{data.paused ? 'Resume' : 'Pause'}</span>
          <button type="button" className="keycap space-key" onClick={pause}>Space</button>
        </div>
        <button type="button" className="input-row auto-row" role="switch" aria-checked={data.autopilot} aria-label="Autopilot" aria-keyshortcuts="T"
          title="Toggle autopilot (T)" onClick={toggleAuto}>
          <span>Autopilot</span>
          <span className="auto-value flex items-center">{data.autopilot ? 'ON' : 'OFF'}<Switch active={data.autopilot} /></span>
        </button>
      </div>
    </section>
  );
}

const visuals = { trails: 'Motion trails', labels: 'Driver labels', scanlines: 'CRT scanlines' };

export function SettingsWindow({ current, close }: { current: Options; close: (options?: Options) => void }) {
  const [options, setOptions] = useState(current);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  const reset = current.density !== options.density;
  return (
    <dialog className="settings-dialog" aria-labelledby="settings-title" ref={dialog}
      onCancel={() => close()}
      onClick={e => { if (e.target === e.currentTarget) close(); }}>
      <form onSubmit={e => { e.preventDefault(); close(options); }}>
        <div className="settings-title flex items-center">
          <SlidersHorizontal size={18} />
          <h2 id="settings-title">Settings</h2>
          <button className="tool-icon ml-auto" type="button" aria-label="Close settings" onClick={() => close()}><X /></button>
        </div>
        <fieldset>
          <legend>Traffic density</legend>
          <div className="density-options flex">
            {['Light', 'Normal', 'Heavy'].map((label, density) => (
              <button type="button" key={label} aria-pressed={options.density === density}
                onClick={() => setOptions({ ...options, density })}>{label}</button>
            ))}
          </div>
        </fieldset>
        {(Object.keys(visuals) as (keyof typeof visuals)[]).map(key => (
          <button key={key} type="button" className="setting-row flex w-full items-center justify-between"
            role="switch" aria-checked={options[key]} onClick={() => setOptions({ ...options, [key]: !options[key] })}>
            {visuals[key]}<Switch active={options[key]} />
          </button>
        ))}
        <div className="settings-actions flex justify-end">
          <button className="tool-btn" type="button" onClick={() => close()}>Cancel</button>
          <button className="tool-btn apply" type="submit">{reset ? 'Apply & reset' : 'Apply'}</button>
        </div>
      </form>
    </dialog>
  );
}