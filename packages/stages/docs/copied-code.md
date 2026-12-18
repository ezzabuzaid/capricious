# Copied code

This package keeps the copies below, each with its places, until the Rule of Three moves it.

**A git command run through `@zukhruf/process` (source code).**

- Places: `git` in `src/git.ts` and its copy in `packages/declarations/src/git.ts` (#9220 step C1). The entry is in [the ledger of `@capricious/declarations`](../../declarations/docs/copied-code.md).
- A fix to one copy is made in both, and the commit names both files.

**The test that an error of another copy of the package is one of this copy (test code).**

- Places: `src/errors.test.ts` and its copy in `packages/declarations/src/errors.test.ts` (#9220 step C1). The entry is in [the ledger of `@capricious/declarations`](../../declarations/docs/copied-code.md).
- A fix to one copy is made in both, and the commit names both files.

**The choice of a declared system's Answering, InThread or OnWorkers (source code).**

- Places: `runSystem` in `src/run-stage.ts` and `smokeRun` in `src/smoke-run.ts` (#9220 step C2, 2026-12-18, when the run runtime moved into `@capricious/run` as the Answering strategies; both moved from `@capricious/cli` with the engine in #9220 step C5).
- Same: `new InThread((scope) => system(topics, scope, snapshot), runner)` for one worker, else `new OnWorkers(systemModule, { workers, runner })`, then answer the topics and assemble the run.
- Changed: the run stage also keeps a journal and writes the TREC run and the speed record; the smoke run answers a few queries and writes nothing.
- A fix to one copy is made in both, and the commit names both files. A third caller moves the choice into one function of the engine, designed from the Strategy that `@capricious/run` exports, not from these copies (#9364).

**The file named in a refusal of a text format (source code, a gap of `@zukhruf/evals`).**

- Places: `fromFile` in `src/files.ts`, the one module-private helper of the six readers that name a file in a parse error: `readScores`, `readVerdicts`, `parseRun`, `parseConfirmation`, `SpeedFile.parse` and `SpeedFile.log` (#9220 step C5.1, which replaced the six try/catch copies; three are capricious's own formats; moved from `@capricious/cli` with the engine in #9220 step C5).
- Why it exists: the text formats of `@zukhruf/evals` refuse with classes that differ by format (`TrecRes` and `TrecRun` a `RangeError`, `TrecRun`, `JsonVerdicts` and `JsonDecision` a `SyntaxError`), and none takes the name of its text's source, so each reader lists its format's classes and adds the file in a `FileContentError`.
- Gap: zukhruf #9379, each format refuses with one class and takes the source's name, as Python's `compile(source, filename)` and TypeScript's `createSourceFile(fileName, text)` do. When it ships, the readers of evals' formats drop their lists of classes.

**Three lines of the engine that the bin renders (source code).**

- Places: `shown` in `src/files.ts`, which names a file in an error, and `usd` and `blockedLine` in `src/errors.ts`, which `OverBudgetError` and `BlockedStageError` print; and their copies in `@capricious/cli`, `shown` and `usd` in `packages/cli/src/render.ts` and `blockedLine` in `packages/cli/src/errors.ts`, with which the bin prints the events, the plans and `StaleStagesError` (#9220 step C5, 2026-12-18, when the engine left the cli; none of them is part of this package's API).
- Same: a path relative to the current folder, `relative(process.cwd(), path)`; dollars to 4 decimals, `amount.toFixed(4)` after a `$`; a blocked stage as `<stage>: blocked (<trigger>): <reason's message>`.
- Changed: nothing.
- A fix to one copy is made in both, and the commit names both files. A third place that prints one of them moves it into one module, designed from what each line prints, not from these copies.
