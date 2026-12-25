# Optional engine textures

The live synth always runs. These small, original **procedural textures** sit
under it; they are not field recordings and contain no third-party audio. They
add steady-state body without replacing shifts, limiter cuts, valve changes,
crackle or the rival. A missing manifest/file/decoder leaves synth-only audio.

## Shipped family packs

Six mono Opus/OGG loops per family, 3 seconds each at 64 kbps:
`idle`, `low`, `mid`, `high`, `full` (full-load) and `lift` (lift-off).
Each family is **147,324 bytes** (about 144 KiB); every loop is 24,554 bytes.
Only the selected family is fetched, in parallel, after Start sound. Decoded
buffers are cached for the session; switching back does not refetch. The rival
stays synthetic and does not preload another family.

| Family | Selection |
|---|---|
| `v8` | naturally aspirated V8s |
| `honda4` | naturally aspirated Honda fours |
| `turbo` | turbocharged engines, including turbo fours/sixes/V8s |
| `supercharged` | Roots and centrifugal superchargers |
| `four` | other naturally aspirated fours |
| `multi` | larger naturally aspirated engines and other multi-cylinder layouts |
| `diesel` | diesel engines |
| `rotary` | naturally aspirated rotary engines |

Two-stroke, propeller and flap engines stay synth-only. The global manifest is fetched once;
no unselected media is requested. The page crossfades by RPM/throttle, tracks
pitch from each state's `ref`, and applies an 80 ms loop-edge overlap to custom
files as well. `lift` is driven by a recent throttle drop at elevated RPM.

## Replace or extend

`manifest.json` is the existing hook. `families` are shared; `engines` may map
a 0-based engine index to a family name or to a per-engine object, and `builds`
may do the same for a 0-based street-build index. A build override takes
precedence over its base engine and the automatic family; an override with its
own states or gain has a separate cache key. The original `idle`/`load` format
is also accepted (`load` is an alias for `full`).

```json
{
  "gain": 0.14,
  "families": { "v8": { "id": "v8", "states": {
    "idle": { "file": "packs/v8/idle.ogg", "ref": 850 },
    "full": { "file": "packs/v8/full.ogg", "ref": 5200 }
  }}},
  "engines": { "32": { "family": "supercharged" } },
  "builds": { "0": { "family": "turbo", "gain": 0.10 } }
}
```

Paths are relative to `web/samples/` (legacy `samples/...` paths also work).
`ref` is the recorded RPM; `level` is optional per state. Use steady-state
2–4 second mono Opus/OGG at about 64 kbps, without shifts or transients. Only
ship recordings you made or have permission to redistribute; keep their licence
beside the pack. The generated textures here are MIT-licensed with the project.

To regenerate the shipped textures (FFmpeg with `libopus`, not needed at runtime):

```sh
python3 web/samples/generate.py --ffmpeg /path/to/ffmpeg
```
