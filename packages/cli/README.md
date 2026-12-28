# @capricious/cli

This package is the `capricious` bin. The declarations and their loaders are in [`@capricious/declarations`](../declarations), which it re-exports, so a root imports them from `@capricious/cli` and `@capricious/cli/collection`. A root declares its evaluations, comparisons, decisions and checks in files: the collections, the systems, the judges, the evaluations, the comparisons, the decisions and the checks, one file for each (a file of `systems/` can also export several systems), in the `collections/`, `systems/`, `judges/`, `evaluations/`, `comparisons/`, `decisions/` and `checks/` folders of its srcDir. The bin parses the command line, prints each line and sets the exit code; the engine is [`@capricious/stages`](../stages), which loads and checks each file, derives the stages of each evaluation, comparison, decision and check, and runs the stale ones with `@zukhruf/incremental`, which records each stage in the root's lock, and gives each run's events as data that the bin renders ([ADR 0013](../../docs/adr/0013-the-engine-is-capricious-stages-the-bin-parses-renders-and-exits.md)). It never runs a paid judge by itself ([ADR 0002](../../docs/adr/0002-a-declared-evaluation-is-evaluations-and-comparisons-run-by-a-runner-that-only-orders-public-pieces.md)).

The words in these documents have one meaning each. See the glossary in [GLOSSARY.md](../../GLOSSARY.md).

## Use it

```sh
npm install @capricious/cli @capricious/collections
npx capricious list --root <root>
```

`list` loads every evaluation, comparison, decision and check of the root, and runs no stage. `plan [<name>]` shows which stages will run and why, `score <evaluation>` runs the stale runs and the score, and `report <comparison>` runs the stale stages up to the report page. `plan --check` exits 1 when an automatic stage is stale or cannot run now, so a CI step fails on a stale lock ([ADR 0010](../../docs/adr/0010-plan-check-fails-when-an-automatic-stage-is-stale.md), [Check the lock in CI](../../docs/recipes/run-a-declared-evaluation.md#check-the-lock-in-ci)). `repro <stage>` brings one stage that `plan` names up to date, with its stale stages upstream, including a judge or judge-check stage that would send 0 requests, run in no-send mode (#8387), and nothing else; `repro` with no stage brings every stale automatic stage of the root up to date the same way, as `dvc repro` does, and is the command that `plan --check` names (#8280). When a system fails on more than 20 queries, the error lists the first 20 and counts the rest; `run --json` and `repro --json` print every failed query with its reason ([The failed queries of a run](../../docs/recipes/run-a-declared-evaluation.md#the-failed-queries-of-a-run)). `prune` deletes the outputs that no declaration derives any more, such as the verdicts and the page of a deleted comparison, and never a run file, a judgment, a judge check or a decision record, nor the scores of a held-out split that no record confirmed; `prune --dry-run` lists them first and deletes nothing ([ADR 0020](../../docs/adr/0020-capricious-prune-deletes-the-free-outputs-that-no-declaration-derives.md), [Delete the outputs of a stage that is gone](../../docs/recipes/run-a-declared-evaluation.md#delete-the-outputs-of-a-stage-that-is-gone)). A comparison's past version `{ system, at }` names a commit sha or a tag; `diff <comparison> --at <revision>` compares each system as it runs now with its run file at a revision that moves, such as `HEAD`, outside the lock (#8777, [A comparison with the run file at HEAD](../../docs/recipes/compare-declared-evaluations.md#a-comparison-with-the-run-file-at-head)). `judge <evaluation>` and `judge-check <evaluation or check>` send paid requests, and no other command sends one; an evaluation whose collection's qrels are complete declares no pool and no judge, has no judge stage, and both commands refuse it ([ADR 0011](../../docs/adr/0011-an-evaluation-of-complete-qrels-declares-no-judge.md)). After the check, `judge-check <evaluation>` runs the free stage `agreement:<collection>@<split>/<judge>`, which writes how far the judge agrees with the people's grades to `agreements/<collection>/<split>/<judge>.json` ([GLOSSARY](../../GLOSSARY.md), "Agreement"). `judge-check <check>` asks the judge for the pairs of a check's parts and decides by the pass marks that the check declares: it exits 0 when the judge passes, 3 when it is over a mark and 1 when a pair has no grade ([ADR 0019](../../docs/adr/0019-a-judge-is-checked-against-a-pass-mark-that-a-check-declares.md), [Check a judge against a pass mark](../../docs/recipes/check-a-judge-against-a-pass-mark.md)). `confirm <decision>` confirms a decision's change against its baseline once on each held-out split, under the rule declared before, writes `decisions/<decision>/<split>.<key>.json`, and exits 0 when every split ships and 3 when one does not; a split is spent by its first confirmation, for every decision of the collection ([ADR 0007](../../docs/adr/0007-a-decision-confirms-one-change-once-on-a-held-out-split.md), [Confirm a decision](../../docs/recipes/confirm-a-decision.md)). `datasets [args...]` starts the `capricious-datasets` command of the [`@capricious/datasets`](../datasets) that the project of the current folder installs, with every argument as it is, so `capricious datasets build` builds its datasets; install that package beside this one, which does not depend on it. Windows cannot replace a process, so run `npx capricious-datasets` there ([ADR 0015](../../docs/adr/0015-the-bin-declares-each-command-by-what-it-opens-on-node-util-parseargs.md)). `capricious --help` prints every command, option and exit code (`exit` in `src/exit.ts`). The recipe [Run a declared evaluation](../../docs/recipes/run-a-declared-evaluation.md) gives the commands, their output and their exit codes.

## Declare a collection

A collection file default-exports a `CollectionLoader`. Import it from the subpath `@capricious/cli/collection`, not from `@capricious/cli`: the loaders of the main entry import the declared files, so a collection file that imports them puts code that no stage tracks into every stage that reads the collection.

```ts
import {
  CollectionLoader,
  HumanGrades,
  NoGrades,
} from '@capricious/cli/collection';
```

A `CollectionLoader` composes where the files are (a file system), how each split lays them out (a layout), and what a split holds (its grades part): `new HumanGrades(scale)` of a collection that people graded, or `new NoGrades()` of one that no one graded yet ([ADR 0012](../../docs/adr/0012-a-collection-loader-composes-its-file-system-its-layout-and-its-grades.md)).

The recipe [Load a test collection](./docs/recipes/load-a-test-collection.md) gives the file systems, the layouts, the grade scales and the splits. A collection declares its splits, and each split is run, judged and scored in stages and folders of its own ([ADR 0006](../../docs/adr/0006-a-collection-declares-its-splits.md)).

An evaluation can declare `slices`, parts of its collection by the columns of the rows. `score` prints each one after the whole split, and `compare`, `report`, `judge-check` and `confirm` describe it with no test ([A part of the collection, scored apart](../../docs/recipes/declare-an-evaluation-in-folders.md#a-part-of-the-collection-scored-apart), [ADR 0022](../../docs/adr/0022-a-slice-of-a-collection-is-scored-beside-the-whole-and-decides-nothing.md)).

## Load the declarations in a script

`EvaluationLoader`, `ComparisonLoader`, `DecisionLoader` and `CheckLoader` load one declared file by its name, and check it by its shape, as the bin does. A script then calls the public pieces itself ([Load declared evaluations](../../docs/recipes/load-declared-evaluations.md)).

## Errors

| Error                               | When                                                                                                                                                                                                                                      |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DeclarationError`                  | A declared file does not load, its default export does not have the declared shape, a collection file names a folder that is not there, or its `judgeLayout` lacks a query or a document of its split. It lists each problem of the file. |
| `UnknownEvaluationError`            | No file of `evaluations/` has the name. `known` lists the names that the folder has.                                                                                                                                                      |
| `UnknownComparisonError`            | No file of `comparisons/` has the name. `known` lists the names that the folder has.                                                                                                                                                      |
| `UnknownDecisionError`              | No file of `decisions/` has the name. `known` lists the names that the folder has.                                                                                                                                                        |
| `UnknownCheckError`                 | No file of `checks/` has the name. `known` lists the names that the folder has.                                                                                                                                                           |
| `TestCollectionError`               | The parts of a collection do not agree, a file of its layout is missing, or the layout refuses what a file holds. It lists each problem, and names the file system.                                                                       |
| `UnknownSplitError`                 | A loader's `load(split)`, or `qrels --split`, names a split that the collection does not declare, or `qrels` names none of a collection of more than one. `known` lists the splits.                                                       |
| `OtherRepositoryError`              | A comparison names a revision, and `GIT_DIR` names another repository than the root's folder is in, or that folder is in none.                                                                                                            |
| `MissingRepositoryError`            | A comparison names a revision, and `GIT_DIR` leads to no repository from the folder of the process.                                                                                                                                       |
| `FileNotFoundError` (`@zukhruf/fs`) | The srcDir of a loader does not exist or is a file, or a declared folder is a file or a link whose target is gone. `root` is that folder.                                                                                                 |

The errors of the engine, such as `ChangeNotSetError` (a decision whose `confirm.change` is not set) and `SpentSplitError` (a held-out split that another declaration confirmed), are `@capricious/stages`'s ([its errors](../stages/README.md#errors)). The bin exits 1 with `capricious: <message>`, on one or more lines, for an error that a person can fix (also a stale or blocked automatic stage under `plan --check`, and a blocked automatic stage under `repro`), 2 for a wrong command line, 3 when `confirm` decides that a held-out split does not ship or `judge-check <check>` finds the judge over a pass mark, and it dies by SIGINT after Ctrl-C: the codes are `exit` in `src/exit.ts`, which `capricious --help` lists ([Exit codes](../../docs/recipes/run-a-declared-evaluation.md#exit-codes)).

## API

Each entry also exports the types of `@capricious/declarations` and `@capricious/assessor` that a declared file names, such as `GradeScale` and `Judge`. It exports no type of `@capricious/collections`: `Layout`, `Topics` and `TestCollection` come from that package, as do the layouts that a collection file builds, such as `MtebLayout`. So a root that declares a collection lists `@capricious/collections` beside `@capricious/cli` in its dependencies. A root that builds the prompt of a judge, such as `UmbrelaJudge`, also lists `@capricious/assessor`. The full lists are [cli.api.md](./etc/cli.api.md) and [cli.collection.api.md](./etc/cli.collection.api.md). A type of a `@zukhruf` package, such as `Measure`, comes from that package. A root that emits declarations and exports a value whose type it takes from a loaded or annotated declaration also depends on the package of that type: `@capricious/collections` for a layout or the topics of a split, `@zukhruf/evals` for a measure or a decision rule, `@zukhruf/retrieval` for a query type, `@zukhruf/batch` for a judge's sending.

```ts
// @capricious/cli
export type {
  Config,
  Evaluation, // JudgedEvaluation | UnjudgedEvaluation, told apart by its judge
  JudgedEvaluation, // with its pool, its judge and an optional budget
  UnjudgedEvaluation, // of complete qrels: no pool, no judge (ADR 0011)
  Comparison,
  Decision,
  Check, // one judge, the splits it must answer, a pass mark for each
  ManyToOne,
  AllPairs,
  System,
  SystemRef,
  Judge, // of @capricious/assessor
};
export class EvaluationLoader {
  readonly srcDir: string;
  constructor(options: { readonly srcDir: string });
  list(): Promise<string[]>;
  load(name: string): Promise<LoadedEvaluation>;
}
// A judged one holds the file of its judge.
export type LoadedEvaluation =
  JudgedLoadedEvaluation | UnjudgedLoadedEvaluation;
export class ComparisonLoader {
  constructor(options: { readonly evaluations: EvaluationLoader });
  list(): Promise<string[]>;
  load(name: string): Promise<LoadedComparison>;
}
export class DecisionLoader {
  constructor(options: { readonly evaluations: EvaluationLoader });
  list(): Promise<string[]>;
  load(name: string): Promise<LoadedDecision>;
}
export class CheckLoader {
  constructor(options: { readonly srcDir: string });
  list(): Promise<string[]>;
  load(name: string): Promise<LoadedCheck>;
}
export class DeclarationError extends Error {}
export class UnknownEvaluationError extends Error {}
export class UnknownComparisonError extends Error {}
export class UnknownDecisionError extends Error {}
export class UnknownCheckError extends Error {}
export class OtherRepositoryError extends Error {}
export class MissingRepositoryError extends Error {}

// @capricious/cli/collection
export type Splits = readonly [string, ...string[]];
export type GradesName = 'HumanGrades' | 'NoGrades';
export class CollectionLoader<
  Q = string,
  const T extends Splits = Splits,
  G extends GradesName = GradesName,
> {
  readonly splits: T; // the literal tuple, so a comparison's split type-checks
  readonly grades: CollectionGrades<G>;
  constructor(
    fileSystem: FileSystem & { readonly root: string },
    layout: (split: T[number]) => Layout<Q>,
    grades: CollectionGrades<G>, // new HumanGrades(scale) or new NoGrades()
    options: {
      readonly ignoreIdenticalIds: boolean;
      readonly splits: T;
      // The texts that a judge reads, when they are not those of layout.
      readonly judgeLayout?: (split: T[number]) => Layout<JudgedQuery>;
    },
  );
  layout(split: T[number]): Layout<Q>;
  judgeLayout(split: T[number]): Layout<JudgedQuery> | undefined;
  snapshot(): Promise<string>; // one for every split
  peopleGraded(): readonly CollectionLoader<Q, T, 'HumanGrades'>[];
  // HumanGrades: { snapshot, scale, collection }; NoGrades: { snapshot, topics }
  load(split: T[number]): Promise<LoadedSplit<Q, G>>;
  // The named columns of the rows that load reads, which a slice reads.
  readColumns(split: T[number], names: ColumnNames): Promise<ColumnsData>;
}
// People graded the collection: its qrels, checked on the scale.
export class HumanGrades implements CollectionGrades<'HumanGrades'> {
  readonly name: 'HumanGrades';
  readonly scale: GradeScale;
  constructor(scale: GradeScale);
}
// No one graded the collection yet: no qrels file, no scale.
export class NoGrades implements CollectionGrades<'NoGrades'> {
  readonly name: 'NoGrades';
}
export class TestCollectionError extends Error {}
export class UnknownSplitError extends Error {}
```

## Documentation

**Recipes of the framework**

- [Declare an evaluation in folders](../../docs/recipes/declare-an-evaluation-in-folders.md)
- [Run a declared evaluation](../../docs/recipes/run-a-declared-evaluation.md)
- [Compare declared evaluations](../../docs/recipes/compare-declared-evaluations.md)
- [A safety rule is a measure and its regression count](../../docs/recipes/a-safety-rule-is-a-measure-and-its-regression-count.md)
- [Load declared evaluations](../../docs/recipes/load-declared-evaluations.md)
- [Export an evaluation's filled qrels](../../docs/recipes/export-filled-qrels.md)
- [Confirm a decision](../../docs/recipes/confirm-a-decision.md)
- [Check a judge against a pass mark](../../docs/recipes/check-a-judge-against-a-pass-mark.md)

**Recipes of the stages**

- [Load a test collection](./docs/recipes/load-a-test-collection.md)
- [Pool the runs to judge](../stages/docs/recipes/pool-the-runs-to-judge.md)
- [Score the runs of an evaluation](../stages/docs/recipes/score-the-runs-of-an-evaluation.md)
- [Compare the runs of a comparison](../stages/docs/recipes/compare-the-runs-of-a-comparison.md)

**Decisions**

- [ADR 0001](../../docs/adr/0001-the-scifact-evaluation-runs-in-six-targets-and-the-judge-runs-by-hand.md): the SciFact evaluation runs in six targets, and the judge runs by hand.
- [ADR 0002](../../docs/adr/0002-a-declared-evaluation-is-evaluations-and-comparisons-run-by-a-runner-that-only-orders-public-pieces.md): a declared evaluation is evaluations and comparisons, run by a runner that only orders public pieces (superseded in part by [ADR 0010 of `@capricious/collections`](../collections/docs/adr/0010-a-test-collection-is-a-package-of-its-own-above-the-scorer.md)).
- [ADR 0003](../../docs/adr/0003-a-runs-speed-is-a-json-record-beside-its-trec-run-file.md): a run's speed is a JSON record beside its TREC run file.
- [ADR 0004](../../docs/adr/0004-a-run-answers-its-queries-on-worker-threads-each-with-its-own-system.md): a run answers its queries on worker threads, each with its own system.
- [ADR 0005](../../docs/adr/0005-a-system-gets-each-query-of-its-collection-as-the-layout-read-it.md): a system gets each query of its collection as the layout read it (superseded in part by [ADR 0010 of `@capricious/collections`](../collections/docs/adr/0010-a-test-collection-is-a-package-of-its-own-above-the-scorer.md) and by [its ADR 0011](../collections/docs/adr/0011-one-row-format-reads-and-writes-the-row-of-a-query-and-of-a-document.md)).
- [ADR 0006](../../docs/adr/0006-a-collection-declares-its-splits.md): a collection declares its splits (superseded in part by ADR 0012 and by [ADR 0010 of `@capricious/collections`](../collections/docs/adr/0010-a-test-collection-is-a-package-of-its-own-above-the-scorer.md)).
- [ADR 0007](../../docs/adr/0007-a-decision-confirms-one-change-once-on-a-held-out-split.md): a decision confirms one change once on a held-out split.
- [ADR 0008](../../docs/adr/0008-a-run-asks-a-query-again-after-a-transient-failure.md): a run asks a query again after a transient failure.
- [ADR 0009](../../docs/adr/0009-a-run-resumes-from-a-journal-keyed-by-its-stage-fingerprint.md): a run resumes from a journal keyed by its stage's fingerprint.
- [ADR 0010](../../docs/adr/0010-plan-check-fails-when-an-automatic-stage-is-stale.md): `plan --check` fails when an automatic stage is stale.
- [ADR 0011](../../docs/adr/0011-an-evaluation-of-complete-qrels-declares-no-judge.md): an evaluation of complete qrels declares no judge (superseded in part by ADR 0012).
- [ADR 0012](../../docs/adr/0012-a-collection-loader-composes-its-file-system-its-layout-and-its-grades.md): a collection loader composes its file system, its layout and its grades.
- [ADR 0013](../../docs/adr/0013-the-engine-is-capricious-stages-the-bin-parses-renders-and-exits.md): the engine is `@capricious/stages`; the bin parses, renders and exits.
- [ADR 0015](../../docs/adr/0015-the-bin-declares-each-command-by-what-it-opens-on-node-util-parseargs.md): the bin declares each command by what it opens, on `node:util` `parseArgs`.
- [ADR 0014](../../docs/adr/0014-a-stage-that-cannot-run-now-is-left-out-and-named-in-the-plan.md): a stage that cannot run now is left out and named in the plan.
- [ADR 0018](../../docs/adr/0018-the-judge-stage-keeps-each-paid-reply-in-a-journal-and-settles-it-at-the-next-start.md): the judge stage keeps each paid reply in a journal and settles it at the next start.
- [ADR 0019](../../docs/adr/0019-a-judge-is-checked-against-a-pass-mark-that-a-check-declares.md): a judge is checked against a pass mark that a check declares.
- [ADR 0020](../../docs/adr/0020-capricious-prune-deletes-the-free-outputs-that-no-declaration-derives.md): `capricious prune` deletes the free outputs that no declaration derives.
- [ADR 0022](../../docs/adr/0022-a-slice-of-a-collection-is-scored-beside-the-whole-and-decides-nothing.md): a slice of a collection is scored beside the whole and decides nothing.

**Copied code**

- [Copied code](./docs/copied-code.md)
