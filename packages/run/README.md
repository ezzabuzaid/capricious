# @capricious/run

This package runs the systems under test on every query of a collection's topics. `Runner` asks each system, a ready `Retriever` of `@zukhruf/retrieval`, for the passages of each query, and gives one `Run` of `@zukhruf/evals/ranking` for each system: the documents that its passages come from, each once, in the order of their first passages (MaxP). The answer's order is the run's only truth, as `@zukhruf/retrieval` says a list is best first: the runner reads no passage score, so a system may return an order only (`RankedPassage`) and a scored answer fits too. trec_eval orders a run by score, ties by document id, so the runner scores the document in place `i` of `n` (from 0) `n - i`, and the run file keeps the system's order, its tied documents too. Beside each run it gives the ms of each query's retrieve and the wall ms of all of them.

The words in these documents have one meaning each. See the glossary in [GLOSSARY.md](../../GLOSSARY.md).

## Use it

```sh
npm install @capricious/run
```

`new Runner({ depth, concurrency }).run(topics, systems, { signal })` runs the systems one after another. `topics` is a `Topics` of `@zukhruf/evals/ranking`, the corpus and the queries: each retriever gets each query as `topics.queries` holds it, a string or a record of the host's that its layout's `QueryFormat` read, so `Q` is a `QueryType` of `@zukhruf/retrieval` ([ADR 0005](../../docs/adr/0005-a-system-gets-each-query-of-its-collection-as-the-layout-read-it.md)). A run needs no grade, so a collection that no one graded yet runs, and a `TestCollection`, which is `Topics` with its qrels, runs as its topics. `depth` is how many passages it asks each system for, and `concurrency` bounds the retrievals of one system at once. `answer()` gives one query's outcome and `assemble()` a run from the outcomes of its queries, so a host that answers the queries elsewhere, such as the worker threads of `@capricious/cli` ([ADR 0004](../../docs/adr/0004-a-run-answers-its-queries-on-worker-threads-each-with-its-own-system.md)), builds the same run. The recipe [Run several systems](./docs/recipes/run-several-systems.md) gives the full program.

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
  run<Q extends QueryType>(
    topics: Topics<Q>,
    systems: ReadonlyMap<string, Retriever<Q, Passage, RankedPassage<Passage>>>,
    options?: { readonly signal?: AbortSignal },
  ): Promise<TimedRun[]>;
  answer<Q extends QueryType>(
    topics: Topics<Q>,
    retriever: Retriever<Q, Passage, RankedPassage<Passage>>,
    query: readonly [string, Q], // id, query
    options?: { readonly signal?: AbortSignal },
  ): Promise<Outcome>;
  // The outcomes in the topics' order of queries; a failure throws a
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
