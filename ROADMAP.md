# Roadmap

What comes next, in order. This is a hobby project, so there are no dates.

## v1.2

- [x] Room for more than 20 engines on the dashboard
- [x] A 3.6 L flat-plane V8 in the style of the Ferrari 360 Challenge
- [x] Peak reading on the g-meter
- [x] A different colour for acceleration, so the g-meter stands out from the bars around it

## v2.0: play it in a browser

- [x] Split the simulation into `engine-core.hpp` (pure C++, no OS calls) and write the web host in `web/`
- [ ] Compile the simulation to WebAssembly (`web/build-wasm.sh`, needs wasi-sdk/Emscripten) and play its sound on a web page
- [x] A dashboard for the page, with pedals that work on a phone (in `web/`, waiting on the `.wasm` build)
- [ ] Put it online and link it from the README

## Later

- GPS mode: the engine follows the speed of a real car. Needs the browser version.
- One key that holds both pedals, so launch control works in every terminal.
- Engines loaded from a file, so adding one needs no compiler.

## Not planned

- An Android app. The browser version should work on phones, with far less upkeep.
