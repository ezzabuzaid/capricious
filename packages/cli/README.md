# @capricious/cli

This package is the `capricious` bin and the loaders behind it. A root declares its evaluations and comparisons in files: the collections, the systems, the judges, the evaluations and the comparisons, one file for each, in the `collections/`, `systems/`, `judges/`, `evaluations/` and `comparisons/` folders of its srcDir. The bin loads and checks each file, derives the stages of each evaluation and comparison, and runs the stale ones with `@zukhruf/incremental`, which records each stage in the root's lock. It never runs a paid judge by itself ([ADR 0002](../../docs/adr/0002-a-declared-evaluation-is-evaluations-and-comparisons-run-by-a-runner-that-only-orders-public-pieces.md)).

The words in these documents have one meaning each. See the glossary in [GLOSSARY.md](../../GLOSSARY.md).

## Use it

```sh
npm install @capricious/cli
npx capricious list --root <root>
```

`list` loads every evaluation and comparison of the root, and runs no stage. `plan [<name>]` shows which stages will run and why, `score <evaluation>` runs the stale runs and the score, and `report <comparison>` runs the stale stages up to the report page. `repro <stage>` brings one stage that `plan` names up to date, with its stale stages upstream and nothing else. `judge <evaluation>` and `judge-check <evaluation>` send a paid batch, and no other command runs them. `capricious --help` prints every command and option. The recipe [Run a declared evaluation](../../docs/recipes/run-a-declared-evaluation.md) gives the commands, their output and their exit codes.

## Declare a collection

A collection file default-exports a `CollectionLoader`. Import it from the subpath `@capricious/cli/collection`, not from `@capricious/cli`: the loaders of the main entry import the declared files, so a collection file that imports them puts code that no stage tracks into every stage that reads the collection.

```ts
import { CollectionLoader } from '@capricious/cli/collection';
```

The recipe [Load a test collection](./docs/recipes/load-a-test-collection.md) gives the file systems, the layouts and the grade scales.

## Load the declarations in a script

`EvaluationLoader` and `ComparisonLoader` load one declared file by its name, and check it by its shape, as the bin does. A script then calls the public pieces itself ([Load declared evaluations](../../docs/recipes/load-declared-evaluations.md)).

## Errors

| Error                    | When                                                                                                                          |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `DeclarationError`       | A declared file does not load, or its default export does not have the declared shape. It lists each problem of the file.     |
| `UnknownEvaluationError` | No file of `evaluations/` has the name. `known` lists the names that the folder has.                                          |
| `UnknownComparisonError` | No file of `comparisons/` has the name. `known` lists the names that the folder has.                                          |
| `TestCollectionError`    | The parts of a collection do not agree, or a file of its layout is missing. It lists each problem, and names the file system. |

The bin exits 1 with one `capricious: <message>` line for an error that a person can fix, 2 for a wrong command line, and 130 after Ctrl-C ([Exit codes](../../docs/recipes/run-a-declared-evaluation.md#exit-codes)).

## API

```ts
// @capricious/cli
export type {
  Config,
  Evaluation,
  Comparison,
  ManyToOne,
  AllPairs,
  System,
  SystemRef,
  Judge,
};
export class EvaluationLoader {
  constructor(options: { readonly srcDir: string });
  list(): Promise<string[]>;
  load(name: string): Promise<LoadedEvaluation>;
}
export class ComparisonLoader {
  constructor(options: { readonly srcDir: string });
  list(): Promise<string[]>;
  load(name: string): Promise<LoadedComparison>;
}
export class DeclarationError extends Error {}
export class UnknownEvaluationError extends Error {}
export class UnknownComparisonError extends Error {}

// @capricious/cli/collection
export class CollectionLoader<Q = string> {
  readonly kind: 'judged';
  constructor(
    fileSystem: FileSystem & { readonly root: string },
    layout: Layout<Q>,
    scale: GradeScale,
    options: { readonly ignoreIdenticalIds: boolean },
  );
  snapshot(): Promise<string>;
  load(): Promise<LoadedCollection<Q>>; // { snapshot, scale, collection }
}
// A collection that no one graded yet: no qrels file, no scale.
export class TopicsLoader<Q = string> {
  readonly kind: 'topics';
  constructor(
    fileSystem: FileSystem & { readonly root: string },
    layout: Layout<Q>,
    options: { readonly ignoreIdenticalIds: boolean },
  );
  snapshot(): Promise<string>;
  load(): Promise<LoadedTopics<Q>>; // { snapshot, topics }
}
export class TestCollectionError extends Error {}
```

## Documentation

**Recipes of the framework**

- [Declare an evaluation in folders](../../docs/recipes/declare-an-evaluation-in-folders.md)
- [Run a declared evaluation](../../docs/recipes/run-a-declared-evaluation.md)
- [Compare declared evaluations](../../docs/recipes/compare-declared-evaluations.md)
- [A safety rule is a measure and its regression count](../../docs/recipes/a-safety-rule-is-a-measure-and-its-regression-count.md)
- [Load declared evaluations](../../docs/recipes/load-declared-evaluations.md)
- [Export an evaluation's filled qrels](../../docs/recipes/export-filled-qrels.md)

**Recipes of the stages**

- [Load a test collection](./docs/recipes/load-a-test-collection.md)
- [Pool the runs to judge](./docs/recipes/pool-the-runs-to-judge.md)
- [Score the runs of an evaluation](./docs/recipes/score-the-runs-of-an-evaluation.md)
- [Compare the runs of a comparison](./docs/recipes/compare-the-runs-of-a-comparison.md)

**Decisions**

- [ADR 0001](../../docs/adr/0001-the-scifact-evaluation-runs-in-six-targets-and-the-judge-runs-by-hand.md): the SciFact evaluation runs in six targets, and the judge runs by hand.
- [ADR 0002](../../docs/adr/0002-a-declared-evaluation-is-evaluations-and-comparisons-run-by-a-runner-that-only-orders-public-pieces.md): a declared evaluation is evaluations and comparisons, run by a runner that only orders public pieces.
- [ADR 0003](../../docs/adr/0003-a-runs-speed-is-a-json-record-beside-its-trec-run-file.md): a run's speed is a JSON record beside its TREC run file.
- [ADR 0004](../../docs/adr/0004-a-run-answers-its-queries-on-worker-threads-each-with-its-own-system.md): a run answers its queries on worker threads, each with its own system.
- [ADR 0005](../../docs/adr/0005-a-system-gets-each-query-of-its-collection-as-the-layout-read-it.md): a system gets each query of its collection as the layout read it.

**Copied code**

- [Copied code](./docs/copied-code.md)
