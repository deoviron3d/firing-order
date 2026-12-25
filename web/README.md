# Firing Order in the browser

The same engine simulation as the terminal program (`../engine-core.hpp`),
compiled to WebAssembly and played through the Web Audio API, with big touch
pedals for phones. This is the v2.0 roadmap item in progress: the core split
and web host are done; the page needs the `.wasm` built on a machine with
wasi-sdk (or Emscripten).

## Build and run

```sh
# needs wasi-sdk clang++ (https://github.com/WebAssembly/wasi-sdk/releases)
WASI_SDK_PREFIX=/path/to/wasi-sdk ./web/build-wasm.sh
python3 -m http.server --directory web 8000
# then open http://localhost:8000/ (on a phone: same Wi-Fi, http://<your-ip>:8000/)
```

Tap **Start sound** (browsers require a gesture before audio), pick an engine,
and hold **GAS**. The instruments do not wait for the audio: the frame loop steps
the simulation whenever the audio graph is not running, so the needles sweep and
the shift lights climb as soon as the page has loaded. The engine list opens as a bottom sheet over the pedals, so it
never hides the dashboard: swipe its handle down, tap the dimmed area or press
**✕** to put it away, and use **‹ ›** in the header to step through cars without
opening it at all. Hold **BRAKE + GAS** together for launch control, then let
go of **BRAKE**. Every control works held down and with several fingers at
once — hold +/− to run through the gears. The **+ GEAR / − GEAR** buttons stay
pinned above the pedals while a race runs, so you can row through the gears
with three fingers on the pedals. The gearbox mode follows the car:
automatics, DCTs and sequentials start in AUTO; manuals start with AUTO off
so you row the gears yourself (toggle AUTO any time, or press `G`).

## How it fits together

| File | What |
|---|---|
| `../engine-core.hpp` | Sections 1–8: simulation, engine descriptions, microphone/Mastering mixing, auto-driver, and the traffic around you (cars, lanes, crashes, their engine sound). Pure C++17, no OS calls. |
| `main.cpp` | A small C ABI (`fo_render`, `fo_pedals`, …) over the core. Also compiles natively for testing. |
| `gauges.js` | The instrument cluster: two 270° analog dials (tach + speedo) drawn as SVG, the 15-LED shift-light strip that flashes at the limiter, and the numbered gear ladder. Plain maths and attribute writes, no library, no canvas — it stays crisp at any DPI. |
| `index.html` / `app.js` | Touch dashboard: instrument cluster, pedals with travel bars, gear buttons, engine picker as a bottom sheet. The screen is a fixed flex column — only the middle (toggles, hint) scrolls, so the readouts stay at the top and the pedals plus gear buttons stay under your thumbs on any phone height. Renders on the main thread through a `ScriptProcessorNode` (deprecated but works everywhere, including mobile Safari) with a 48 kHz → device-rate resample. |
| `vendor/wasi-shim/` | [@bjorn3/browser_wasi_shim](https://github.com/bjorn3/browser_wasi_shim) (MIT/Apache-2.0, see the licence files there), the WASI preview1 host the reactor module needs. |
| `build-wasm.sh` | One command to produce `firing-order-core.wasm`. |

## Status / next steps

- [x] Engine core split out and verified byte-identical to the single-file build
- [x] Web host C++ API, proven by compiling and running it natively
- [x] Touch dashboard page
- [x] Analog instrument cluster (twin dials, shift lights, gear ladder) that runs
  even before the audio device is open
- [x] Build the `.wasm` (wasi-sdk; the `wasm` GitHub workflow builds it,
  smoke-tests it under Node WASI, and uploads it as an artifact)
- [ ] Move rendering to an AudioWorklet (lower latency, frees the main thread;
  interim: 2048-sample ScriptProcessor blocks keep touch latency low)
- [x] Traffic around you (the `TRAFFIC` button): a road seen from above, the cars' engine sounds with Doppler, and crashes. The same model as the terminal's `Y` view.
- [ ] Race mode (`F` in the terminal version) for the web build
- [ ] Host it online and link from the main README
