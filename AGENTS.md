# Working on Firing Order

A fun, MIT-licensed hobby project: engine sounds simulated live in C++, driven from
a terminal. Meenic owns it and decides what gets merged, and anyone can contribute.
No deadlines. When something gets complicated, cut it down.

Read [README.md](README.md) for what it does and how to build it, and
[ROADMAP.md](ROADMAP.md) for what comes next.

## Keep it simple

- The simulation is `engine-core.hpp`; `firing-order.cpp` is the terminal
  front end, and `web/main.cpp` exposes the same core as a headless
  WebAssembly module. New code goes in the section it belongs to.
- No third-party libraries, and no recorded audio samples ship in the repo —
  that is the point of the project.
- It has to build and run on Windows, Linux and macOS.
- The dashboard fits in 80 x 24 and the engine list pages.
  Engine names fit up to 20 characters.
- Comments are short: the fact, not the story.

## How we work

Helping a contributor? Follow [CONTRIBUTING.md](CONTRIBUTING.md) instead of these
steps. The rest of this file still applies.

1. Take the first unchecked item in the roadmap, unless the owner picks another.
2. Give a short plan and wait for "go".
3. Work on a branch (`feat/`, `fix/`, `docs/`, `chore/`), one item per pull request.
4. Test it, reread the whole diff, and say what was not tested.
5. The owner reviews. Ask before committing, pushing or merging.
6. Tick the item in the roadmap in the same pull request.

New ideas go on the roadmap, not into the current branch. Bugs go in GitHub Issues.

Commits and pull request titles look like `feat: add fart engine and g-meter`:
a type, then a short summary in lower case.

## Testing

Always:

- It builds without warnings. The commands are in the README; add `-Wall -Wextra`.
- `./firing-order --test` passes for every engine.

When the sound code changes:

- Engines that were not meant to change must sound exactly the same. Build `main`
  and the branch on one computer with one compiler, run `--render <n> out.wav 6`
  with both, and compare the files byte for byte.
- AI tools can't hear. Measure what you can, then give a person a WAV to listen to.
  The owner has the final say on the sound.

When the dashboard or keys change, run it live and check that it still fits in
80 x 24.

## Adding an engine

- Add it at the end of `makeEngines()`, so the other engines keep their numbers.
- Update the engine count and the table in the README. The owner updates the GitHub
  description.

## Other people's pull requests

- Read the code before building or running it, and before approving its checks.
- For a new engine, the owner listens to a WAV before merging.
- A big rewrite starts as an issue, not a pull request.

## Releasing

Pushing a `v` tag publishes a release straight away, so only the owner does it.

1. Change the version in `CMakeLists.txt` and in `--version` in `firing-order.cpp`.
2. Merge, and wait for the builds on `main` to pass.
3. Tag that commit `vX.Y.Z` and push the tag.
4. Add a sentence or two about what is new above the "Full Changelog" link. Editing
   the notes replaces all of the text, so keep the link.

The demo video in the README is a GitHub upload, not a file in the repository.

## Ace's fast lane (owner's AI updates)

Owner-directed work on `arena/9038cb66-firing-order` skips the plan-and-wait
steps above. Speed rules:

- Work on arena directly or one short-lived branch per item. Small diffs.
  Never merge `main` into arena (PR #16 traffic/cockpit line stays out).
- Do all of what the owner asked in one pass, every numbered section, not a
  sample. If part is impossible, say exactly what and why, finish the rest.
- Silent work, forced: no explanations, progress essays, or code
  walkthroughs while working. Work, test, report once at the end in
  max 10 lines: diff stat, tests run, what is untested. No
  re-explaining the repo, no asking what is already in this file.
- Keep the old classic terminal style and same web layout. Red only for
  shift/limiter/alerts. No cockpit, navy, drift, or pseudo-3D.
- Terminal-fit only: sound, numbers, text. iPhone web must stay smooth:
  no per-tick DOM churn, meters cheap, audio lazy-loaded and cached.
- Native engine per build with researched specs; real gearbox ratios;
  rev limiter that sounds like a limiter; engine, intake, tick, turbo and rival
  layers are synthesized live. No recorded audio is shipped or loaded.
- Test before pushing: `-Wall -Wextra` clean, `./firing-order --test`,
  web smoke/street tests. Unchanged engines byte-identical WAV.
- Push, then stop. Owner merges/imports; do not merge without his word.
