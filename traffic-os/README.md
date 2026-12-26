# Traffic_OS

A continuous five-lane traffic simulation. The C++ engine controls the player,
three AI rivals, traffic, and passing maneuvers. React displays the instruments
and the road is drawn on a canvas. The globe uses a local Natural Earth land mask.

## Run

Use `npm ci` and `npm run dev` for development. `npm run build` produces a
standalone `dist/index.html` that includes the WebAssembly module and fonts.

The simulation opens on autopilot. Use the arrow keys, WASD, or the on-screen
controls to take over. Left/right change lanes; hold up/down to accelerate or
brake. The player holds the selected speed when you release the key. Press `T`
for autopilot, `Space` for pause/resume, `R` to reset, and `F` for fullscreen.

## Rebuild the engine

`src/traffic.wasm` is precompiled. After changing `engine/traffic.cpp`, set
`WASI_SDK_PATH` to the directory containing the WASI SDK (tested with version 24)
and run `sh engine/compile.sh`. The resulting module has no host imports. Run
`node engine/test.mjs` to check traffic and controls, then `npm run build` to
update the standalone HTML file.