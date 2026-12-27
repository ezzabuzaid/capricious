# Copied code

This package keeps the copies below, each with its places, until the Rule of Three moves it.

**A git command run through `@zukhruf/process` (source code).**

- Places: `git` in `src/git.ts` and its copy in `packages/declarations/src/git.ts` (#9220 step C1). The entry is in [the ledger of `@capricious/declarations`](../../declarations/docs/copied-code.md).
- A fix to one copy is made in both, and the commit names both files. The match that means outside git is in `src/confirmation-ledger.ts` too, so a change of it is made in all three places (#11115).

**The test that an error of another copy of the package is one of this copy (test code).**

- Places: `src/errors.test.ts` and its copy in `packages/declarations/src/errors.test.ts` (#9220 step C1). The entry is in [the ledger of `@capricious/declarations`](../../declarations/docs/copied-code.md).
- A fix to one copy is made in both, and the commit names both files.

**The choice of a declared system's Answering, InThread or OnWorkers (source code).**

- Places: `runSystem` in `src/run-stage.ts` and `smokeRun` in `src/smoke-run.ts` (#9220 step C2, 2026-12-18, when the run runtime moved into `@capricious/run` as the Answering strategies; both moved from `@capricious/cli` with the engine in #9220 step C5).
- Same: `new InThread((scope, signal) => system(topics, scope, snapshot, signal), runner)` for one worker, else `new OnWorkers(systemModule, { workers, runner })`, then answer the topics and assemble the run; a `RunError` or an `OwnDocumentError` of `runner.assemble` becomes an event with the reason of each failed query and the count that the message leaves out, then is thrown on (#10801, 2026-12-26).
- Changed: the run stage also keeps a journal and writes the TREC run and the speed record; the smoke run answers a few queries and writes nothing. The event of the run stage is `queries-failed`; that of the smoke run is `smoke-queries-failed`, which also carries the evaluation and the limit. The engine wraps a failure of the run stage in a `StageFailedError`; the smoke run has no stage, so it wraps its own in an error that names the system and the split (#10156, 2026-12-26).
- A fix to one copy is made in both, and the commit names both files. A third caller moves the choice into one function of the engine, designed from the Strategy that `@capricious/run` exports, not from these copies (#9364).

**The `.gitignore` of the journals' root (source code).**

- Places: `runJournal` in `src/run-stage.ts`, the source, and its copy `JudgingFiles.#makeJournals` in `src/judge-stage.ts` (#10293, #10556, 2026-12-25).
- Same: a folder of journals under `.journal/` made with `makeDurableFolder`, then `.journal/.gitignore` with `*`, unless it is there.
- Changed: the folder: that of the split for a run, `judgments/` or `judge-checks/` in it for a judging.
- A fix to one copy is made in both, and the commit names both files. A third consumer moves the two lines into one owner of the journals' root (#10425).

**The graded pair of a query with itself, left out (source code).**

- Places: `qrelsPool` in `src/judge-stage.ts`, the source (12aaa5c), and its copy in `JudgeCheck.checkedPairs` in `packages/assessor/src/checking/judge-check.ts` (#8932, 2026-12-25).
- Same: a pair that people graded does not count when the collection has `ignoreIdenticalIds` and the document's id is the query's.
- Changed: `qrelsPool` filters the qrels, for the pairs that a judge check sends, a verdict waits for and an agreement gives as its total (`gradedPairs`); `checkedPairs` filters the grades of the recorded checks, for the pairs that a verdict and an agreement count, and also leaves out a pair that the qrels or the corpus no longer hold.
- Why it exists: a recorded check can hold such a pair from before the collection ignored it, so filtering what is sent is not enough. If the two differ, a verdict counts other pairs than those that were sent, and the agreement of a complete check reads as a partial one.
- Not a copy: the filters of `@capricious/run` and `@capricious/collections` leave the query's own document out of a ranking or an answer, not out of the pairs that people graded.
- A fix to one copy is made in both, and the commit names both files. A third place that tests it on graded pairs moves the test into one function, designed from what a graded pair is, not from these copies.

**The file named in a refusal of a text format (source code, a gap of `@zukhruf/evals`).**

- Places: `fromFile` in `src/files.ts`, the one module-private helper of the seven readers that name a file in a parse error: `readScores`, `readSliceSize`, `readVerdicts`, `parseRun`, `parseConfirmation`, `SpeedFile.parse` and `SpeedFile.log` (#9220 step C5.1, which replaced six try/catch copies; `readSliceSize`, `parseConfirmation` and the two of `SpeedFile` read capricious's own formats; moved from `@capricious/cli` with the engine in #9220 step C5).
- Why it exists: the text formats of `@zukhruf/evals` refuse with a `RefusedDataError` (zukhruf #10865), and none takes the name of its text's source, so each reader adds the file in a `FileContentError`. `parseRun` also lists the `RangeError` of a name that is no run name, and `readVerdicts` and `parseConfirmation` the `SyntaxError` of their own fields.
- Gap: zukhruf #9379, each format takes the source's name, as Python's `compile(source, filename)` and TypeScript's `createSourceFile(fileName, text)` do. When it ships, the readers of evals' formats drop `fromFile`.

**Three lines of the engine that the bin renders (source code).**

- Places: `shown` in `src/files.ts`, which names a file in an error, and `usd` and `blockedLine` in `src/errors.ts`, which `OverBudgetError` and `BlockedStageError` print; and their copies in `@capricious/cli`, `shown` and `usd` in `packages/cli/src/render.ts` and `blockedLine` in `packages/cli/src/errors.ts`, with which the bin prints the events, the plans and `StaleStagesError` (#9220 step C5, 2026-12-18, when the engine left the cli; none of them is part of this package's API).
- Same: a path relative to the current folder, `relative(process.cwd(), path)`, and `.` for that folder; dollars to 4 decimals, `amount.toFixed(4)` after a `$`; a blocked stage as `<stage>: blocked (<trigger>): <reason's message>`.
- Changed: nothing.
- A fix to one copy is made in both, and the commit names both files. A third place that prints one of them moves it into one module, designed from what each line prints, not from these copies.

**What hides an entry on disk, and the walk that finds it (source code).**

- Places: `unwrittenCodes`, `whyUnwritten`, `whyHidden` and `DiskEntry.#onTheWay` in `src/confirmation-ledger.ts`, the source, and their copies `hiddenCodes`, `whyHidden` and `OutputPlace.#onTheWay`, with `entryAt`, in `src/files.ts` (#11095, 2026-12-26).
- Same: nine codes of the system with four causes: no permission, a link that leads to itself, a name that is too long, a disk that does not answer; `ENOENT`, `ENOTDIR` and `EISDIR` outside the table, as another entry took the place; any other code by its name. The walk asks each entry down to the path with `lstat`, then a link with `stat`, and gives the first that is in the way, that nothing is there, or that an entry is. Only an `ENOENT` with nothing there says that nothing is there.
- Changed: the ledger acts first and walks only after a failure, from the root's folder, over names in bytes, as it lists them from the disk; its cause is that of the act when the walk gives another. `OutputPlace` walks before a stage runs too, from the root of the disk, over names that the declarations give; it also asks for the permission to read or to write, tells a folder in place of a file, refuses a pipe or a socket where a journal or a batch's record goes, lets a write replace a link that leads to nothing, and after a failure its cause is that of the walk. For a file that is at the path after an `ENOENT`, the ledger gives that it is no folder, which it prints nowhere, and `OutputPlace` that another entry took the place.
- A fix to one copy is made in both, and the commit names both files. A third place that asks what hides an entry moves the table and the walk into one module, designed from what a path can hold, not from these copies (#11105).

**A temporary root of declared files (test code).**

- Places: `temporaryRoot` in `packages/cli/src/testing/temporary-root.ts`, the source, and eight copies. Six are in `src`: `root` in `root.test.ts` (#9220 steps C5.2 and C5.3), `temporaryRoot` in `undeclared-judging.test.ts` (30ba2e4) and in `incomplete-judging.test.ts` (cb3455b), and, inline in one test each, `stages-places.test.ts` (11d9208), `confirmation-ledger.test.ts` (75c9177) and `one-call-each.test.ts` (384a6ef). Two are in other packages: `root` in `packages/declarations/src/one-call-each.test.ts` (384a6ef) and `datasetProject` in `packages/datasets/src/testing/dataset-project.ts` (59f3684). The counterpart entry is in [the ledger of `@capricious/cli`](../../cli/docs/copied-code.md).
- Same: a temporary folder of `@zukhruf/fs` with the declared files written in it and a `node_modules` junction to the repository's, so the declarations' imports resolve.
- Changed: the files, which the source and `datasetProject` take, since their callers declare different ones, and the other copies hold, in whole or in part; the prefix of the folder; and `root` of `root.test.ts` alone leaves the folder when the link fails.
- Gap: `TemporaryFiles` cannot link installed packages (zukhruf #7241).
- A fix to one copy is made in all nine, and the commit names the files. The count is past strike 3: the extraction is due, with #11308.

**A git command in a test's repository (test code).**

- Places: `git` in `packages/cli/src/testing/git.ts`, which the tests of the cli import, and its copy `git` in `src/root.test.ts`, the one of `@capricious/stages`, which cannot import from the cli.
- Same: git run through `Command` of `@zukhruf/process` in the given folder, with neither the user's nor the system's git config, a fixed author and committer, and an `ExitError` when git exits with a code other than 0.
- Changed: the cli's copy returns what git prints, which its tests read, and this package's returns nothing; the `ExitError` of the cli's copy names the first argument only, and this package's names them all.
- A fix to one copy is made in both, and the commit names both files. A third package that needs it moves it into one test module (#10248).
