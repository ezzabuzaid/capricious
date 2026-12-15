# @capricious/run

This package runs the systems under test on every query of a collection's topics. `Runner` asks each system, a ready `Retriever` of `@zukhruf/retrieval`, for the passages of each query, and gives one `Run` of `@zukhruf/evals/ranking` for each system: the documents that its passages come from, each once, in the order of their first passages (MaxP). The answer's order is the run's only truth, as `@zukhruf/retrieval` says a list is best first: the runner reads no passage score, so a system may return an order only (`RankedPassage`) and a scored answer fits too. trec_eval orders a run by score, ties by document id, so the runner scores the document in place `i` of `n` (from 0) `n - i`, and the run file keeps the system's order, its tied documents too. Beside each run it gives the ms of each query's retrieve and the wall ms of all of them.

The words in these documents have one meaning each. See the glossary in [GLOSSARY.md](../../GLOSSARY.md).

## Use it

```sh
npm install @capricious/run
```

`new Runner({ depth, concurrency, clock }).run(topics, systems, { signal })` runs the systems one after another. `topics` is a `Topics` of `@zukhruf/evals/ranking`, the corpus and the queries: each retriever gets each query as `topics.queries` holds it, a string or a record of the host's that its layout's `QueryFormat` read, so `Q` is a `QueryType` of `@zukhruf/retrieval` ([ADR 0005](../../docs/adr/0005-a-system-gets-each-query-of-its-collection-as-the-layout-read-it.md)). A run needs no grade, so a collection that no one graded yet runs, and a `TestCollection`, which is `Topics` with its qrels, runs as its topics. `depth` is how many passages it asks each system for, `concurrency` bounds the retrievals of one system at once, and `clock` is the `Clock` of `@zukhruf/async` that the waits before a retry run on: `globalThis` in production, a fake clock in a test. `answer()` gives one query's outcome and `assemble()` a run from the outcomes of its queries, so a host that answers the queries elsewhere, such as the worker threads of `@capricious/cli` ([ADR 0004](../../docs/adr/0004-a-run-answers-its-queries-on-worker-threads-each-with-its-own-system.md)), builds the same run. The recipe [Run several systems](./docs/recipes/run-several-systems.md) gives the full program.

## Retry

`answer()` asks a query again after a transient failure, at most 2 times, so a 429 or a dropped connection at query 280 of 300 does not cost the run ([ADR 0008](../../docs/adr/0008-a-run-asks-a-query-again-after-a-transient-failure.md)). The AI SDK keeps its own retries of each model call underneath.

| Failure                                                                                                               | Retried                        |
| --------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| an answer with `failures` (each a `RetrieverUnavailableError` of `@zukhruf/retrieval`)                                | yes                            |
| a thrown `RetrieverUnavailableError`                                                                                  | yes                            |
| a thrown `APICallError` of the AI SDK whose `isRetryable` is true (408, 409, 429, 5xx, a dropped connection)          | yes                            |
| a thrown `RetryError` of the AI SDK whose `reason` is `maxRetriesExceeded`                                            | yes                            |
| any failure once the signal aborted                                                                                   | no                             |
| a passage from a document the corpus does not hold                                                                    | no: the query's failed outcome |
| a non-retryable `APICallError`, a `RetryError` whose last error was not retryable, `LoadAPIKeyError`, any other error | no: it rejects at once         |

Before retry `n` (from 0) the runner waits a random time from 0 to `min(60 s, 10 s · 2^n)` (`Backoff` of `@zukhruf/async`, full jitter) on the clock; an abort of the signal stops the wait at once. A failure that outlasts the retries ends as a failure without retry does: a thrown error rejects with the last error, and an answer with failures is a failed outcome. Each outcome holds `retries`, how many times its query was asked again, and `latencyMs` times its last retrieve only.

## Errors

| Error           | When                                                                                                                                                                                                     |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RunError`      | A query of a system failed after its retries, or a system answered with a source that the corpus does not hold. `failures` maps each system to its failed queries and their reasons. No run is returned. |
| `signal.reason` | The signal aborted the run: no further query starts, a wait before a retry stops, and the run rejects with the signal's reason once the retrievals in flight have settled.                               |

## What the package does not do

- **It does not index the corpus.** Each retriever must already hold the indexed corpus. The `capricious` bin of `@capricious/cli` builds each system from its declared file.
- **It writes no file.** A run file is `new TrecRun().stringify(run)` of `@zukhruf/evals/ranking`.

## API

```ts
export class Runner {
  constructor(options: {
    readonly depth: number;
    readonly concurrency: number;
    readonly clock: Clock; // of @zukhruf/async: the waits before a retry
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

export type Outcome = {
  readonly query: string;
  readonly latencyMs: number; // the last retrieve
  readonly retries: number; // how many times the query was asked again
} & (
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
