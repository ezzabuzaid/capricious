# Copied code

This package keeps the copies below, each with its places, until the Rule of Three moves it.

**A temporary root of declared files (test code).**

- Places: `temporaryRoot` in `src/testing/temporary-root.ts` and `root` in `packages/stages/src/root.test.ts` (#9220 steps C5.2 and C5.3).
- Same: a temporary folder of `@zukhruf/fs` with the declared files written in it and a `node_modules` junction to the repository's, so the declarations' imports resolve.
- Changed: the files, which `temporaryRoot` takes and `root` holds; the prefix of the folder; and `temporaryRoot` also removes the folder when the link fails.
- Gap: `TemporaryFiles` cannot link installed packages (zukhruf #7241).
- A fix to one copy is made in both, and the commit names both files. A third package that needs the root takes the temporary workspace of zukhruf #7241, not a third copy.

**A git command in a test's repository (test code).**

- Places: `git` in `src/past-version.test.ts` (lines 117-133 at 06acbf6) and `git` in `packages/stages/src/root.test.ts` (lines 88-103 at 06acbf6). What is the same and what differs is in [the ledger of `@capricious/stages`](../../stages/docs/copied-code.md).
- A fix to one copy is made in both, and the commit names both files. A third consumer moves it into one test module (#10248).

**The engine's copies.**

- The git helper, the test of an error of another copy of the package, the choice of a declared system's Answering and the file named in a refusal of a text format moved with the engine into `@capricious/stages` (#9220 step C5); their entries are in [its ledger](../../stages/docs/copied-code.md).

**Three lines of the engine that the bin renders (source code).**

- Places: `shown` and `usd` in `src/render.ts` and `blockedLine` in `src/errors.ts` of this package, and their copies in `@capricious/stages`: `shown` in `src/files.ts`, `usd` and `blockedLine` in `src/errors.ts` (#9220 step C5, 2026-12-18). The entries are in [the ledger of `@capricious/stages`](../../stages/docs/copied-code.md).
- A fix to one copy is made in both, and the commit names both files.
