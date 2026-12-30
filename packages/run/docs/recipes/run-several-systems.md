# Recipe: Run several systems on a test collection

**Use case.** You compare retrieval systems on one test collection. An `Answering` asks each system every query with a `Runner`, and each system's answers become a TREC run file: the only thing the next stages read to score. Beside each run, the runner gives how long each query's retrieve took and the wall time of all of them, which the `capricious` bin writes to the run's speed record for the report ([ADR 0003](../../../../docs/adr/0003-a-runs-speed-is-a-json-record-beside-its-trec-run-file.md)). Stage 2 only runs; scoring is stage 4, which reads the run files (`packages/stages/docs/recipes/score-the-runs-of-an-evaluation.md`).

**What you need.** The `Topics` of a collection (stage 1): its corpus and its queries, which a `TestCollection` holds with its qrels, a ready `Retriever` of `@zukhruf/retrieval` for each system, and `Runner` and `InThread` of `@capricious/run`. The example is SciFact, this repo's example root (`apps/scifact`); its outputs and numbers below come from runs there, each with its date, while the bin was still named `retrieval-eval`.

## The steps

1. Index the collection's corpus yourself, before the run, as TREC and Pyserini build the index before any search: stage 2 assumes the corpus is indexed, and the host owns the index and frees it.
2. For each system, one after the other, give its build and a `Runner` to an `InThread`: `answer(topics, { signal })` builds the system and asks it for the first `depth` passages of each query, at most `concurrency` queries at once, and `runner.assemble(name, outcomes, wallMs)` gives the system's `TimedRun`, its name the run file's tag: its `Run` of `@zukhruf/evals/ranking`, the ms of each query's retrieve by query id (`latencyMs`) and the wall ms of all its queries (`wallMs`). A query that fails transiently (a 429, a 503, a dropped connection) is asked again, at most 2 times, after a wait on the `clock` you give ([ADR 0008](../../../../docs/adr/0008-a-run-asks-a-query-again-after-a-transient-failure.md)). An abort of the `signal` stops it and rejects with the signal's reason.
3. Write each run with `new TrecRun().stringify(run)`, and read it back with `new TrecRun().parse(text, { name })`, which names the run. The times stay out of the run file: a TREC line has no column for them.

## The program

SciFact declares each system as a file of `apps/scifact/src/systems/`, a function that indexes the collection on a scope and gives a ready retriever (`apps/scifact/src/systems/sqlite-bm25.ts`):

```ts
import { OrMatch, SqliteBM25Retriever } from '@zukhruf/retrieval/sqlite';

import type { Topics } from '@capricious/collections';

import { Fts5Indexer } from '../indexing/fts5-indexer.ts';

// BM25 over an FTS5 index with the Porter stemmer, as retrieval ADR 0018's
// "OR bm25" form.
export default async function sqliteBm25(
  collection: Topics,
  scope: AsyncDisposableStack,
) {
  const index = scope.use(
    await new Fts5Indexer({ tokenize: 'porter unicode61' }).index(collection),
  );
  return new SqliteBM25Retriever({ matching: new OrMatch(index.keywordIndex) });
}
```

`runSystem` of `packages/stages/src/run-stage.ts`, the work of each `run:<collection>@<split>/<system>` stage, gives one system to a `Runner` and writes its run file and its speed record; `npx capricious run scifact-bm25 --root apps/scifact` runs it for each system of the evaluation. It loads the collection with `loadCollection`, which the command's stages share, so the command parses each collection once (`loadEachCollectionOnce`), and gives the system its topics alone, with no qrels on them, of a graded collection too (`systemTopics` of `packages/declarations/src/load-collection.ts`). The program below is a run that never stops; since #8429 `runSystem` also keeps a journal of the run, keyed by the stage's fingerprint, asks only the queries the journal lacks, builds no system when the journal holds every answer, and removes the journal once the run file and the speed record are written ([ADR 0009](../../../../docs/adr/0009-a-run-resumes-from-a-journal-keyed-by-its-stage-fingerprint.md)). Since 2026-12-18 (#9220 step C2) it composes the pieces of this package for that: it answers the queries the journal lacks with `InThread`, or with `OnWorkers` and the bin's system module for `--workers` above 1 ([ADR 0004](../../../../docs/adr/0004-a-run-answers-its-queries-on-worker-threads-each-with-its-own-system.md)), gives the `RunJournal` that `new RunJournals({ folder, system }).open(fingerprint)` opens to the answering as its progress, and writes the record with `SpeedRecord` ([Use it](../../README.md#use-it)):

```ts
export async function runSystem(
  loaded: LoadedEvaluation,
  paths: Paths,
  [name, system]: readonly [string, System<QueryType>],
  {
    srcDir,
    concurrency,
    workers,
    loadCollection,
    signal,
  }: {
    readonly srcDir: string;
    readonly concurrency: number;
    readonly workers: number;
    readonly loadCollection: LoadCollection;
    readonly signal: AbortSignal;
  },
): Promise<void> {
  const { evaluation } = loaded;
  const { topics, snapshot } = await systemTopics(
    evaluation.collection,
    split,
    loadCollection,
  );
  await using scope = new AsyncDisposableStack();
  // The factory is a system's index time (MTEB's index(corpus)), and the
  // retriever's retrieve is its query time (search(queries)), so timing the
  // factory times the indexing (#7989).
  const started = performance.now();
  const retriever = await system(topics, scope, snapshot, signal);
  const buildMs = performance.now() - started;
  console.log(`${name}: indexed in ${Math.round(buildMs)} ms`);
  // An abort rejects before any run file is written.
  const runner = new Runner({
    depth: evaluation.depth,
    concurrency,
    clock: globalThis,
  });
  const asking = performance.now();
  const outcomes = await new InThread(async () => retriever, runner).answer(
    topics,
    { signal },
  );
  {
    const { run, wallMs, latencyMs } = runner.assemble(
      name,
      outcomes,
      performance.now() - asking,
    );
    const path = paths.run(name);
    await mkdir(dirname(path), { recursive: true });
    // A second Ctrl-C takes Node's default exit during this write, so one
    // rename puts the whole run file at the path, or nothing.
    await atomicWrite(path, new TrecRun().stringify(run), {
      clock: globalThis,
    });
    console.log(`${shown(path)}: ${run.queries.size} queries`);
    // Every run calls the factory, so its build is new: no factory says that
    // it reused an index.
    // The bin's record also holds `workers`, `build.calls`, `calls` (each
    // query's model calls), which InThread and OnWorkers hand to their
    // progress, and `retries` (how many times each query was asked again);
    // a run resumed from its journal is `kind: 'resumed'`, with one
    // `segments` entry for each process in place of `build`, `workers`,
    // `concurrency` and `wallMs`. This program records time only.
    const speed: RunSpeed = {
      kind: 'whole',
      build: { replayed: false, latencyMs: buildMs },
      concurrency,
      wallMs,
      latencyMs: Object.fromEntries(latencyMs),
    };
    const speedPath = paths.speed(name);
    await atomicWrite(speedPath, new SpeedRecord().stringify(speed), {
      clock: globalThis,
    });
    console.log(`${shown(speedPath)}: ${latencyMs.size} query times`);
  }
}
```

Output of `capricious run scifact-bm25` on a scratch root over the same SciFact test split and the same two system files, run from the root, so each path is under it (2026-12-13, the bin of this repository's sources; each system first prints how long its factory, its index time, took):

```text
run:scifact/sqlite-bm25: running
sqlite-bm25: indexed in 135 ms
output/runs/scifact/sqlite-bm25.txt: 300 queries
output/runs/scifact/sqlite-bm25.json: 300 query times
run:scifact/sqlite-bm25: done
run:scifact/sqlite-bm25-unicode61: running
sqlite-bm25-unicode61: indexed in 137 ms
output/runs/scifact/sqlite-bm25-unicode61.txt: 300 queries
output/runs/scifact/sqlite-bm25-unicode61.json: 300 query times
run:scifact/sqlite-bm25-unicode61: done
```

Since 2026-12-15 ([ADR 0006](../../../../docs/adr/0006-a-collection-declares-its-splits.md)) the same stages are named `run:<collection>@<split>/<system>` and `score:<evaluation>@<split>`, and their files sit under `<split>/` folders.

The first lines of `output/runs/scifact/sqlite-bm25.txt` (300 queries, 100 documents each; 2026-12-14, #8129; at `output/runs/scifact/test/sqlite-bm25.txt` since ADR 0006): each document's score is its place from the last, 100 for the first of 100.

```text
1 Q0 18953920 1 100 sqlite-bm25
1 Q0 21257564 2 99 sqlite-bm25
1 Q0 7581911 3 98 sqlite-bm25
```

Before #8129 the score column held BM25's scores, so trec_eval put tied documents in the order of their ids, the greater first, and not in the system's order. Against the run files of the runner before #8129, the same two systems on 2026-12-14 (`capricious score`, the same judgments):

| System                  | Queries with tied scores in the top 100 | Tied in the top 10 | Untied queries whose documents or ranks changed | nDCG@10, RR, R@100 before and after |
| ----------------------- | --------------------------------------- | ------------------ | ----------------------------------------------- | ----------------------------------- |
| `sqlite-bm25`           | 13 of 300                               | 0                  | 0                                               | 0.7383, 0.7342, 0.9337: equal       |
| `sqlite-bm25-unicode61` | 25 of 300                               | 0                  | 0                                               | 0.7080, 0.7006, 0.8986: equal       |

Each tied query keeps SQLite's order among its tied documents; query 128 of `sqlite-bm25` swaps two documents at ranks 73 and 74. No per-query value of a measure changed.

## The API

```ts
// What you give: each system's build, which gives its retriever (the port
// of @zukhruf/retrieval: a query in, passages out, best first; Q is the query
// of the topics, a string or the host's record). The host builds each one
// over the frozen snapshot of stage 1, never a live store (Ezz, 2026-12-08);
// plain passages are enough, since a run line is the passage's source, which
// must be a document id of the corpus. The runner reads the order only, so a
// scored answer fits and its scores are not read.
type BuildSystem<Q extends QueryType> = (
  scope: AsyncDisposableStack, // disposed of once the queries are answered
  signal: AbortSignal, // aborts when the run is aborted
) => Promise<Retriever<Q, Passage, RankedPassage<Passage>>>;

// What the package gives.
class Runner {
  constructor(options: {
    readonly depth: number; // the retriever's topK
    readonly concurrency: number; // the most retrievals of a system at once
    readonly clock: Clock; // of @zukhruf/async: the waits before a retry
  });
  answer<Q extends QueryType>(
    topics: Topics<Q>,
    retriever: Retriever<Q, Passage, RankedPassage<Passage>>,
    query: readonly [string, Q], // id, query
    options?: { readonly signal?: AbortSignal },
  ): Promise<Outcome>; // one query's outcome
  assemble(
    name: string,
    outcomes: readonly Outcome[], // in the topics' order of queries
    wallMs: number,
  ): TimedRun; // a failure throws a RunError or an OwnDocumentError of that system
}
class InThread<Q extends QueryType> {
  constructor(build: BuildSystem<Q>, runner: Runner);
  answer(
    topics: Topics<Q>, // each retriever gets each query as it is
    options: { readonly signal: AbortSignal }, // its abort stops the run
  ): Promise<readonly Outcome[]>; // in the topics' order of queries
}
type Outcome = {
  readonly query: string;
  readonly latencyMs: number; // the ms of its last retrieve
  readonly retries: number; // how many times the query was asked again
} & (
  | { readonly failure: string }
  | { readonly failure: string; readonly ownDocument: true } // ADR 0016
  | { readonly documents: readonly ScoredDocument[] }
);
type TimedRun = {
  readonly run: Run; // of @zukhruf/evals/ranking
  readonly wallMs: number; // all the system's queries, at its concurrency
  readonly latencyMs: ReadonlyMap<string, number>; // query id → ms of its retrieve
};
class RunError extends Error {
  readonly failures: ReadonlyMap<string, ReadonlyMap<string, string>>; // system → query → what went wrong
  readonly unlisted: number; // how many of them the message leaves out
}
// A query answered with its own document; no RunError.
class OwnDocumentError extends Error {
  readonly failures: ReadonlyMap<string, ReadonlyMap<string, string>>; // as of a RunError
  readonly unlisted: number; // as of a RunError
}
// A system that cannot run for a reason that a person can fix, which is its
// message: answer() rejects with it. It keeps no cause.
class SystemFailedError extends Error {}
```

`Systems` is not exported: it stands here for the type of `run()`'s parameter.

| Part                                  | What happens underneath                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| the systems                           | one after the other, in the `Map`'s order; a `Map` has each name once. The runner indexes nothing and disposes nothing: the host owns what its retrievers hold                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| the queries                           | `ErrGroup.map` of `@zukhruf/async` calls `retriever.retrieve(text, { topK: depth, signal })` for each query, with `filter: { field: 'source', operator: '!=', value: <query id> }` too when the topics set `ignoreIdenticalIds` (ADR 0016), at most `concurrency` at once, reduces each answer to its outcome as its query ends (a failure, or its documents' ids and scores, so no passage is held until the system ends), and gives the outcomes in the collection's query order                                                                                                                                                                                                                                                 |
| a result line                         | `{ id: passage.source, score }`: the document a passage comes from, and a score from its place; the first passage of each source in the answer gives its document its place, and later passages of that source are dropped (MaxP); the document in place `i` of the query's `n` documents (from 0) scores `n - i`, integers that fall from the first place, and no passage score is read; a query with no passage is not in the run, as a TREC run file cannot hold it, and a system with no passage for any query is the run that answered no query, an empty run file that scores 0 on every judged query (`@zukhruf/evals` 0.8.514)                                                                                             |
| the times                             | `performance.now()` before and after each `retriever.retrieve`, so a query's time is the system's alone and not the runner's reduction of its answer; every query of the collection has one, a query with no passage too. `wallMs` spans `ErrGroup.map` of the system: the queries per second are its queries over it, at its `concurrency`                                                                                                                                                                                                                                                                                                                                                                                        |
| a retry                               | a result with `failures`, a thrown error of a class that the retriever lists in `unavailable`, or a thrown `APICallError`, or `GatewayError` of `@ai-sdk/gateway`, whose `isRetryable` is true (a `RetryError` counts as its `lastError` and a `GatewayResponseError` as its `cause`) asks the query again, at most 2 times, after a wait from 0 to `min(60 s, 10 s · 2^n)` before retry `n` (`Backoff` and `delay` of `@zukhruf/async`, full jitter, on the `clock`); the outcome's `retries` counts them, and its `latencyMs` times the last retrieve. Nothing else is retried, and nothing once the signal aborted (ADR 0008)                                                                                                   |
| a failed query                        | a result with `failures` after its retries fails the query with each failure's name and message; the other queries still run, and `run()` throws one `RunError`: its message lists the first 20 failed queries of each system and counts the rest, and its `failures` holds them all. A passage whose source the corpus does not hold fails its query at once: a system that indexes chunks gives each chunk the id of its document as its source. Under `ignoreIdenticalIds`, a passage of the query's own document fails its query at once too, and the error is an `OwnDocumentError` in place of a `RunError`. Any other thrown error, or a transient one after its retries, stops the run and aborts the retrievals in flight |
| an abort                              | an abort of the `signal` starts no further query, gives each retrieval in flight the abort through its `signal`, and stops each wait before a retry; `run()` rejects with the signal's reason once they have settled, and gives no run of any system; a build still pending gets the abort through its `signal`, and the run does not wait for it                                                                                                                                                                                                                                                                                                                                                                                  |
| `new TrecRun().stringify(run)`        | `TrecRun` of `@zukhruf/evals/ranking`: each query's documents in trec_eval's order, the score from the highest, then the greater id; `rank` counts from 1; no two documents of a query share a score, so that order is the system's                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `new TrecRun().parse(text, { name })` | splits each line on any white space, keeps the score, drops the rank, as trec_eval reads a run; the caller names the run, as ranx's `Run.from_file(path, name=...)` does; a line whose run tag is another name and a document listed twice for a query are each a `RefusedDataError`; text with no line is the run of that name that answered no query                                                                                                                                                                                                                                                                                                                                                                             |

## The SciFact index

`apps/scifact/src/indexing/fts5-indexer.ts` writes `new Fts5Indexer({ tokenize }).index(collection)`, made of zukhruf packages, after Pyserini's `LuceneIndexer`; the host gives its FTS5 tokenizer (`'porter unicode61'` or `'unicode61'`). It gives an `Fts5Index`, an `AsyncDisposable` whose `keywordIndex` the host gives to a match (`OrMatch`, `CommonTermsMatch`, …) of a `SqliteBM25Retriever`:

| Step of `index(collection)`                                              | zukhruf package                                                                                                                                                                                   |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a temporary folder, removed on disposal                                  | `@zukhruf/fs`: `new TemporaryFiles().directory(prefix)`                                                                                                                                           |
| the SQLite file                                                          | `@zukhruf/sqlite-open`: `open(path, { allowExtension: true })`, so `SqliteKeywordIndex` can load `@zukhruf/retrieval`'s native `retrieval_bm25`                                                   |
| the passages table and its FTS5 keyword table, with the given `tokenize` | `@zukhruf/schema-drift/sqlite`: one `SqliteDeclaration` of the tables that `@zukhruf/retrieval` reads, `apply(database, { rows: 'replace' })`                                                     |
| one passage for each document, in one transaction                        | `@zukhruf/sqlite-transaction`: `transaction(database, …, { mode: 'immediate' })` around a prepared `INSERT`; a document is its title and text joined by a space, as ADR 0018's harness indexed it |
| the keyword index                                                        | `@zukhruf/retrieval/sqlite`: `SqlitePassageStore`, `SqliteKeywordIndex` over them, as `Fts5Index.keywordIndex`                                                                                    |

`output/runs/` is in git: a comparison can name a past version of a system, `{ system, at }`, whose run file is read from git at that revision (#7762). `capricious run <evaluation>` writes the run files again when a system changes.
