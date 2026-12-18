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

**A git command run through `@zukhruf/process` (source code).**

- Places: `git` in `src/git.ts` and its copy in `packages/declarations/src/git.ts` (#9220 step C1). The entry is in [the ledger of `@capricious/declarations`](../../declarations/docs/copied-code.md).
- A fix to one copy is made in both, and the commit names both files.

**The test that an error of another copy of the package is one of this copy (test code).**

- Places: `src/errors.test.ts` and its copy in `packages/declarations/src/errors.test.ts` (#9220 step C1). The entry is in [the ledger of `@capricious/declarations`](../../declarations/docs/copied-code.md).
- A fix to one copy is made in both, and the commit names both files.

**The choice of a declared system's Answering, InThread or OnWorkers (source code).**

- Places: the run stage in `src/stages.ts` and `src/smoke-run.ts` (#9220 step C2, 2026-12-18, when the run runtime moved into `@capricious/run` as the Answering strategies).
- Same: `new InThread((scope) => system(topics, scope, snapshot), runner)` for one worker, else `new OnWorkers(systemModule, { workers, runner })`, then answer the topics and assemble the run.
- Changed: the run stage also keeps a journal and writes the TREC run and the speed record; the smoke run answers a few queries and writes nothing.
- A fix to one copy is made in both, and the commit names both files. A third caller moves the choice into one function of the engine, designed from the Strategy that `@capricious/run` exports, not from these copies (#9364).

**The file named in a refusal of a text format (source code, a gap of `@zukhruf/evals`).**

- Places: `fromFile` in `src/files.ts`, the one module-private helper of the six readers that name a file in a parse error: `readScores`, `readVerdicts`, `parseRun`, `parseConfirmation`, `SpeedFile.parse` and `SpeedFile.log` (#9220 step C5.1, which replaced the six try/catch copies; three are capricious's own formats).
- Why it exists: the text formats of `@zukhruf/evals` refuse with classes that differ by format (`TrecRes` and `TrecRun` a `RangeError`, `TrecRun`, `JsonVerdicts` and `JsonDecision` a `SyntaxError`), and none takes the name of its text's source, so each reader lists its format's classes and adds the file in a `FileContentError`.
- Gap: zukhruf #9379, each format refuses with one class and takes the source's name, as Python's `compile(source, filename)` and TypeScript's `createSourceFile(fileName, text)` do. When it ships, the readers of evals' formats drop their lists of classes.
