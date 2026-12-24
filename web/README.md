# Firing Order WebAssembly core

The same engine simulation as the terminal program (`../engine-core.hpp`),
compiled to a headless WebAssembly reactor. It exports a C ABI for selecting
engines, setting controls and rendering interleaved stereo float samples at
48 kHz. No browser UI is included.

## Build and test

```sh
# needs wasi-sdk clang++ (https://github.com/WebAssembly/wasi-sdk/releases)
WASI_SDK_PREFIX=/path/to/wasi-sdk ./web/build-wasm.sh
node --experimental-wasi-unstable-preview1 web/smoke-test.mjs
```

The output is `web/firing-order-core.wasm`. The smoke test loads it under
Node's WASI preview1, selects the Hellcat, and checks that it renders non-silent
audio and that the revs climb. The GitHub workflow builds and tests the same
module and uploads it as an artifact.

## Files

| File | What |
|---|---|
| `../engine-core.hpp` | Simulation, 92 engine descriptions, microphone mixing and auto-driver. Pure C++17, no OS calls. |
| `main.cpp` | C ABI (`fo_render`, `fo_pedals`, …) over the core. It also compiles natively. |
| `build-wasm.sh` | Builds `firing-order-core.wasm` with the exported C ABI. |
| `smoke-test.mjs` | Node WASI smoke test for the compiled module. |
