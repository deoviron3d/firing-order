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
```

Add `?perf` to the address, or press P, for frame rate. `?q=0`, `1` or `2` locks quality.
Controls are in the pause menu. The design is in [GAME.md](GAME.md).
