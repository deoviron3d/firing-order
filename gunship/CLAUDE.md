# Working on Gunship RTS

[GAME.md](GAME.md) is the spec. It wins over memory and guesses. This folder is
separate from Firing Order: change nothing outside `gunship/` unless asked.
Here, the npm packages below are allowed despite the root "no third-party libraries" rule.

## How to work

- Plan first, 10 lines at most, then wait for "go". One "go" covers all phases it names.
- Work silently. No progress notes or explanations unless blocked.
- Report once at the end, 10 lines at most: what works, tests run, proof paths, what is untested.
- Do the phases in order. If a gate fails and cannot be fixed, stop and report. Never weaken a gate.
- Do every part asked. If something is impossible, say what and why, and finish the rest.
- Ask before opening a pull request or merging.

## Code

- TypeScript strict, no `any`. Runtime dependency: `three` only. Dev: Vite, TypeScript, Vitest, Playwright.
- `src/sim/` never imports Three.js, the DOM, `Date` or `Math.random`. Use the seeded RNG.
- Rendering reads the sim and never writes it. All orders go through the command queue.
- Tuning numbers live in `src/sim/data.ts`, not in logic.
- Hot loops do not allocate. Pool particles, shells, debris, lights and voices. Instance anything repeated.
- Every effect has a Low-tier version.
- No downloaded models, textures, samples or fonts. No real game's names, logos or assets.
- Comments are short: the fact, not the story.

## Before saying a phase is done

1. `npm run check` (types), `npm test`, `npm run build`: all clean.
2. `npm run proof`: plays the built game in Chromium at desktop and iPhone sizes, fails on any
   console error, writes `proof/phaseN-*.jpg`.
3. `npm run soak`: real touch, mouse and key input, quality drops, and ten simulated minutes of battle.
4. Look at the screenshots. A black, broken or unreadable image is a failure.
5. Say plainly what was not tested. Never claim iPhone frame rate or sound quality; a person checks those.
