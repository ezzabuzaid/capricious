# @capricious/run

This package runs the systems under test on every query of a collection's topics. `Runner` asks a system, a `Retriever` of `@zukhruf/retrieval`, for the passages of a query, and assembles one `Run` of `@zukhruf/evals/ranking` for each system from the outcomes of its queries: the documents that its passages come from, each once, in the order of their first passages (MaxP). The answer's order is the run's only truth, as `@zukhruf/retrieval` says a list is best first: the runner reads no passage score, so a system may return an order only (`RankedPassage`) and a scored answer fits too. trec_eval orders a run by score, ties by document id, so the runner scores the document in place `i` of `n` (from 0) `n - i`, and the run file keeps the system's order, its tied documents too. Beside each run it gives the ms of each query's retrieve and the wall ms of all of them. Where a system answers is an `Answering` strategy: `InThread` on the calling thread, `OnWorkers` on worker threads that each build their own system. `RunJournal` keeps what a run answered, so a run that stops asks only the rest when it runs again, and `SpeedRecord` is the file of a run's speed.

The words in these documents have one meaning each. See the glossary in [GLOSSARY.md](../../GLOSSARY.md).

## Use it

```sh
npm install @capricious/run
```

`const runner = new Runner({ depth, concurrency, clock })`, then `runner.assemble(name, await new InThread(build, runner).answer(topics, { signal }), wallMs)` runs one system, built by `build`, and gives its `TimedRun`. `topics` is a `Topics` of `@capricious/collections`, the corpus and the queries: each retriever gets each query as `topics.queries` holds it, a string or a record of the host's that its layout's `RowFormat` read, so `Q` is a `QueryType` of `@zukhruf/retrieval` ([ADR 0005](../../docs/adr/0005-a-system-gets-each-query-of-its-collection-as-the-layout-read-it.md)). A run needs no grade, so a collection that no one graded yet runs, and a `TestCollection`, which is `Topics` with its qrels, runs as its topics. When `topics.ignoreIdenticalIds` is set, each call also holds the filter `source != <query id>`, so a query that is a document of the corpus does not find itself, and the system must give the call's `filter` to each retriever it asks ([ADR 0016](../../docs/adr/0016-a-run-leaves-the-querys-own-document-out-at-retrieval.md)). `depth` is how many passages it asks a system for, `concurrency` bounds the retrievals of one system (or one worker) at once, and `clock` is the `Clock` of `@zukhruf/async` that the waits before a retry run on: `globalThis` in production, a fake clock in a test. `answer()` gives one query's outcome and `assemble()` a run from the outcomes of its queries, so every `Answering` strategy builds the same run. The recipe [Run several systems](./docs/recipes/run-several-systems.md) gives the full program.

## Answer on this thread or on workers

An `Answering` builds a system, asks it each query of the topics and gives the outcomes in the order of the topics' queries; `runner.assemble(name, outcomes, wallMs)` makes them a run, or throws a `RunError` or an `OwnDocumentError`. A system that cannot run rejects `answer()`, on this thread and on workers alike: with a `SystemFailedError` when a person can fix the reason, else with what the system threw ([ADR 0004](../../docs/adr/0004-a-run-answers-its-queries-on-worker-threads-each-with-its-own-system.md)). Pick the strategy by the class you build; there is no switch between them.

- `new InThread(build, runner)` builds the system on the calling thread, with `build(scope, signal)`, a `BuildSystem`, and answers up to `runner.concurrency` queries at once.
- `new OnWorkers(systemModule, { workers, runner })` starts `workers` worker threads. Each imports `systemModule.url` and calls its export named `systemModule.factory`, a `SystemFactory`, with `systemModule.data`, so it builds its own system: the factory gives the topics it reads each query from and the build. The main thread sends each query by its id, so a host's record is never cloned ([ADR 0005](../../docs/adr/0005-a-system-gets-each-query-of-its-collection-as-the-layout-read-it.md)), and a worker with a free slot of `runner.concurrency` takes the next query. Each worker answers with a runner of `runner.depth` on the real clock. The calls go over `@zukhruf/rpc`: an error that a system throws on a worker keeps its name, message, `code` and the fields that clone; its class is kept for a native error, a `DOMException` and a `SystemFailedError` only. An `AggregateError` and a `SuppressedError` keep the errors they hold, each with its message and stack. A worker that exits before its queries are answered rejects the run with an error that names the system module and the exit code. A scope whose dispose fails on a worker prints a `ServerWarning` on stderr, and the run goes on.

`answer(topics, { signal, progress })` takes the `signal` that stops the run and may take a `progress`. It tells the `progress` what happens: `began(process)` once the system is built (on every worker), with the build's ms and model calls (the slowest worker's ms, every worker's calls), the workers and the concurrency; then `answered(outcome, calls, wallMs)` for each query, with the model calls its retrieve made through the AI SDK and the ms since the first query. It awaits `began` before it asks the first query, and tells no answer when `began` rejects. Each slot, one of the workers x concurrency retrievals in flight, awaits `answered` before it takes its next query, so a progress that settles once it has kept the answer, as a `RunJournal` does, has at most one answer of each slot not kept when the process is killed. The calls of different slots overlap and come in the order in which the queries end. A rejection of the progress stops the run. Each thread records the AI SDK's model calls itself, so a host writes nothing to get them ([ADR 0002](../../docs/adr/0002-a-declared-evaluation-is-evaluations-and-comparisons-run-by-a-runner-that-only-orders-public-pieces.md), #8119). An abort of the signal rejects with its reason: at once while a system is being built, else once the queries in flight have settled. It starts no further query. The build gets the run's abort as its `signal`, so give it to what the build waits for; the signal does not abort when the run ends well, nor when you abort yours after that. The run does not wait for a build that goes on after the abort: its scope is disposed of once it settles, and a failure to dispose prints a `LateDisposeWarning` on stderr. On workers, the run rejects once each worker whose system is built has disposed of it and exited. A build that fails on one worker rejects the run without a wait for the builds that still run on the others: they get the abort, and the scope of each is disposed of once it settles, if the process still runs then. The `capricious` bin ends at once on such a failure, so there that scope is not disposed of, and what the build started, such as a child process, can outlive the bin.

`OnWorkers.modules` is the code that its workers run and that no import of the main thread reaches, for a host that fingerprints the code of a run. The worker entry imports the system module by an expression, which a lock cannot follow, so neither is in it.

## Resume a run

`new RunJournals({ folder, system })` are the journals of a system's runs in a folder. `open(fingerprint)` gives the `RunJournal` of the run under a fingerprint of what the run is, `sha256:` and hex digits: the file `<system>.<first 12 hex>.jsonl` in the folder, a `Journal` of `@zukhruf/journal`. It deletes the system's journals of other fingerprints, so a changed run starts with no answer ([ADR 0009](../../docs/adr/0009-a-run-resumes-from-a-journal-keyed-by-its-stage-fingerprint.md)). Give it to `answer()` as the progress: it writes a line for the process and one for each query answered, not a failed one. On the next run, `earlier()` gives each answered query with its model calls, and each process that answered one; ask the rest, then `ended()` deletes the journal. A torn last line, which a crash leaves, is dropped. `prune()` deletes every journal of the system, for a run that keeps none.

## Write the speed record

`new SpeedRecord()` is the JSON file of a run's speed beside its run file ([ADR 0003](../../docs/adr/0003-a-runs-speed-is-a-json-record-beside-its-trec-run-file.md)), as `TrecRun` of `@zukhruf/evals` is the run file's lines. `stringify(speed)` gives the file's text, and `parse(text)` the `RunSpeed`: `whole` for a run of one process, `resumed` with a `Segment` for each process that answered a share of the queries. A record written before `kind` reads as whole, of no retry, and before model calls as of no call. Text that is no JSON, or JSON of another shape, is a `SyntaxError`.

## Retry

`answer()` asks a query again after a transient failure, at most 2 times, so a 429 or a dropped connection at query 280 of 300 does not cost the run ([ADR 0008](../../docs/adr/0008-a-run-asks-a-query-again-after-a-transient-failure.md)). The AI SDK keeps its own retries of each model call underneath.

| Failure                                                                                                                                               | Retried                                                                   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| an answer with `failures` (each the error of a retriever that did not answer)                                                                         | yes                                                                       |
| a thrown error of a class that the system lists in `unavailable`                                                                                      | yes                                                                       |
| a thrown `APICallError` of the AI SDK, or `GatewayError` of `@ai-sdk/gateway`, whose `isRetryable` is true (408, 409, 429, 5xx, a dropped connection) | yes                                                                       |
| a thrown `RetryError` of the AI SDK                                                                                                                   | as its `lastError`, whatever its `reason`                                 |
| a thrown `GatewayResponseError`                                                                                                                       | as its `cause`: the gateway also calls a `TypeError` in `fetch` retryable |
| any failure once the signal aborted                                                                                                                   | no                                                                        |
| a passage from a document the corpus does not hold                                                                                                    | no: the query's failed outcome                                            |
| a passage from the query's own document under `ignoreIdenticalIds`                                                                                    | no: the query's failed outcome                                            |
| a non-retryable `APICallError` or `GatewayError`, `LoadAPIKeyError`, any other error                                                                  | no: it rejects at once                                                    |

Before retry `n` (from 0) the runner waits a random time from 0 to `min(60 s, 10 s · 2^n)` (`Backoff` of `@zukhruf/async`, full jitter) on the clock; an abort of the signal stops the wait at once. A failure that outlasts the retries ends as a failure without retry does: a thrown error rejects with the last error, and an answer with failures is a failed outcome. Each outcome holds `retries`, how many times its query was asked again, and `latencyMs` times its last retrieve only.

A system lists in `unavailable` the classes of the errors that mean that its source did not answer, or `[]` when it has none. `InThread` and `OnWorkers` refuse a system with no such list when they build it, with a `TypeError` that says what to write.

## Errors

`RunError`, `OwnDocumentError` and `SystemFailedError` are errors that a person can fix, under `ErrorScope('@capricious/run')`, so an error of another copy of the package is one of this copy. `report` of `@zukhruf/errors` gives their message and no stack, without the middle of a message of more than 10,000 characters. The message of the first two lists the first 20 failed queries of a system, then `... and <n> more`; `failures` holds every one, and `unlisted` is how many the message leaves out. None is a kind of another: a `catch` that handles two names both.

| Error               | When                                                                                                                                                                                                                                                                                                        |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RunError`          | A query of a system failed after its retries, or a system answered with a source that the corpus does not hold. `failures` maps each system to its failed queries and their reasons. No run is returned.                                                                                                    |
| `OwnDocumentError`  | A system answered a query with the query's own document under `ignoreIdenticalIds`. Its message names the system, the query and the document. `failures` is as of a `RunError`, and also holds the queries that failed for another reason. No run is returned.                                              |
| `SystemFailedError` | The build of a system, or its answer to a query after the retries, threw a failed model call (`modelCallError` of `@zukhruf/model-middleware/calls`) or an error that `report` calls operational, such as a missing file. Its message is the reason, and it keeps no `cause`, which could hold the request. |
| `signal.reason`     | The signal aborted the run: no further query starts, a wait before a retry stops, and the run rejects with the signal's reason, at once during a build, else once the retrievals in flight have settled.                                                                                                    |

## What the package does not do

- **It does not index the corpus.** The system's build does. The `capricious` bin of `@capricious/cli` builds each system from its declared file, and gives `OnWorkers` a system module that finds it.
- **It writes no run file or speed record.** A run file is `new TrecRun().stringify(run)` of `@zukhruf/evals/ranking`, a speed record `new SpeedRecord().stringify(speed)`. Only a `RunJournal` writes its file.
- **It exports no way to record a model call.** The strategies record the AI SDK's calls in their own scopes.

## API

```ts
export class Runner {
  constructor(options: {
    readonly depth: number;
    readonly concurrency: number;
    readonly clock: Clock; // of @zukhruf/async: the waits before a retry
  });
  readonly depth: number;
  readonly concurrency: number;
  answer<Q extends QueryType>(
    topics: Topics<Q>,
    retriever: Retriever<Q, Passage, RankedPassage<Passage>>,
    query: readonly [string, Q], // id, query
    options?: { readonly signal?: AbortSignal },
  ): Promise<Outcome>;
  // The outcomes in the topics' order of queries; a failure throws a
  // RunError or an OwnDocumentError of that system.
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
  | { readonly failure: string; readonly ownDocument: true } // ADR 0016
  | { readonly documents: readonly ScoredDocument[] }
);

export type TimedRun = {
  readonly run: Run;
  readonly wallMs: number;
  readonly latencyMs: ReadonlyMap<string, number>; // query id → ms
};

export class RunError extends Error {
  readonly failures: ReadonlyMap<string, ReadonlyMap<string, string>>; // system → query → reason
  readonly unlisted: number; // how many of them the message leaves out
}

export class OwnDocumentError extends Error {
  readonly failures: ReadonlyMap<string, ReadonlyMap<string, string>>; // system → query → reason
  readonly unlisted: number; // how many of them the message leaves out
}

export class SystemFailedError extends Error {}

export interface Answering<Q extends QueryType> {
  answer(
    topics: Topics<Q>, // the queries to ask
    options: {
      readonly signal: AbortSignal;
      readonly progress?: Progress;
    },
  ): Promise<readonly Outcome[]>; // in the topics' order of queries
}

export interface Progress {
  began(process: Process): Promise<void>; // once the system is built
  answered(
    outcome: Outcome,
    calls: readonly ModelCall[], // of @zukhruf/evals: its retrieve's
    wallMs: number, // since the first query
  ): Promise<void>;
}

export type Process = {
  readonly build: Built;
  readonly workers: number;
  readonly concurrency: number;
};

export type BuildSystem<Q extends QueryType> = (
  scope: AsyncDisposableStack,
  signal: AbortSignal, // aborts when the run is aborted
) => Promise<Retriever<Q, Passage, RankedPassage<Passage>>>;

export class InThread<Q extends QueryType> implements Answering<Q> {
  constructor(build: BuildSystem<Q>, runner: Runner);
}

export class OnWorkers implements Answering<QueryType> {
  static readonly modules: readonly URL[];
  constructor(
    system: SystemModule,
    options: { readonly workers: number; readonly runner: Runner },
  );
}

export type SystemModule = {
  readonly url: URL;
  readonly factory: string; // the name of a SystemFactory export
  readonly data: StructuredCloneable;
};

export type SystemFactory<D extends StructuredCloneable> = (
  data: D,
) => Promise<WorkerSystem<QueryType>>;

export type WorkerSystem<Q extends QueryType> = {
  readonly topics: Topics<Q>;
  readonly build: BuildSystem<Q>;
};

export class RunJournals {
  constructor(options: { readonly folder: string; readonly system: string });
  open(fingerprint: string): Promise<RunJournal>; // sha256:<hex>
  prune(): Promise<void>; // deletes every journal of the system
}

export class RunJournal implements Progress {
  earlier(): Promise<Earlier>;
  ended(): Promise<void>; // deletes the journal
}

export type Earlier = {
  readonly answers: ReadonlyMap<string, Answered>; // query id →
  readonly segments: readonly Segment[];
};

export class SpeedRecord {
  parse(text: string): RunSpeed; // SyntaxError for another text
  stringify(speed: RunSpeed): string;
}
```

## Documentation

- [Run several systems](./docs/recipes/run-several-systems.md)
