# @capricious/stages

This package is the engine of capricious. A root declares its evaluations, comparisons, decisions and checks in files ([`@capricious/declarations`](../declarations)); this package loads and checks them, derives the stages of each one, the runs, the judges, the agreements, the scores, the comparisons, the reports, the confirmations and the verdicts of the checks, and plans, draws, runs and reproduces them with `@zukhruf/incremental`, which records each stage in the root's lock, `capricious.lock.json`. It prints nothing: a plan is a value, and each run gives its events as data for a host to show. The `capricious` bin of [`@capricious/cli`](../cli) is one such host ([ADR 0013](../../docs/adr/0013-the-engine-is-capricious-stages-the-bin-parses-renders-and-exits.md)).

The words in these documents have one meaning each. See the glossary in [GLOSSARY.md](../../GLOSSARY.md).

## Use it

```sh
npm install @capricious/stages
```

```ts
import { openRoot } from '@capricious/stages';

const root = await openRoot('apps/scifact');
const plan = await root.plan({ kind: 'root' }, 'check');
if (!plan.check.ok) process.exitCode = 1;
for await (const event of root.reproduce(
  { kind: 'every' },
  { workers: 1, concurrency: 4 },
  AbortSignal.timeout(3_600_000),
))
  console.log(event.type);
```

`openRoot(folder)` loads every declaration of the root and finds the held-out and confirmed splits; it rejects with an `AggregateError` of the `DeclarationError`s when a file does not load. A comparison or a decision whose only problems are its evaluation's has its own `DeclarationError` there, whose `cause` is the error of the evaluation. `surveyRoot(folder)` loads what it can and gives the failures of the rest, as `capricious list` shows them. When the root declares a decision and the folder of a collection is not there, both reject with the `DeclarationError` of the collection's file, as the held-out splits are found by the data; with no decision, a method that reads the collection, such as `plan` or `qrels`, rejects with it. When a `judgeLayout` lacks a query or a document of its split and its judge or judge-check stage is stale, `plan` without `'check'` and each method that reads the judge's grades reject with the `DeclarationError` of the collection's file, before a stage runs. `openRoot` loads no split. When a record of a held-out split's declaration confirmed other data, each method that needs the stages loads the split to compare the queries, and blocks its confirm stage when it does not load; `plan` with `'check'` loads none and names that stage as not checked.

## Plan and run

- `plan(scope, 'estimate')` gives the steps that a run would take, each held judge stage with its `JudgeEstimate` once the runs that it pools are up to date (a free count of the provider; a judge check pools none), the stages that cannot run now (`Blocked`, [ADR 0014](../../docs/adr/0014-a-stage-that-cannot-run-now-is-left-out-and-named-in-the-plan.md)) and the confirmed splits. A judge stage that is up to date while a batch is recorded for it has the `records` of it (`PlannedStep`), and a run that skips the stage gives a `batch-recorded` event: nothing reads that batch until a change makes the stage stale. A judge stage that the root no longer declares, and that left a recorded batch or paid replies, is in `undeclared` of the root's plan (`UndeclaredJudging`): its files, and whether a decision holds its split out or confirmed it. The plan of one declaration has none. `plan(scope, 'check')` reads no collection and gives the verdict of the lock, `PlanCheck`, failing on each stale or blocked automatic stage ([ADR 0010](../../docs/adr/0010-plan-check-fails-when-an-automatic-stage-is-stale.md)). The scope is the root or one declaration by its name.
- `graph(scope)` is the stage graph, `qrels(evaluation, split)` the filled qrels that a score computes.
- `run(target, parallelism, signal)` brings the stages of one kind of one declaration up to date (`Target`); only a `judge` or `judge-check` target sends paid requests. `reproduce(selection, parallelism, signal)` brings one stage, or every stale automatic stage, up to date, and runs a judge stage only when it sends no request; the stages that read its grades then run once more. `confirm(decision, …)` confirms a decision's change on each held-out split and ends with `Decided`; when no batch is recorded for the split's judge, it first writes the replies in the judge's journal to a judgments file, as its record is final, and when one is recorded and a pair that the split's judge stage pools has no grade, one of another decision's systems too, it refuses with a `PendingRequestsError`. `diff(comparison, at, …)` compares each system as it runs now with its run file at a revision, outside the lock. `smoke(evaluation, limit, …)` runs a few queries and writes nothing.
- `run` and `reproduce` go on past a stage that fails with an operational error: a `failed` event has its error, an `upstream-failed` event names a stage that did not start, and at the end the call rejects with the one `StageFailedError`, or with a `StagesFailedError` that holds each. A `judge` or `judge-check` target sends the requests of each split inside the budget of that split, also after another split failed; a split with no budget is sent with no limit, as when no split fails. Any other error of a stage is a bug and ends the call at once, with the failures before it, and so does an error of the engine's own work, such as a lock that cannot be written after a stage. An abort ends it with the reason of the signal alone. `confirm` and `diff` reject at the first stage that fails.
- `planPrune()` gives what a prune would do (`PlannedPrune`), and `prune(signal)` does it: it deletes the outputs that no declaration derives any more: only those that are free to make again, or that nothing reads any more, and that have the bytes that the lock records. A run file, a judgment, a judge check and a decision record stay, and so do the scores and the agreement of a held-out split until a record of the declared decision confirms the split's data as it is now. A blocked stage is declared, so its files stay, and both name it when the lock has an entry of it. `prune` gives each `RootPruneEvent` as it happens and reads none ahead, so a host that leaves the loop loses no later file ([ADR 0020](../../docs/adr/0020-capricious-prune-deletes-the-free-outputs-that-no-declaration-derives.md)).
- A judge-check stage sends every pair that the collection's qrels grade, a 0 too, but those that a check holds with the same request. It reads no run, so a new system or a new run costs nothing there. A collection of `NoGrades` has no such stage, and a `judge-check` target of its evaluation is refused with a `NoHumanGradesError`. A split that a decision holds out has no such stage and no agreement stage, as its confirmation reads neither ([ADR 0007](../../docs/adr/0007-a-decision-confirms-one-change-once-on-a-held-out-split.md)).
- A check (`Check` of `@capricious/declarations`) names a judge, the splits that it must answer and the most wrong answers that it passes with. It shares the judge-check stage of each split and judge with the evaluations, so a pair is paid for once, and adds one automatic stage that sends nothing, `check:<check>`, which writes the `CheckResult` to `checks/<check>.json` of the outDir. A `judge-check` target of a check refuses a mark whose `of` is not the number that the data holds before it sends, then gives a `checked` event with the result, and ends with the failure of its judge-check stage when a pair got no grade. A mark is in the definition of `check:<check>` only, so a new one decides again and sends nothing. A part on a split that a decision holds out does not load.
- When an evaluation declares `slices`, its score stage gives a `slice-scored` event for each, after the events of the whole split: `{ scores, folder }`, where `scores` (`SliceScores`) holds the counts and the runs' values, or the reason why the slice has no score. A `slice-agreement` event follows the `agreement` event, unless a slice names a column that the files lack or a value that no row has, which fails the agreement stage, and the `verdicts` event has `slices` (`ComparedSlice`), each with a difference and no test ([ADR 0022](../../docs/adr/0022-a-slice-of-a-collection-is-scored-beside-the-whole-and-decides-nothing.md)).
- A judge or judge-check stage keeps each reply in a journal under `.journal/` of the outDir as it arrives. When its process dies, the next one gives a `judging-resumed` event, attaches to the batch that the provider still runs, or else writes the replies to a judgments file, and sends only the pairs that have no grade. The batch's record, `<judge>.batch.json`, is beside the journal, so it is no output of the stage; one that an earlier version left with the judgments is moved there at the next start. When no batch is recorded, `plan` counts the replies of such a journal, and it writes nothing ([ADR 0018](../../docs/adr/0018-the-judge-stage-keeps-each-paid-reply-in-a-journal-and-settles-it-at-the-next-start.md)).
- Each run method returns an `AsyncIterable` of `StagesEvent` (or `SmokeEvent`) for `for await`. Every path in an event is absolute. A run stage that fails on its queries gives a `queries-failed` event with the reason of each before the run rejects; the message of the error lists the first 20, and `unlisted` is how many it leaves out. A smoke run gives a `smoke-queries-failed` event in the same way, with the run stage that it samples. A system that fails ends it with an error that names the system and the split and has the failure as its `cause`, as the engine's `StageFailedError` does for a stage. A host that leaves the loop early waits for the stage in flight, which is recorded when it succeeds, and no later stage starts. To leave sooner, abort the `signal` before the `break`. A host that drives `next()` by hand leaves with the iterator's `return()`, which does the same as a `break`, also while a `next()` still waits: that `next()` then ends with `done`. A later failure of the run gives that host no error, but an error of the engine's own work, such as a lock that cannot be written after the stage, comes out of its `break`: the next run starts that stage again. A `smoke` has no stage and records nothing: its `break` returns at once, aborts the queries in flight and asks no other query, and no later failure comes out of it. A system can still be ending after that `break`: to wait for the queries in flight and the disposal, abort the `signal` and read to the end instead.

## Errors

The errors that a person can fix, each with one line of message, under `ErrorScope('@capricious/stages')`, so an error of another copy of the package is one of this copy.

| Error                      | When                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UnknownNameError`         | No evaluation, comparison, decision or check of the root has the name.                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `UnknownStageError`        | `reproduce` names a stage that the root does not declare.                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `BlockedStageError`        | A run targets a stage that cannot run now; it lists each `Blocked`.                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `PaidStageError`           | `reproduce` names a judge stage that would send a paid batch or paid calls.                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `PendingRequestsError`     | A judge stage in no-send mode has requests to send, or `confirm` would decide without the grades of the batch that is recorded for the split's judge.                                                                                                                                                                                                                                                                                                                                                               |
| `NoJudgeError`             | `judge` or `judge-check` of an evaluation that declares no judge ([ADR 0011](../../docs/adr/0011-an-evaluation-of-complete-qrels-declares-no-judge.md)).                                                                                                                                                                                                                                                                                                                                                            |
| `NoHumanGradesError`       | `judge-check` of an evaluation whose collection no person graded (`NoGrades`).                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `IncompleteJudgingError`   | A pair that `judge` or `judge-check` sent got no grade. The other grades are written, the next split is judged too, and the next run sends only the pairs with no grade.                                                                                                                                                                                                                                                                                                                                            |
| `NoVerdictError`           | `judge-check` of a check some of whose pairs have no grade of the judge, when no stage of it failed.                                                                                                                                                                                                                                                                                                                                                                                                                |
| `OverBudgetError`          | The high estimate of a send is above the lowest budget of its evaluations and checks; nothing is sent.                                                                                                                                                                                                                                                                                                                                                                                                              |
| `UngradedTopicsError`      | A score of a collection that no one graded, before the judge graded a pair.                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `ChangeNotSetError`        | Why a decision whose `confirm.change` is not set has no confirm stage.                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `SpentSplitError`          | A held-out split whose data (its key), or some of whose queries, a whole record of another declaration confirmed. It is the reason of a `Blocked` confirm stage; a record that appears after the stages were declared fails that stage when it runs.                                                                                                                                                                                                                                                                |
| `ShallowRepositoryError`   | Why an open confirm stage cannot run in a shallow clone, whose history can lack the record of a spent split.                                                                                                                                                                                                                                                                                                                                                                                                        |
| `OtherRepositoryError`     | `GIT_DIR` names another repository than the root's folder is in, or that folder is in none.                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `MissingRepositoryError`   | `GIT_DIR` leads to no repository from the folder of the process.                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `UnresolvedOperandError`   | A comparison's past operand names a revision that lacks its run file.                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `MissingSpeedRecordError`  | A report of a past revision that lacks the speed record.                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `NothingToDiffError`       | `diff` of a comparison whose every operand is a past run file: no system runs now to compare.                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `CorruptJudgingError`      | The journal of a stopped judge has a damaged line. Nothing is sent, the file stays, and the refusal of `@zukhruf/journal` is its cause.                                                                                                                                                                                                                                                                                                                                                                             |
| `TwoBatchRecordsError`     | A judge stage has a record of its batch at the path of now and at that of an earlier version. Nothing is sent; a person keeps the one of the batch that runs.                                                                                                                                                                                                                                                                                                                                                       |
| `BatchRecordNotMovedError` | The file system refuses to move the record of an earlier version. Nothing is sent, the record stays, and the refusal is its cause.                                                                                                                                                                                                                                                                                                                                                                                  |
| `StartOutcomeUnknownError` | The start of a judge's batch failed in a way that a person can act on, and the batch may exist, such as after a 500 or a dropped socket. The record of the start stays, and the refusal is its cause; `plan` gives the way out.                                                                                                                                                                                                                                                                                     |
| `UncollectedBatchError`    | A batch is recorded for a judge that now sends one call for each request, and a pair has no grade. Nothing is sent, and the record and the journal stay; the message gives the two ways out.                                                                                                                                                                                                                                                                                                                        |
| `FileContentError`         | A file that its format refuses, by name, with the refusal as its cause; or what blocks a confirm stage: what does not read, a record with no place, or what keeps the stage from one of its outputs (its record, the runs, the scores or the grades). A stale run stage that cannot write in the folder of its runs or journals fails with it too. `confirm` of a confirmed split rejects with it too when the file of the split's record cannot be read for want of permission; nothing is written over that file. |

## API

`etc/stages.api.md` is the full report. In short:

```ts
export function openRoot(folder: string): Promise<Root>;
export function surveyRoot(folder: string): Promise<Survey>;
export type Root = {
  plan(scope: Scope, mode: 'estimate'): Promise<EstimatedPlan>;
  plan(scope: Scope, mode: 'check'): Promise<CheckedPlan>;
  graph(scope: Scope): Promise<StageGraph>;
  qrels(evaluation: string, split: string | undefined): Promise<FilledQrels>;
  run(
    target: Target,
    parallelism: Parallelism,
    signal: AbortSignal,
  ): AsyncIterable<StagesEvent>;
  reproduce(
    selection: Reproduction,
    parallelism: Parallelism,
    signal: AbortSignal,
  ): AsyncIterable<StagesEvent>;
  confirm(
    decision: string,
    parallelism: Parallelism,
    signal: AbortSignal,
  ): AsyncIterable<StagesEvent | Decided>;
  diff(
    comparison: string,
    at: string,
    parallelism: Parallelism,
    signal: AbortSignal,
  ): AsyncIterable<StagesEvent>;
  smoke(
    evaluation: string,
    limit: number,
    parallelism: Parallelism,
    signal: AbortSignal,
  ): AsyncIterable<SmokeEvent>;
  planPrune(): Promise<PlannedPrune>;
  prune(signal: AbortSignal): AsyncGenerator<RootPruneEvent>;
};
export type Scope = { kind: 'root' } | { kind: 'declaration'; name: string };
export type Parallelism = { workers: number; concurrency: number };
```

## Documentation

**Recipes of the stages**

- [Pool the runs to judge](./docs/recipes/pool-the-runs-to-judge.md)
- [Score the runs of an evaluation](./docs/recipes/score-the-runs-of-an-evaluation.md)
- [Compare the runs of a comparison](./docs/recipes/compare-the-runs-of-a-comparison.md)
- [Run a declared evaluation](../../docs/recipes/run-a-declared-evaluation.md)
- [Check a judge against a pass mark](../../docs/recipes/check-a-judge-against-a-pass-mark.md)

**Decisions**

- [ADR 0002](../../docs/adr/0002-a-declared-evaluation-is-evaluations-and-comparisons-run-by-a-runner-that-only-orders-public-pieces.md): a declared evaluation is evaluations and comparisons, run by a runner that only orders public pieces.
- [ADR 0010](../../docs/adr/0010-plan-check-fails-when-an-automatic-stage-is-stale.md): `plan --check` fails when an automatic stage is stale.
- [ADR 0013](../../docs/adr/0013-the-engine-is-capricious-stages-the-bin-parses-renders-and-exits.md): the engine is `@capricious/stages`; the bin parses, renders and exits.
- [ADR 0014](../../docs/adr/0014-a-stage-that-cannot-run-now-is-left-out-and-named-in-the-plan.md): a stage that cannot run now is left out and named in the plan.
- [ADR 0019](../../docs/adr/0019-a-judge-is-checked-against-a-pass-mark-that-a-check-declares.md): a judge is checked against a pass mark that a check declares.
- [ADR 0020](../../docs/adr/0020-capricious-prune-deletes-the-free-outputs-that-no-declaration-derives.md): `capricious prune` deletes the free outputs that no declaration derives.
- [ADR 0022](../../docs/adr/0022-a-slice-of-a-collection-is-scored-beside-the-whole-and-decides-nothing.md): a slice of a collection is scored beside the whole and decides nothing.

**Copied code**

- [Copied code](./docs/copied-code.md)
