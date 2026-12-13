# @capricious/run

This package runs the systems under test on every query of a test collection. `Runner` asks each system, a ready `Retriever` of `@zukhruf/retrieval`, for the passages of each query, and gives one `Run` of `@zukhruf/evals/ranking` for each system: the documents that its passages come from, each once, with the score of its best passage (MaxP). Beside each run it gives the ms of each query's retrieve and the wall ms of all of them.

The words in these documents have one meaning each. See the glossary in [GLOSSARY.md](../../GLOSSARY.md).

## Use it

```sh
npm install @capricious/run
```

`new Runner({ depth, concurrency }).run(collection, systems, { signal })` runs the systems one after another. `depth` is how many passages it asks each system for, and `concurrency` bounds the retrievals of one system at once. `answer()` gives one query's outcome and `assemble()` a run from the outcomes of its queries, so a host that answers the queries elsewhere, such as the worker threads of `@capricious/cli` ([ADR 0004](../../docs/adr/0004-a-run-answers-its-queries-on-worker-threads-each-with-its-own-system.md)), builds the same run. The recipe [Run several systems](./docs/recipes/run-several-systems.md) gives the full program.

## Errors

| Error           | When                                                                                                                                                                                   |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RunError`      | A query of a system failed, or a system answered with a source that the corpus does not hold. `failures` maps each system to its failed queries and their reasons. No run is returned. |
| `signal.reason` | The signal aborted the run: no further query starts, and the run rejects with the signal's reason once the retrievals in flight have settled.                                          |

## What the package does not do

- **It does not index the corpus.** Each retriever must already hold the indexed corpus. The `capricious` bin of `@capricious/cli` builds each system from its declared file.
- **It writes no file.** A run file is `new TrecRun().stringify(run)` of `@zukhruf/evals/ranking`.

## API

```ts
export class Runner {
  constructor(options: {
    readonly depth: number;
    readonly concurrency: number;
  });
  run(
    collection: TestCollection,
    systems: ReadonlyMap<
      string,
      Retriever<string, Passage, ScoredPassage<Passage>>
    >,
    options?: { readonly signal?: AbortSignal },
  ): Promise<TimedRun[]>;
  answer(
    collection: TestCollection,
    retriever: Retriever<string, Passage, ScoredPassage<Passage>>,
    query: readonly [string, string], // id, text
    options?: { readonly signal?: AbortSignal },
  ): Promise<Outcome>;
  // The outcomes in the collection's order of queries; a failure throws a
  // RunError of that system.
  assemble(
    name: string,
    outcomes: readonly Outcome[],
    wallMs: number,
  ): TimedRun;
}

export type Outcome = { readonly query: string; readonly latencyMs: number } & (
  | { readonly failure: string }
  | { readonly documents: readonly ScoredDocument[] }
);

export type TimedRun = {
  readonly run: Run;
  readonly wallMs: number;
  readonly latencyMs: ReadonlyMap<string, number>; // query id → ms
};

export class RunError extends Error {
  readonly failures: ReadonlyMap<string, ReadonlyMap<string, string>>; // system → query → reason
}
```

## Documentation

- [Run several systems](./docs/recipes/run-several-systems.md)
