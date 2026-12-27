# Firing Order web audio

The button-only browser host uses the same 245-engine simulation as the terminal
(`../engine-core.hpp`). The main thread loads the WASM once for names/specs and
transfers a copy to the AudioWorklet; the worklet owns its own reactor instance.
The legacy C ABI remains available to headless hosts. The original terminal controls and 114 engine IDs are unchanged.

## Build and run

```sh
# needs wasi-sdk clang++ (https://github.com/WebAssembly/wasi-sdk/releases)
WASI_SDK_PREFIX=/path/to/wasi-sdk ./web/build-wasm.sh
python3 web/server.py --host 0.0.0.0 --port 4173
# open http://localhost:4173 and tap Start sound
```

The build emits `firing-order-core.wasm` (scalar fallback),
`firing-order-core-simd.wasm` (preferred when supported) and `street-dsp.wasm`
(optional shared-memory layer workers); all are generated and ignored by Git.
Serve `web/` as the site root; use HTTPS outside localhost for AudioWorklet and
wake lock. `server.py` sends COOP/COEP for shared-memory threads. If a host or
embedded preview is not cross-origin isolated, the same layers run in the
worklet without threads. Older browsers retain the ScriptProcessor fallback.

## Audio graph

- The engine worklet renders player stereo, rival mono and independent intake,
  mechanical and blower layers. Open **AUDIO → LAYERS** for intake whoosh, idle
  ticks, turbo spool/BOV, supercharger whine and rival volume. The rival starts
  at 150% and can be cycled up to 200% or muted.
- The player uses microphone EQ and one `ConvolverNode`. Garage, tunnel,
  underpass and open road are generated impulses; wet/dry is adjustable.
  Cabin is muffled/bass-heavy and gets less reverb; roadside gets more. The
  rival uses Web Audio `PannerNode` HRTF with distance/pass-by; the core retains
  Doppler and does not hard-pan it.
- A second worklet masters the combined player, rival, reverb and race effects:
  gentle RMS compression, a 2 ms look-ahead limiter and slight saturation. It
  does not normalize engines to one loudness.
- The player and rival are synth-only at full strength. No recorded audio is
  shipped or loaded; the app also does not fetch the manifest or archived
  procedural textures documented in [samples/README.md](samples/README.md).
  Cache Storage holds generated stereo impulses and the selected core; a service
  worker caches the shell for offline reload after the first visit.
- The live worklet uses 128-frame output and 64-frame core blocks by default;
  it switches to 128-frame core blocks if CPU pressure persists. Per-engine
  exhaust pulse tables and cylinder firing phases are precomputed at selection;
  SIMD sums cylinder lanes. Dedicated workers use shared memory and atomics for
  road, wind, cabin rattles and independent per-cylinder textures when isolated.
  Tick, intake and cylinder texture fade down under CPU pressure; the engine
  and limiter stay live. The fallback uses 256-frame ScriptProcessor blocks.
- Only nonlinear crackle and master saturation use 2× processing with a
  decimation filter. Clean layers stay at 48 kHz; the physical engine retains
  its existing 2× simulation rate.
- **RECORD WAV** captures the mastered stereo output (up to 60 seconds).
  **DRIVE-BY WAV** renders a separate 10-second HRTF pass with Doppler,
  distance gain and air absorption and downloads stereo PCM; it does not
  disturb the live engine or race.

## Street controls

- **HIGHWAY** drives in the same traffic as the terminal: a text road, a ◀ and ▶
  lane button, score, races and police. Closing it stops the traffic.
- **TWO-STEP** is a mobile toggle: arm it, hold BRAKE + GAS in first gear,
  then release BRAKE. **ANTI-LAG** beside it bangs down to the launch RPM and
  holds boost for 2.5 s after you lift (petrol turbo cars). **EXHAUST KIT** swaps the car's own
  exhaust for the setup named beside it (cat-back, chambered, N1 can, X-pipe,
  straight pipe or open headers) and puts the original back when switched off; it
  always starts off. The pipes are re-laid in the simulation and sized to the
  engine; turbo cars keep the turbine. **STREET** exposes launch RPM, transbrake (autos), gear
  boost, rolling ALS, brake boost, tires, surface and nitrous.
- The dashboard shift light flashes red near the shift point; reduced-motion
  preferences keep it steadily lit instead.
- **RACE** adds pre-stage/stage beams, a red-light foul, 1/8, 1/4 and 1/2 mile
  digs plus 1000 m, 60/330/660/1000 ft splits, trap speed, 40/60 mph rolls with three honks,
  0–60 mph, 60–130 mph and 100–200 km/h head-to-head timers, and burnout.
  Speed timers track each car independently and show live progress. **RIVAL**
  opens the picker to call out a specific car; **RANDOM RIVAL** returns to the
  pool. Rematch keeps the rival; **NEW RIVAL** advances a 12-car callout ladder.
  Finish controls deploy the chute and apply shutdown braking.
- The picker has a **STREET BUILDS** tab: 231 variants (70 legacy, 131 stock and 30 tuned/custom), including Supra 2JZ,
  R32/R33/R34/R35/Alpha GT-R, K Civic, FD 13B/20B, Evo/STI, Foxbody LS,
  Hellcat/Demon/Trackhawk, Corvette/Camaro, BMW/Audi, K swaps, turbo S2000,
  240SX/Silvia/180SX, 300ZX/350Z, DSM, UGR V10s, Porsche, GT500/Cobra,
  C8, GR Yaris, diesel, Aussie Barra/Commodore and Ace’s sleeper J-series
  TL/Accord. Search and JDM/US/Euro/Sleeper/Diesel/Aus filters work in the
  picker; build cards show class and driven wheels. The 114 original engines
  and their numbers are unchanged. The dashboard shows engine/firing order,
  gearbox and gear/final ratios plus stock power/torque and the modeled boost
  multiplier when applicable. The optional `fo_curve(i, field)` ABI returns
  RPM (`0`), stock Nm (`1`) or modeled Nm (`2`); `fo_spec_info(27)` is the
  multiplier, and `fo_final_ratio(gear)` reports gear-specific final drives.
- Tire heat changes cold/hot grip and smoke; no-prep and wet surfaces add
  sideways wheelspin and lift-to-save. Asphalt, concrete and wet tire sound
  differ; corner scrub is available. Window-down buffeting and RPM-specific
  rattles are cabin only. Idle/limiter haptics use actual combustion events
  where the browser supports vibration; if iPhone Safari exposes no vibration
  API, it falls back silently.
- The core retains cylinder deactivation, uneven firing, lope, crank/catch/flare
  and hard/soft/spark limiters. **MISFIRE** adds occasional skipped combustion;
  driveline lash and gear whine are mechanical layers. Overrun backfire uses
  recent load history. Builds have individual pipe geometry, throttle curves
  and rev hang; flywheel inertia is reported in **STREET**.

## Garage

- `☆ FAVE` marks the current car; `★` in the picker shows favourites only.
- `RANDOM CAR` picks from the list on screen, including the search, category or favourites.
- `SHARE CAR` makes a link that opens the page on that car.
- `REV SHOW` holds the clutch and blips to the limiter. Any pedal takes over.
- The last car, volume, traction, crackle, valve and audio settings come back on the next visit.
- Races show the best time for that car, mode and distance.

Everything is kept in this browser's local storage (`garage.js`).

## Tune page

**TUNE** exposes live engine geometry/compression/cams, idle/lope, flywheel, throttle and rev hang; boost/turbo size/pulley/intercooler, ALS, two-step, launch boost and nitrous; AFR/timing/fuel/limiter/crackle/exhaust/intake; ratios/final, shift/clutch/stall/launch/auto points; chassis tires/grip/mass/distribution/drag/suspension/squat/wheelspin; and microphone/reverb/rival. Presets are Stock, Street, Track, Drag, Drift, Sleeper and Max Effort. Reset restores the selected car’s baseline; Save/Load uses local storage per car/build, and Share/Import transfers a portable `FO1-` code. The ASCII dyno displays torque, horsepower, peaks, current output and estimated 0–60/quarter; it is an estimate, not a measured race result. The native ABI also exposes `fo_tune_set(k,v)`, `fo_tune_get(k)` and `fo_ai_tune_set(k,v)`.

## Tests

```sh
node --experimental-wasi-unstable-preview1 web/smoke-test.mjs
node --experimental-wasi-unstable-preview1 web/audio-test.mjs
node --experimental-wasi-unstable-preview1 web/street-test.mjs
node --experimental-wasi-unstable-preview1 web/highway-test.mjs
node --experimental-wasi-unstable-preview1 web/audit-test.mjs
node web/garage-test.mjs
node --experimental-wasi-unstable-preview1 web/perf-test.mjs
# optional real Chromium tests (serve web/ first):
PUPPETEER_MODULE=/path/to/puppeteer-core CHROME_PATH=/path/to/chromium node web/browser-test.mjs
PUPPETEER_MODULE=/path/to/puppeteer-core CHROME_PATH=/path/to/chromium node web/street-browser-test.mjs
PUPPETEER_MODULE=/path/to/puppeteer-core CHROME_PATH=/path/to/chromium node web/mobile-browser-test.mjs
PUPPETEER_MODULE=/path/to/puppeteer-core CHROME_PATH=/path/to/chromium node web/garage-browser-test.mjs
```

The Node audio test checks all 245 engine selections, the 70 legacy build base
mappings, split/rival rendering, engine components, load timbre, lift-off/BOV,
mastering, WAV headers, and the generated archive. The browser test checks real
AudioWorklet/HRTF, one convolver, synth-only engine switching, a full race,
real multitouch, WAV exports and absence of sample requests. The street tests cover build metadata and exhausts, two-step, burnout, staging
and fouls, launch, roll honks, independent speed timers, brake/rolling ALS,
nitrous, splits, rematch and threaded layers; the street browser test also
checks search/categories, rival selection, live progress, offline reload,
cylinder worker hits and haptic API calls. The audit test checks scalar/SIMD parity,
cycles, pipe geometry, misfire, limiters, starter/flare, load history, budget,
road and cabin layers, drive-by curves and PWA assets. The mobile browser test
checks iPhone 15 portrait/Safari chrome and landscape, fixed pedals, scrollable
panels, picker, real multitouch and a two-channel audio fallback. It emulates
iOS in Chromium; physical Safari and haptic hardware are not tested. The native
`./firing-order --test` remains separate.

## Size report

`node web/size-report.mjs` reports raw and gzip sizes for runtime files and
archived procedural textures separately. To compare against the branch-base
WASM, build that revision separately and set `BASELINE_WASM=/path/to/old.wasm`.
The report excludes C++/build/test/docs; it counts browser runtime, WASM and the
unused procedural archive, not recorded audio.

Measured against `e5a78e5e02cb5eab2cd8398ec211489462a842a9` (same compiler):

| Scope | Before | After | Added |
|---|---:|---:|---:|
| Browser runtime + WASM | 5,141,495 B | 5,199,095 B | 57,600 B |
| Manifest | — | 3,016 B | 3,016 B |
| Each selected family (6 loops) | — | 147,324 B | 147,324 B |
| All 8 optional families | — | 1,178,592 B | 1,178,592 B |
| Complete browser site | 5,141,495 B | 6,380,703 B | 1,239,208 B |
| Gzip, complete site | 1,037,619 B | 2,213,696 B | 1,176,077 B |

That historical first-visit measurement selected one procedural family; the
old table is retained for comparison only. The current app fetches no media.
The remaining archive is listed separately:

| Archived media | Raw | Gzip |
|---|---:|---:|
| Manifest (procedural families only) | 3,063 B | 526 B |
| 48 legacy procedural loops | 1,178,592 B | 1,154,594 B |

Neither player nor rival fetches these files. No real recordings are shipped.

Expansion measured against `80de3ae` (same compiler, `FO_BASE=80de3ae` and
`BASELINE_WASM` set to that revision’s generated core):

| Scope | Before | After | Added |
|---|---:|---:|---:|
| Browser runtime + SIMD core | 5,199,095 B | 5,252,446 B | 53,351 B |
| With optional threaded layer module | 5,199,095 B | 5,258,159 B | 59,064 B |
| Gzip, runtime + threads | 1,058,585 B | 1,086,351 B | 27,766 B |
| Optional texture, each family | 147,324 B | 147,324 B | 0 B |

The scalar fallback is not downloaded by SIMD browsers; the threaded module is
only fetched when cross-origin isolation is available. The 64-frame default
core block is 1.33 ms at 48 kHz; adaptive 128-frame blocks are 2.67 ms. The
browser still receives 128-frame output quanta.

Node 22, 1,900 × 128-frame blocks (Hellcat WOT): renderer mean **0.705 ms →
0.828 ms**, p95 **1.706 ms → 1.238 ms**; master mean **0.042 ms → 0.016 ms**.
The latest audit, with 64-frame core blocks and 128-frame output, measured
**0.881 ms** renderer mean / **1.328 ms** p95 and **0.016 ms** master mean.
Chromium mobile RAF, 179 frames: **16.666 ms before and 16.666 ms after**
(p95 16.80 → 16.67 ms). These are sandbox measurements, not device guarantees.
