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
and hold **GAS**. Hold **BRAKE + GAS** together for launch control, then let
go of **BRAKE**. The page defaults to the automatic gearbox; turn AUTO off to
use the gear buttons (or `X`/`Z`).

## How it fits together

| File | What |
|---|---|
| `../engine-core.hpp` | Sections 1–7 of the original single file: simulation, 72 engine descriptions, microphone/Mastering mixing, auto-driver. Pure C++17, no OS calls. |
| `main.cpp` | A small C ABI (`fo_render`, `fo_pedals`, …) over the core. Also compiles natively for testing. |
| `index.html` / `app.js` | Touch dashboard: pedals, gear buttons, RPM/speed/gear readouts. Renders on the main thread through a `ScriptProcessorNode` (deprecated but works everywhere, including mobile Safari) with a 48 kHz → device-rate resample. |
| `vendor/wasi-shim/` | [@bjorn3/browser_wasi_shim](https://github.com/bjorn3/browser_wasi_shim) (MIT/Apache-2.0, see the licence files there), the WASI preview1 host the reactor module needs. |
| `build-wasm.sh` | One command to produce `firing-order-core.wasm`. |

## Status / next steps

- [x] Engine core split out and verified byte-identical to the single-file build
- [x] Web host C++ API, proven by compiling and running it natively
- [x] Touch dashboard page
- [ ] Build the `.wasm` (needs wasi-sdk/Emscripten; CI can do this)
- [ ] Move rendering to an AudioWorklet (lower latency, frees the main thread)
- [ ] Race mode (`F` in the terminal version) for the web build
- [ ] Host it online and link from the main README
