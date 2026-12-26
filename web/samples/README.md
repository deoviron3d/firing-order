# Licensed engine recordings

The live physical synth remains active for events and fallback. It is blended
with steady-state recordings for both player and rival; this is **not** 114
exact engine recordings or 70 independently recorded builds.

## Shipped coverage

- 76 mono 48 kHz Opus/OGG loops, about 2–4 seconds each and 64 kbps, across 36
  packs; 1.80 MB combined. The 114 engine selections map to 105 recorded packs
  (2 exact, 22 related, 81 stand-in) and 9 explicitly synth-only entries. All
  70 street builds inherit their base engine's mapping (17 related, 53
  stand-in), not a separately recorded tune.
- `exact`: 20 Ferrari 360 and 104 Audi R8 V10 (naturally aspirated base; UGR
  is not recorded). `related`: same model/family or a clearly stated closely
  related source; 76 Audi RS3 has an exact RS3 idle but a related TT RS rev
  from the same 2.5 TFSI family, so the overall mapping is related.
  `stand-in`: different model, different engine or incomplete provenance; it
  is labeled in the audio status. Examples: 22 RB26 uses Supra; 32 Hellcat,
  80 Demon and 90 6.2 SC use Chevrolet/Holden supercharged V8 stand-ins; 39
  Barra uses Supra. The recorder did not state a specific 2JZ code for the
  Supra source, so 21 is related, not exact. Every street build inherits its
  base and is labeled related/stand-in, never exact; tunes/exhausts are not
  separately recorded.
- Synth-only: 5 GP V10, 16 radial aircraft, 17 fighter-plane V12, 18 Fart,
  52 Mach IV triple, 53 GP250 twin, 54 Rotax 125, 57 Lycoming flat-four and
  58 Bugatti W16. These are intentionally not mislabeled as real.
- The 48 original 3-second procedural OGGs remain in `packs/` as optional
  legacy fallback assets/custom-family hooks; a failed recorded asset falls
  back to physical synth, not to these files. They are **not** real car audio.

## Playback and fallback

- The selected player and race rival each load their own pack lazily in parallel
  after Start sound/race start. Pack and decoded audio buffers are shared by
  path and pack ID; switching back never refetches. The global manifest is
  fetched once and Cache Storage holds selected files for offline use.
- Real packs blend neighboring states by RPM and throttle; pitch is bounded to
  0.45–2.4 by default. `ref` is in RPM and `firing` is the source's equivalent
  four-stroke firing pulses/revolution; target layouts are corrected from
  `fo_cylinders()/fo_kind()`. Rotary layouts use the project's equivalent
  (`cylinders / 3`); the 20B has three rotors. `lift` is driven by recent
  throttle drops at elevated RPM. The recording is primary: pack gain is about
  1.0–1.2 and the physical steady-state bed is 40%. Starter, limiter, shifts,
  BOV, crackle and valve events bring the physical engine back to at least 90%;
  missing states/files and CPU budget zero return it to 100%. No recorded
  limiter cut is used.
- `seamless: true` uses the prepared wrap; custom packs without it retain the
  80 ms overlap. If the manifest or an asset fails, the synth continues; if
  one state fails, remaining states still play. `synth:true` explicitly skips
  recordings. The optional legacy `families` still work as explicit overrides.

## Files and licenses

- `recordings.json`: pinned source repositories/commits, clip windows, RPM
  reference methods, per-clip credits, pack recipes and engine/build mappings.
- `manifest.json`: runtime output, including `families`, `packs`, `engines`,
  `builds` and `credits`. Each recorded state includes its `file`, `ref`,
  `firing`, `credit` and `clip` ID; `rpmMethod` distinguishes upstream
  declared references, pinned grain-map references, and the inferred Supra idle.
- `CREDITS.md`: **per-file** author, source, license, and processing notes;
  `recordings-report.json`: per-file SHA-256, source timing, decoded duration,
  RMS, peak, seam discontinuity, repeat count and size. These are automated
  measurements, not a human listening judgment.
- Only explicitly licensed redistributable material is shipped. The code's MIT
  license does not apply to third-party recordings; the per-file license does.
  The CC BY and CC BY-SA tracks require attribution; preserve `CREDITS.md`.

## Rebuild

```sh
python3 web/samples/prepare-recordings.py --ffmpeg /path/to/ffmpeg
# cached, offline sources and no encode:
python3 web/samples/prepare-recordings.py --sources /path/to/cache --ffmpeg /path/to/ffmpeg --manifest-only
```

The builder uses Python stdlib and FFmpeg with `libopus`; it downloads pinned
source repositories to the cache, leaves source data outside Git, and produces
all 76 loops plus manifest, credits and report. Legacy textures can still be
rebuilt independently with `python3 web/samples/generate.py --ffmpeg /path/to/ffmpeg`.

## Listening WAV

`wav/recorded-engine-listening.wav` is an ignored, 30.8-second stereo 48 kHz
PCM diagnostic rendered offline with the same physical renderer, recording
weights, EQ/reverb/HRTF graph and master. It is attenuated 3 dB for listening;
there are 0.3-second gaps between sections. It is not a claim of human listening.

| Time | Section |
|---|---|
| 0.0–4.0 | Hellcat HEMI SC — Chevrolet/Holden V8 stand-in |
| 4.3–8.3 | MK4 Supra 2JZ build — Toyota Supra dyno, related |
| 8.6–12.6 | Ferrari 360 V8 — exact |
| 12.9–16.9 | Audi R8 V10 — exact base, not UGR turbo |
| 17.2–21.2 | Porsche GT3 flat-six — related GT3 RS source |
| 21.5–25.5 | Mazda 13B-REW — related RX-7 idle/RX-8 rev |
| 25.8–30.8 | Hellcat player plus MK4 Supra rival — separate packs/HRTF |

## Custom hooks

An `engines` entry can be a family ID, a `{ "pack": "id" }` mapping, or a
per-engine object with `states`, `gain`, `id`, `fit` and `note`. `builds` can
map to `{ "engine": 21 }` or override that base with a pack. Custom overrides
with their own states/gain have separate cache keys. `idle`/`load` is accepted
as legacy syntax (`load` aliases `full`). State fields are `file`, `ref`,
`level` and optional `firing`. Files are relative to `web/samples/` (legacy
`samples/...` paths work); `seamless: true` opts out of automatic overlap.
Never call synthesized material a real recording; retain the original license
and per-file attribution beside any new recording.
