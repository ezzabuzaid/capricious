# Copied code

This package keeps the copies below, each with its places, until the Rule of Three moves it.

**A temporary root that runs the bin (test code).**

- Places: `root` and `capricious` in `src/config.test.ts` (#7812) and `root` and `capricious` in `src/past-version.test.ts` (#7762). The tests of a decision (#8014 step D3) run on the second, whose root is a git repository, as a spent split needs one, and add no third copy. The second copy was `rootWith` and `score` in `src/expected-scores.test.ts` (#7760), deleted with the expected scores by #7762.
- Same: a temporary folder of `@zukhruf/fs` with the declared files written in it and a `node_modules` junction to the repository's, so the declarations' imports resolve; the bin run as `node src/cli.ts <command> --root <folder>` through `spawn`, with its exit code and output collected.
- Changed: the files each test writes (a config with `srcDir` and `outDir`, or one system whose run file a comparison names at a git revision) and the command it runs; `past-version.test.ts`'s root is also a git repository (`git init`, with no user or system git config), and its `capricious` also splits the output into lines.
- A fix to one copy is made in both, and the commit names both files. A third test that runs the bin on a temporary root moves the folder and the run into one test module of this package (backlog #7821), designed from the leaders' CLI test harnesses (Go's testscript), not from these copies.

**A judgments file written by hand for a collection of topics (test code).**

- Places: the test 'after a judgments file that grades two pairs of q1 in a collection of topics, …' in `src/past-version.test.ts` and the test 'run --limit 2 on a collection of topics whose judge graded only its third query …' in the same file (#8014 Tier 3 change 11, 2026-12-18).
- Same: a judgments file of the topics collection's judge, written as JSON under the judge's output path with the request each grade keeps, so the collection's filled qrels hold grades before any `judge` runs.
- Changed: the pairs it grades (q1's d1 and d2 in the first; q3's d3 in the second).
- A fix to one copy is made in both, and the commit names both tests. A third test that writes a judgments file by hand moves it into one test helper of this package (backlog #9263), designed from the judgments file's own writer (`packages/assessor/src/judging/judgments-file.ts`), not from these copies.

**The engine's copies.**

- The git helper, the test of an error of another copy of the package, the choice of a declared system's Answering and the file named in a refusal of a text format moved with the engine into `@capricious/stages` (#9220 step C5); their entries are in [its ledger](../../stages/docs/copied-code.md).

**Three lines of the engine that the bin renders (source code).**

- Places: `shown` and `usd` in `src/render.ts` and `blockedLine` in `src/errors.ts` of this package, and their copies in `@capricious/stages`: `shown` in `src/files.ts`, `usd` and `blockedLine` in `src/errors.ts` (#9220 step C5, 2026-12-18). The entries are in [the ledger of `@capricious/stages`](../../stages/docs/copied-code.md).
- A fix to one copy is made in both, and the commit names both files.
