# Gunship RTS

Fly the guns of an orbiting gunship over a scale-model battlefield while your ground force
fights below. TypeScript and Three.js; every model and sound is made in code.

```
npm install
npm run dev      # play at the printed address, also from a phone on the same network
npm run build    # static site in dist/
npm test         # sim rules, missions, AI against AI, 100 map seeds
npm run proof    # screenshots in proof/ (needs Playwright with Chromium)
npm run soak     # real input, quality scaling and a ten-minute battle
npm run atmos    # atmosphere editor by mouse and touch, and a full day of light
```

Add `?perf` to the address, or press P, for frame rate. `?q=0`, `1` or `2` locks quality.
Controls are in the pause menu. The design is in [GAME.md](GAME.md).

## Atmosphere editor

Open it from the title screen, or add `?atmo` to the address. It plays a live battle under
nine presets and a slider for every part of the sky, fog, wind, rain, fire light and film look.
Drag to look, right-drag or two fingers to move, wheel or pinch to zoom.
**Save file** and **Open file** keep a look as plain JSON. **Use in battles** puts it in every mission.

## Blast Lab

`fx.html` is a separate tool for making explosions, impacts, fire and smoke. Run `npm run dev`
and open `/fx.html`. Click the ground to set an effect off there, drag to orbit, scroll to zoom.

- Smoke and fire are a 3D fluid simulation on the graphics chip: heat, fuel, soot, pressure and swirl.
- Sparks, debris, embers and smoke trails are particles that bounce off the ground and blocks.
- Lighting: sun and sky through the smoke, fire that lights the smoke and the scene, soft smoke shadows.
- 16 effects, each a stack of layers you can change, add, copy or remove.
- Exports an effect file, an image, a transparent 8 x 8 sprite sheet, or a video.

`node scripts/fxlab.mjs outDir` renders every effect; `node scripts/fxlab-ui.mjs` tests the controls.
Both need `npm run build` first.
