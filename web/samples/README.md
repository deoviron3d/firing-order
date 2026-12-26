# Archived procedural textures

The live player and rival are synthesized at full strength. The app does not
fetch this manifest or any audio file; no real engine recordings are shipped.
The 48 original mono 48 kHz Opus/OGG loops in `packs/` are generated textures,
not real car audio. They are kept for reference only.

## Files

- `manifest.json`: the eight procedural families and their six RPM-band states
  (`idle`, `low`, `mid`, `high`, `full`, `lift`). `ref` is the reference RPM;
  state paths are relative to this directory. It contains no recording mappings
  or third-party credits.
- `generate.py`: creates the original 3-second textures from deterministic
  waveforms and noise, without downloading or recording anything.
- `packs/`: 48 generated loops, six per family (`v8`, `honda4`, `turbo`,
  `supercharged`, `four`, `multi`, `diesel`, `rotary`).

## Rebuild

```sh
python3 web/samples/generate.py --ffmpeg /path/to/ffmpeg
```

The generator requires Python 3 and FFmpeg with `libopus`; the app needs neither
for playback. The files are not loaded by the player, rival or service worker.
