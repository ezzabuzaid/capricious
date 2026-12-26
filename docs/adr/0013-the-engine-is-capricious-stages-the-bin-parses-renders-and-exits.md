# The engine is @capricious/stages; the bin parses, renders and exits

Status: Accepted 2026-12-18 (backlog #9220, step C5, commit C5.3).

Changed 2026-12-25 (#9178, 06f4a2d): the index (decision 2) also exports the types `PlannedPrune` (the steps of a prune, and the blocked stages whose files it leaves) and `RootPruneEvent` (an event of a prune: one of `@zukhruf/incremental` other than `retain`, a step whose files are kept, or a blocked stage). `Root` gains the methods `planPrune()`, which gives a `PlannedPrune` and writes nothing, and `prune(signal)`, which deletes and gives each `RootPruneEvent` ([ADR 0020](./0020-capricious-prune-deletes-the-free-outputs-that-no-declaration-derives.md)).

Changed 2026-12-25 (#10701, 30ba2e4): the index (decision 2) also exports the types `UndeclaredJudging` (a judge or judge-check stage that the root does not declare and that left paid files), `PaidFiles` (the records of its batch, with a journal or without one, or a journal alone), `UndeclaredReason` (why no declared stage reads them) and `HoldingDecision` (the name and the file of a decision that the reason names). `EstimatedPlan` and `CheckedPlan` gain the required field `undeclared`, a list of `UndeclaredJudging` that is empty in the plan of one declaration.

Changed 2026-12-25 (#8932, d03c0cb): in decision 2's list the type `Check`, the verdict of `plan --check`, is now `PlanCheck`, because a check is now a declaration ([ADR 0019](./0019-a-judge-is-checked-against-a-pass-mark-that-a-check-declares.md)) whose type `Check` is of `@capricious/declarations`. The index gains `CheckResult`, `DecidedMark` and `DecidedPart`, the errors `NoHumanGradesError` and `NoVerdictError`, and the event `checked` of `StagesEvent`. The target of `judge-check` holds a `name`, of an evaluation or a check, in place of `evaluation`.

Changed 2026-12-25 (#10556, 69be649): the index (decision 2) also exports the type `PlannedStep`, a step of `EstimatedPlan` and `CheckedPlan` that can carry `records`, the paths of a batch that is recorded for an up-to-date judge or judge-check stage. Its error classes gain `TwoBatchRecordsError` (a batch's record is at its earlier path and at its path of now) and `BatchRecordNotMovedError` (the system refused to move the record), and `StagesEvent` gains the event `batch-recorded`.

Changed 2026-12-18 (#9220 step C6, [ADR 0015](./0015-the-bin-declares-each-command-by-what-it-opens-on-node-util-parseargs.md)): point 3's "one `parseArgs` per command" is now one runner on `node:util` `parseArgs` that each command declaration goes through (`command.ts`), with the exit codes in one list (`exit.ts`).

Changed 2026-12-26 (#10155): the index (decision 2) also exports `CorruptJudgingError`, a damaged line in the journal of paid replies. It was a `CorruptJournalError` of `@zukhruf/journal` with another message, and is now a class of its own with that error as its cause. The bin (decision 3) prints an error by `report` of `@zukhruf/errors` and knows no class of the engine.

Decision-makers: Ezz, on the design of the C5 split (2026-12-18, through the coordinating session): the package's name `@capricious/stages`, its API (the factories `openRoot(folder)` and `surveyRoot(folder)`, the `Root` type and its methods, the events and the errors), and `@capricious/cli` no longer exporting `ChangeNotSetError` and `SpentSplitError`; the implementer session, on the split of `stages.ts` into modules from the evidence below.

Until this change the engine was a part of the bin. `packages/cli/src` held the stage graph and the stage bodies (`stages.ts`), the plan, run and check policy (`root.ts`, `commands.ts` before C5.2), the output layout (`paths.ts`), the held-out rule (`held-out.ts`), the readers of the stages' files (`files.ts`), the smoke run and the module that each worker loads, beside the argv parser (`cli.ts`) and the lines it prints (`render.ts`). A host that wanted to plan or run a root, a CI script, an Nx executor or a notebook, had only the bin's command line to drive it, and the output lines to read. Since C5.2 the engine prints nothing: `Root` returns values or a stream of `StagesEvent` data, and the bin renders every line. What was left to decide was where the engine lives.

## Decision

1. **The engine is the public package `@capricious/stages`.** It holds every module of the engine: `root.ts` (`openRoot`, `surveyRoot` and the `Root` they give), the stage graph (`stages.ts`, which declares every stage and is the code that every stage lists), the stage bodies (`run-stage.ts`, `judge-stage.ts`, `agreement-stage.ts`, `score-stage.ts`, `operands.ts`, `compare-stage.ts`, `confirm-stage.ts`), their parts (`stage-names.ts`, `declared.ts`, `collection-judge.ts`, `files.ts`, `paths.ts`, `held-out.ts`, `git.ts`), the smoke run, the system module that each worker imports by its URL (`system-module.ts`, `declared-system.ts`), the events (`events.ts`) and the errors (`errors.ts`, under `new ErrorScope('@capricious/stages')`).
2. **Its index exports what a host needs to drive a root and tell its outcomes apart, and nothing else.** `openRoot`, `surveyRoot`, the type `Root`; `Scope`, `Target`, `Reproduction`, `Parallelism`; `EstimatedPlan`, `CheckedPlan`, `Check`, `Failing`, `Blocked`, `Survey`, `FilledQrels`; `StagesEvent`, `SmokeEvent`, `Decided` and the member types a renderer reads (`Warning`, `Means`, `Pair`, `Remedy`, `JudgeEstimate`, `Confirmed`, `Place`, `ConfirmationRecord`); and the error classes of a fixable problem. The stage names, the output layout, `CollectionJudge`, the operands, `fromFile` and the git helper stay inside: no host needs them if no bin exists.
3. **The bin parses, renders and exits.** `@capricious/cli` keeps `cli.ts` (one `parseArgs` per command, the mapping to `Root` calls, `--env-file`, the exit codes), `render.ts` (every line of every event, the plan text and JSON, the list rows), `startup.ts`, its re-exports of the declarations and `StaleStagesError`, the verdict of a failing `plan --check`. It depends on `@capricious/stages`; no package depends on the cli. Its index re-exports nothing of the engine, so a declared file that imports `@capricious/cli` loads no engine module.
4. **The lock's boundary moves with the engine.** The import graph of `stages.ts`, the code of every stage, reaches neither `root.ts` (an edit of the plan and run policy would stale every stage) nor `declared-system.ts` (#8241). `packages/stages/eslint.config.mjs` refuses both imports in every module of the package but `root.ts` and `index.ts`.

This amends [ADR 0002](./0002-a-declared-evaluation-is-evaluations-and-comparisons-run-by-a-runner-that-only-orders-public-pieces.md)'s "The runner only orders them and adds no behaviour": the runner is now a package of its own, `@capricious/stages`, which orders the public pieces; the bin adds no behaviour to it.

## Considered Options

- **DVC's layers in one package.** DVC keeps its `Repo` (reproduce, status, dag, metrics diff) and its command classes in the one Python package `dvc`. It would have kept the bin and the engine in `@capricious/cli`, and a host would still import the package whose bin it does not run, with its argv and rendering code.
- **The Jest shape (chosen).** `jest-cli` parses the command line and exits; `@jest/core` runs the tests and gives the reporters their events. The engine is a package that a host drives with values, and the bin is a thin package over it. With C5.2 the engine already gave data only, so the split moves code and changes no behaviour.
- **The names `pipeline`, `engine` and `core` (refused).** `Pipeline` is the class of `@zukhruf/incremental` that the package builds, and `engine` and `core` name a role, not what the package holds. `stages` is the glossary's word for what a root declares and the package plans and runs.

## Consequences

- Every stage of a root is stale once: the lock fingerprints the modules of each stage's code by their paths, which move from `packages/cli/dist/` to `packages/stages/dist/`, and `stages.ts` is now several modules. A `repro` reruns the automatic stages; the manual judge stages run in no-send mode at 0 requests.
- The brand of each engine error is `@capricious/stages/<name>`, not `@capricious/cli/<name>`. No host caught them by brand.
- `@capricious/cli` no longer exports `ChangeNotSetError` and `SpentSplitError`; a host imports them from `@capricious/stages`.
- Three helpers that name a file, a cost and a blocked stage (`shown`, `usd`, `blockedLine`) are copied in both packages (strike 2, `packages/stages/docs/copied-code.md`).

## Confirmation

- The bin's black-box tests, `packages/cli/src/config.test.ts` and `packages/cli/src/past-version.test.ts`, pass unchanged on the split.
- `packages/stages/src/root.test.ts` drives a root through `openRoot` only, and `packages/stages/src/errors.test.ts` checks that each engine error of another copy of the package is one of this copy.
- `capricious repro --root apps/scifact` with the built bin sends no request, and `capricious plan --check --root apps/scifact` exits 0 after it; the lock's diff changes only module paths and their hashes.
