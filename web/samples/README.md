# Optional recorded-texture pack

The core simulation needs no samples and sounds complete without them.
This folder is a hook for an *optional* pack of real recordings that can
be mixed **under** the live synth (which always runs: shifts, limiter,
pops and reactions stay synthetic and instant).

## Format

Drop in a `manifest.json`:

```json
{
  "gain": 0.4,
  "engines": {
    "32": { "ref": 3000, "idle": "samples/32-idle.ogg", "load": "samples/32-load.ogg" }
  }
}
```

- Keys are 0-based engine indices (see `--list`).
- `ref` is the rpm at which a loop plays at its recorded pitch; the page
  scales playback rate by `rpm / ref`.
- `idle` fades out as throttle/revs rise; `load` fades in. Either may be
  omitted.
- Loops should be steady-state (no shifts, no transients), mono or stereo,
  any format `decodeAudioData` accepts. Ogg/Opus keeps phones light.

Without `manifest.json` nothing loads and the app is exactly as before.

## Licensing

Only ship recordings you made yourself or that carry a licence allowing
redistribution (e.g. CC0). Game audio and ripped videos are not ours to
give away. Keep the licence text beside the pack.
