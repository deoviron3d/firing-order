import { useCallback, useEffect, useRef, useState } from 'react';
import { Controls, SettingsWindow, Toolbar } from './Controls';
import { Highway } from './Highway';
import { EventLog, Leaderboard, Location, SpeedChart, StatusBar, Telemetry } from './Instruments';
import { Simulation, type Direction, type Options } from './simulation';

const directions: Record<string, Direction> = {
  ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down',
  KeyA: 'left', KeyD: 'right', KeyW: 'up', KeyS: 'down',
};

function TrafficTerminal({ simulation }: { simulation: Simulation }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [hud, setHud] = useState(() => simulation.read());
  const [fps, setFps] = useState(60);
  const [expanded, setExpanded] = useState(false);
  const [theatre, setTheatre] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const sync = useCallback(() => setHud(simulation.read()), [simulation]);
  const drive = useCallback((key: Direction, pressed: boolean) => {
    if (pressed) simulation.press(key);
    else simulation.keys[key] = false;
    sync();
  }, [simulation, sync]);
  const pause = useCallback(() => { simulation.pause(); sync(); }, [simulation, sync]);
  const reset = useCallback(() => { simulation.reset(); sync(); }, [simulation, sync]);
  const toggleAuto = useCallback(() => {
    simulation.setAutopilot(!simulation.autopilot);
    sync();
  }, [simulation, sync]);

  function settings() {
    simulation.clearKeys();
    simulation.menuOpen = true;
    setSettingsOpen(true);
  }

  function closeSettings(options?: Options) {
    if (options) simulation.configure(options);
    simulation.menuOpen = false;
    setSettingsOpen(false);
    sync();
  }

  const fullscreen = useCallback(async () => {
    if (theatre) {
      setTheatre(false);
      return;
    }
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (document.fullscreenEnabled) await document.documentElement.requestFullscreen();
      else setTheatre(true);
    } catch {
      // Embedded previews can disallow browser fullscreen. Expand in-place instead.
      setTheatre(true);
    }
  }, [theatre]);

  useEffect(() => {
    const highway = new Highway(canvas.current!, simulation);
    let animation = 0;
    let lastFrame = performance.now();
    let frames = 0;
    let lastSample = lastFrame;
    let lastRead = lastFrame;
    let remainder = 0;
    let frozen = false;
    let displayed = simulation.options;

    const render = (now: number) => {
      // Fixed physics steps keep traffic speeds independent of refresh rate.
      const delta = Math.max(0, Math.min((now - lastFrame) / 1000, .2));
      lastFrame = now;
      if (!simulation.stopped) {
        remainder += delta;
        while (remainder >= 1 / 60) {
          simulation.step();
          remainder -= 1 / 60;
        }
        if (now - lastRead >= 90) {
          sync();
          lastRead = now;
        }
      }
      if (!frozen || !simulation.stopped || displayed !== simulation.options) highway.draw();
      displayed = simulation.options;
      frozen = simulation.stopped;
      frames++;
      if (now - lastSample >= 1000) {
        setFps(Math.round(frames * 1000 / (now - lastSample)));
        frames = 0;
        lastSample = now;
      }
      animation = requestAnimationFrame(render);
    };
    function onVisibility() {
      lastFrame = lastSample = performance.now();
      frames = 0;
    }
    document.addEventListener('visibilitychange', onVisibility);
    animation = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(animation);
      document.removeEventListener('visibilitychange', onVisibility);
      highway.destroy();
    };
  }, [simulation, sync]);

  useEffect(() => {
    const onFullscreen = () => setExpanded(Boolean(document.fullscreenElement));
    function onKeyDown(e: KeyboardEvent) {
      if (simulation.menuOpen || e.altKey || e.ctrlKey || e.metaKey) return;
      const key = e.code;
      const direction = directions[key];
      if (direction || key === 'Space') e.preventDefault();
      if (e.repeat) return;
      if (direction) drive(direction, true);
      else if (key === 'Space') pause();
      else if (key === 'KeyR') reset();
      else if (key === 'KeyT') toggleAuto();
      else if (key === 'KeyF') void fullscreen();
      else if (key === 'Escape') setTheatre(false);
    }
    function onKeyUp(e: KeyboardEvent) {
      if (directions[e.code]) drive(directions[e.code], false);
    }
    const release = () => { simulation.clearKeys(); sync(); };
    document.addEventListener('fullscreenchange', onFullscreen);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', release);
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreen);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', release);
    };
  }, [drive, fullscreen, pause, reset, simulation, sync, toggleAuto]);

  return (
    <div className={`app ${hud.options.scanlines ? 'scanlines' : ''} ${theatre ? 'theatre' : ''}`}>
      <Toolbar paused={hud.paused} expanded={expanded || theatre} pause={pause} reset={reset} settings={settings} fullscreen={fullscreen} />
      <main className="workspace">
        <div className="road-frame">
          <canvas ref={canvas} aria-label="Live overhead traffic race. Your dot is cyan. Steer with the arrow keys or watch on autopilot." />
          <i className="corner tl" /><i className="corner tr" /><i className="corner bl" /><i className="corner br" />
        </div>
        <Telemetry data={hud} />
        <SpeedChart values={hud.trace} />
        <EventLog entries={hud.entries} />
        <Location seconds={hud.seconds} />
        <Leaderboard standings={hud.standings} />
        <Controls data={hud} drive={drive} pause={pause} toggleAuto={toggleAuto} />
      </main>
      <StatusBar fps={fps} />
      {settingsOpen && <SettingsWindow current={hud.options} close={closeSettings} />}
    </div>
  );
}

export default function App() {
  const [simulation, setSimulation] = useState<Simulation>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let mounted = true;
    Simulation.create().then(engine => {
      if (mounted) setSimulation(engine);
    }).catch(() => { if (mounted) setFailed(true); });
    return () => { mounted = false; };
  }, []);
  if (failed) return <p className="p-6">Traffic engine unavailable. Enable WebAssembly and reload.</p>;
  if (!simulation) return <div className="min-h-dvh" aria-busy="true" />;
  return <TrafficTerminal simulation={simulation} />;
}