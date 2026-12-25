# Firing Order web audio

The button-only browser host uses the same 92-engine simulation as the terminal
(`../engine-core.hpp`). The main thread loads the WASM once for names/specs and
transfers a copy to the AudioWorklet; the worklet owns its own reactor instance.
The legacy C ABI remains available to headless hosts. The terminal is unchanged.

## Build and run

```sh
# needs wasi-sdk clang++ (https://github.com/WebAssembly/wasi-sdk/releases)
WASI_SDK_PREFIX=/path/to/wasi-sdk ./web/build-wasm.sh
python3 -m http.server --directory web 4173
# open http://localhost:4173 and tap Start sound
```

The output is `web/firing-order-core.wasm` (generated, ignored by Git). Serve
`web/` as the site root; use HTTPS outside localhost for AudioWorklet and wake
lock. The worklet graph has a ScriptProcessor fallback for older browsers.

## Audio graph

- The engine worklet renders player stereo, rival mono and independent intake,
  mechanical and blower layers. Intake whoosh, idle ticks, turbo spool/BOV and
  supercharger whine have separate gains in **AUDIO**.
- The player and optional texture share microphone EQ and one `ConvolverNode`.
  Garage, tunnel, underpass and open road are generated impulses; wet/dry is
  adjustable. Cabin is muffled/bass-heavy and gets less reverb; roadside gets
  more. The rival uses Web Audio `PannerNode` HRTF with distance/pass-by; the
  core retains Doppler and does not hard-pan it.
- A second worklet masters the combined player, rival, texture, reverb and race
  effects: gentle RMS compression, a 2 ms look-ahead limiter and slight
  saturation. It does not normalize engines to one loudness.
- Optional family textures are lazy/cached; see [samples/README.md](samples/README.md).
- **RECORD WAV** captures the mastered stereo output (up to 60 seconds).
  **DRIVE-BY WAV** renders a separate 10-second HRTF pass with Doppler and
  downloads stereo PCM; it does not disturb the live engine or race.

## Tests

```sh
node --experimental-wasi-unstable-preview1 web/smoke-test.mjs
node --experimental-wasi-unstable-preview1 web/audio-test.mjs
# optional real Chromium test (serve web/ first):
PUPPETEER_MODULE=/path/to/puppeteer-core CHROME_PATH=/path/to/chromium node web/browser-test.mjs
```

The Node audio test checks all 92 engine selections, split/rival rendering,
load timbre, lift-off/BOV, mastering, loop seams, WAV headers and all pack
sizes. The browser test checks real AudioWorklet/HRTF, one convolver, lazy
loading/cache, mid-load switching, a full race, real multitouch, WAV exports and
synth fallback. The native `./firing-order --test` remains separate.

## Size report

`node web/size-report.mjs` reports raw and gzip sizes for runtime files, the
manifest and each pack. To compare against the branch-base WASM, build that
revision separately and set `BASELINE_WASM=/path/to/old.wasm`. The report
excludes C++/build/test/docs; it counts browser runtime, WASM and optional media.

Measured against `e5a78e5e02cb5eab2cd8398ec211489462a842a9` (same compiler):

| Scope | Before | After | Added |
|---|---:|---:|---:|
| Browser runtime + WASM | 5,141,495 B | 5,199,095 B | 57,600 B |
| Manifest | — | 3,016 B | 3,016 B |
| Each selected family (6 loops) | — | 147,324 B | 147,324 B |
| All 8 optional families | — | 1,178,592 B | 1,178,592 B |
| Complete browser site | 5,141,495 B | 6,380,703 B | 1,239,208 B |
| Gzip, complete site | 1,037,619 B | 2,213,696 B | 1,176,077 B |

A first visit that selects one family is about **5,349,435 B raw** (+207,940 B
versus before); unselected families are not requested. The packs are procedural
textures, not field recordings; the manifest supports licensed replacements.
