# Firing Order

259 engines you can drive from your terminal. Every sound is simulated live in C++, with no recorded audio samples and no third-party libraries.

![The terminal dashboard while driving the Grand Prix V10](media/screenshot.png)

**Demo** (78 seconds, starts muted, so turn the sound on):

https://github.com/user-attachments/assets/74216b72-36c0-47c5-95ef-14dddc2c9f09

## Download

Get your system's file from the [latest release](https://github.com/Meenic/firing-order/releases/latest), unpack it, open a terminal in that folder and [drive](#drive).

- **Windows:** 64-bit Intel or AMD. If Windows says it protected your PC, choose "More info", then "Run anyway".
- **macOS:** 11 or later, Apple Silicon or Intel. The program isn't signed by Apple, so run `xattr -c firing-order` once before you start it.
- **Linux:** x86-64, Ubuntu 22.04 or Debian 12 and newer. It needs ALSA (`libasound.so.2`), which most desktops already have.

## How it makes sound

The program simulates each engine 96,000 times a second, and the sound comes out of that:

- Every cylinder has a volume, pressure, temperature and gas mass.
- Valves open by crank angle, and gas flows through them.
- Fuel burns and pushes the piston, which turns the crankshaft.
- Pressure waves run through the headers, mufflers and tailpipes and bounce off every joint.
- A clutch, gearbox, tyres and car set the load on the engine.
- Real hardware where the engine has it: moving cams, a two-stage cam, cylinder deactivation, a torque converter, anti-lag, and a compression-release brake on the diesels.

So the V8 burble comes from its firing order, and the boxer rumble from headers of unequal length. The physics is simplified: it aims for believable sound, not engineering accuracy.

## The engines

| Type | Engines |
|---|---|
| **V engines** | Muscle V8, Supercharged V8, Flat-plane V8, Exotic V10, Grand Tourer V12, Grand Prix V10, Ferrari 360 V8, LS7 Corvette V8, Coyote 5.0 V8, Hellcat HEMI SC, AMG 6.2 V8, BMW S65 V8, Chevy 350 V8, Lexus 1UZ V8, Nissan VQ35 V6, Honda NSX V6, Alfa Busso V6, GT500 Predator SC, GT500 Trinity SC, Terminator Cobra SC, Corvette Z06 LT4, Corvette C8 Z06, GT-R VR38, BMW M5 S85, SLS AMG M159, 426 Hemi V8, McLaren F1 V12, Honda J35 V6, Cammed Big-Block V8, Procharged Coyote, Turbo LS 5.3 Street, Hellcat Redeye Tuned, Supercharged 440 |
| **Sixes and fours** | Air-cooled Flat-six, Turbo Straight-six, Rally Five-cylinder, Hot Hatch Four, Boxer Four Turbo, 1.9 TDI, Honda F20C, Honda B16B Type R, Honda H22A Prelude, Honda K24 Tuned, Honda F22C Turbo, 2JZ-GTE Turbo, RB26DETT, BMW S54 Six, BMW N54 Turbo, VW VR6, VW 2.0 TSI, Ford Barra Turbo, Porsche GT3 Flat-6, Porsche 911 Turbo, Jaguar XK Six, BMW B58 Turbo, AMG 2.0 Turbo Four, GR Yaris Turbo, BMW M4 S58 |
| **Rotaries and oddballs** | Twin-rotor Rotary, 13B-REW Turbo, 20B Three-rotor, Bugatti W16, Fart Engine, Rotax Kart 125 |
| **Bikes** | Cruiser V-twin, Superbike Four, Two-stroke Dirt Bike, Yamaha R1 CP4, Triumph 765 Triple, Aprilia RSV4, Kawasaki H2 SC, Mach IV Triple, GP250 Two-stroke, BMW Boxer Twin, Honda CB750 Four, Panigale V4 |
| **Diesels and airborne** | Semi-truck Diesel, Cummins 5.9 Diesel, Power Stroke Diesel, Radial Aircraft, Fighter-plane V12, Lycoming Flat-4 |
| **New native cars** | Silvia S13/S14/S15, 180SX, Skyline R32/R33/R34, 300ZX, 350Z/370Z, AE86, MR2, Celica GT-Four, Chaser/Aristo, NSX, S2000, Integra/Civic/Prelude, DSM/3000GT, GC8/GDB/EJ257, RX-7/8, Miata NA/NB/NC/ND, Cosmo 20B; Foxbody/SN95/Terminator, GT500, Camaro, Corvette, Hellcat/Redeye/Demon 170, Viper, TRX/Raptor, GNX/WS6, CTS-V/ATS-V; BMW M3/M2/M4/M5/1M, Audi RS2/RS4/RS6/TT RS/R8, Golf R32/R/GTI, Mercedes C63/E55/SLR, Porsche Turbo/GT3/RS/GT4, Ferrari F355/F430/458/488/F8, Lamborghini V10/V12, McLaren 720S/765LT/P1, Aston V12, Jaguar SVR, Volvo 850R, Saab Viggen, Genesis/Stinger/G70, Holden/Falcon, Patrol/Land Cruiser, Cummins/Duramax/Power Stroke, four-rotor custom. |
| **Exotics and heroes** | Lexus LFA, Ferrari F40, Porsche Carrera GT, Ferrari 812, Koenigsegg Jesko, Shelby GT350, Lancer Evo X, Impreza 22B STI, Civic FL5 Type R, Delta Integrale, Focus RS, Fiesta ST, Mazda 787B, Suzuki Hayabusa |

## Build

You can also build it yourself from source. With CMake, on any system:

```sh
cmake -S . -B build
cmake --build build --config Release
```

Or directly:

```sh
# Linux
g++ -O2 -std=c++17 firing-order.cpp -o firing-order -pthread -ldl
# macOS
clang++ -O2 -std=c++17 firing-order.cpp -o firing-order -framework AudioToolbox
# Windows (Visual Studio developer prompt)
cl /O2 /std:c++17 /EHsc /utf-8 firing-order.cpp
```

CMake puts the program in `build/`, or in `build\Release\` with Visual Studio. The direct commands put it in the current folder.

The direct commands need `engine-core.hpp` in the same folder as `firing-order.cpp`: the header holds the simulation (sections 1–7), the `.cpp` is the terminal and audio front-end.

Keep optimisation on. An unoptimised build may be too slow for live sound.

## Drive

In the program's folder, run `./firing-order` (just `firing-order` in the Windows Command Prompt). The terminal must be at least 80 x 24.

| Key | Action | Key | Action |
|---|---|---|---|
| `W` / `↑` | Gas | `←` `→` | Change engine (`[` `]` for a page) |
| `S` / `↓` | Brake | `G` | Automatic gearbox |
| `X` / `Z` | Gear up / down | `T` | Traction control |
| `V` | Clutch | `C` | Microphone: outside, engine bay, cabin |
| `Space` | Blip the throttle | `A` | Let it drive itself |
| `0`-`9` | Hold a throttle position | `R` | Record to a WAV file |
| `E` | Ignition | `+` `-` / `Q` | Volume / quit |
| `K` | Cold start | `J` | Exhaust crackle on/off |
| `B` | Exhaust valve: open, shut, automatic | `F` / `M` | Race / race mode |
| `U` | Surroundings: open road, street, tunnel | `Space` / `Y` | In a race: launch / rematch |
| `Esc` | Leave the race |  |  |

**Launch control:** in first gear, hold the brake and the gas together, then let go of the brake. Most of the cars and bikes have it.

**Cold start:** press `K` to stop the engine and restart it cold: it idles higher and deeper on late spark, then settles as it warms. Changing engines starts the new one warm.

**Racing:** press `M` to choose the race and `F` to stage against a car about as quick as yours.

- Hold the gas (`W` or `1`-`9`) to build revs. The transbrake keeps you on the line. Three ambers, then green: hit `Space` to launch. Too soon is a red light. Cars without launch control go off the line at the revs you choose, and flat out is not always best.
- Shift with `X` just before the limiter. The dashboard rates every shift, or let `G` do it for you.
- Tuck in behind the rival for a slipstream. Listen, too: he is placed by distance **and Doppler**.
- The rival is a driver, not a script: he stages by foot, feels wheelspin a moment late, picks his own shift points,
  and gets clumsy when it is close.
- He learns, too: between races he makes practice runs in the car he just drove, changes one thing at a time (launch revs,
  shift point, wheelspin) and keeps what is quicker. He remembers every car after you quit, in `firing-order/rival.txt` under
  `~/.local/share` (`%APPDATA%` on Windows). Practice makes his mistakes rarer, never impossible. Delete the file for a fresh rival.
- The first car to the line wins, so a better reaction can beat a quicker time. The slip shows reaction, 60 ft, eighth-mile, time and speed for both cars.
- **Ladder** brings a quicker rival after every win. `F` finds a new rival, `Y` runs the same one again.

**The g-meter** fills to the right (cyan) when the car speeds up and to the left (amber) when it brakes, and keeps the peak reading for the engine.

**On Linux and macOS**, use a terminal that reports key releases, such as kitty, Ghostty or foot. WezTerm can too, once you set [`config.enable_kitty_keyboard = true`](https://wezterm.org/config/lua/config/enable_kitty_keyboard.html). Others work, but the pedals are less precise and you can't hold two at once, so there is no launch control.

**The automatic gearbox** follows the car. Torque-converter automatics slip and flash up on launch, change gear without letting off, and lock up from second gear. Kickdown goes straight to the right gear. Dual-clutch and sequential boxes cut the spark for a crack on every upshift.

## Write sound files

```sh
./firing-order --list                       # numbered list of engines
./firing-order --find rotary                # engines whose name or description matches
./firing-order --spec hellcat               # one engine's specification
./firing-order --engine f20c                # drive, starting at that engine
./firing-order --render 6 v10.wav 30        # 30 seconds of engine 6 (a name works too)
./firing-order --race hellcat race.wav        # a quarter-mile race with both cars (add a rival if you like)
./firing-order --driveby 61 pass.wav 20       # roadside recording: drive past a fixed microphone
./firing-order --render-all sounds 30       # every engine
./firing-order --test                       # check every engine on this computer
```

## WebAssembly

The same simulation is available as a WebAssembly module with a C ABI and a button-only browser host (AudioWorklet, microphones, reverb, HRTF rival and synthesized engine/component layers). The web-only street expansion adds 269 searchable builds (70 legacy, 145 stock and 54 tuned/custom builds, including drift, time attack, rally, drag, high-revving NA and engine swaps), rival callouts, two-step, burnout, dig/roll races, shift ratings, 0–60/60–130/100–200 timers, ALS, nitrous and offline caching; the terminal’s original controls and 114 engine IDs are unchanged and existing ABI calls remain compatible. See [web/README.md](web/README.md) for build, preview and tests.

## Add your own engine

Copy an entry in `makeEngines()` in `engine-core.hpp` and change the numbers: firing order, displacement, pipe lengths, redline and so on. Loudness sets itself.

Want it in the project? See [CONTRIBUTING.md](CONTRIBUTING.md). What's planned next is in the [roadmap](ROADMAP.md).

## How it was made

Claude Opus 5.6 wrote and tested the original code from my prompts and feedback. It can't hear, so it tuned the sound by measuring it: harmonics, idle speed, rev times and noise.

## Licence

[MIT](LICENSE)
