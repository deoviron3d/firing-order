# Contributing

Thanks for wanting to help! This is a hobby project, so replies can take a while.

- **Found a bug?** Open an issue with your system, your terminal and the engine you
  were driving.
- **Have an idea?** Check the [roadmap](ROADMAP.md) first, then open an issue.
- **Fixing something small?** Send a pull request.
- **Adding an engine?** One per pull request. Copy an entry in `makeEngines()` in
  `engine-core.hpp`, change the numbers, and put it at the end of the list. Attach a
  WAV so we can hear it: `./firing-order --render <number> engine.wav 30`
- **Planning something big?** Open an issue before you write the code.

Please keep it to one C++ file, with no libraries and no audio samples. Run
`./firing-order --test` before you send a pull request.

By contributing, you agree that your work is shared under the [MIT licence](LICENSE).
