# A run answers its queries on worker threads, each with its own system

Status: Accepted 2026-12-13 (backlog #8118).

Changed 2026-12-14 (#8241): the run stage's code is the module that a worker runs, `packages/cli/src/serve-queries.ts`, not the worker's entry `run-worker.ts`. The entry finds the declarations with `EvaluationLoader`, whose `declared-files.ts` imports a declared file by an expression, and `@zukhruf/incremental` makes a stage whose code closure holds such an `import()` stale at every call (its README, "What cannot be known is stale"; its ADR 0005). With the entry in the code, every run stage of every root ran again at every call, since #8118. `serve-queries.ts` gets the system, its collection loader and the depth as values and imports no loader, so the code of a run stage is the stage's modules, `serve-queries.ts`, the system's file and the collection's file, as the main thread's stages never listed `evaluation-loader.ts`. An edit of `run-worker.ts` stales no stage.

Changed 2026-12-14 (#8168): the main thread sends a query by its id alone, and the worker reads the query from the topics it loaded, since a query may be a host's record ([ADR 0005](./0005-a-system-gets-each-query-of-its-collection-as-the-layout-read-it.md)).

Decision-makers: Ezz, on the two caller-visible decisions, `--workers <n>` with a default of 1 and the record's key `workers` (2026-12-13, "Yes, as proposed"); the implementer session of #8118, on the rest from the evidence below.

A run stage calls the system's factory once and asks its retriever every query of the collection, `--concurrency` of them at once (`packages/run/src/runner.ts`). The interleaving is on one thread. A system that waits on the network (a hosted reranker) gains from it; a system that searches in `node:sqlite`, whose calls are synchronous, gains nothing, and #8084 saw 112% CPU of 32 on a run of a vector system. zukhruf's vector-search bench (`packages/retrieval/bench/vector-search-speed/README.md`, "Round 2 findings", factor P) measured the way out: a worker thread for each core, each with its own read-only connection, takes the JS port from 26 to 27 queries a second on one worker to 179 to 184 on 32.

The leaders name a search's parallelism by the unit that runs in parallel, apart from the queries it batches. VectorDBBench runs its concurrent search in `concurrency` processes, each asking its queries one at a time (`vectordb_bench/backend/runner/mp_runner.py`, cited by `@zukhruf/evals` ADR 0017), and Qdrant's vector-db-benchmark names it `parallel`. Pyserini's batch search takes `--threads` beside `--batch-size`. ann-benchmarks' `--parallelism` runs several algorithm instances at once, and its `--batch` hands all the queries to one instance. (Pyserini, ann-benchmarks and Qdrant are named from the implementer's knowledge, not read for this ADR.) capricious already has `--concurrency` for the retrievals in flight at once, and `@zukhruf/evals` keeps a run's wall time as `wall: { ms, concurrency }`, "the number of calls it ran at once" (ADR 0017).

A probe written for this decision, before any code of capricious changed, built SciFact's `sqlite-bm25` (FTS5, test split, 300 queries, depth 100) in each of N worker threads, each importing the evaluation's file, loading the collection and calling the factory, and sent each query to the next free worker; the first row ran the same in the main thread. Its numbers are kept here, since the probe was a throwaway script. On a Ryzen 9 9950X (16 cores, 32 threads), the third pass of the queries:

|                workers | ready (all built) | slowest collection load | slowest factory | wall of the queries | queries/s | ids and scores equal to one thread |
| ---------------------: | ----------------: | ----------------------: | --------------: | ------------------: | --------: | ---------------------------------- |
| 1 (in the main thread) |                 — |                   22 ms |          117 ms |            2,228 ms |     134.7 | —                                  |
|                      1 |            263 ms |                   21 ms |          125 ms |            2,237 ms |     134.1 | yes                                |
|                      2 |            280 ms |                   22 ms |          139 ms |            1,360 ms |     220.6 | yes                                |
|                      4 |            332 ms |                   31 ms |          188 ms |              994 ms |     301.8 | yes                                |
|                      8 |            513 ms |                   40 ms |          348 ms |            1,401 ms |     214.2 | yes                                |
|                     16 |          1,052 ms |                   60 ms |          800 ms |            2,413 ms |     124.3 | yes                                |

Each worker pays the collection's load and the factory again, and both grow when many workers build at once. FTS5's throughput peaks at 4 workers and falls below 2 at 16, as sqlite-vec's did in the bench (its peak at 4); this probe does not show why. So the best count depends on the system, and no default above 1 is right for every system.

## Decision

1. **`--workers <n>` sets how many worker threads answer a system's queries; the default is 1.** It is taken by the commands that take `--concurrency`, because each of them can run a run stage. `--concurrency` keeps its meaning inside each worker: the retrievals that one worker has in flight, so a run has up to `workers × concurrency` queries in flight. A whole number of 1 or more, as `--concurrency`. **Caller-visible: a new option.**
2. **Each worker builds its own system from the declarations.** A worker loads the evaluation by its name with `EvaluationLoader` from the root's srcDir, as the main thread did, takes `systems[<system>]` of it (so a system declared in `systems/` and one declared in the evaluation's own file are built the same way, and the worker casts nothing), loads the collection with its `CollectionLoader`, and calls the factory with its own `AsyncDisposableStack`, which it disposes before it exits. A worker inherits the main thread's `execArgv` (so `--conditions=@capricious/source` holds) and a copy of `process.env` taken after `--env-file` loaded. With `--workers 1` the run stays in the main thread, as today: a thread would only load the collection again.
3. **The main thread sends each query to a worker with a free slot, and merges the outcomes in the collection's order of queries.** A worker reduces each answer to its outcome as the runner does today (a failure, or each document's id and score of its best passage), so no passage crosses the thread boundary. The run holds the queries in the collection's order, as `ErrGroup.map` gives them today, so the TREC run file is byte-identical to a run in one thread. The dispatch is by free slot, not by fixed shares, so one slow query does not hold a whole share back.
4. **Times stay the system's own.** A worker times each `retrieve` with `performance.now()`, as the runner does. The wall time runs from the moment every worker is ready to the last outcome, so it holds the queries and no build, as today. The record's `build` is the slowest worker's factory time: the time the queries waited for their indexes. The collections' loads stay outside `build`, as today. The stage prints `<system>: indexed in <n> ms, the slowest of <workers> workers` once every worker is ready, before the first query, as the main thread prints its build before its queries.
5. **The speed record adds `workers`.** `concurrency` stays the option's value, and the report gives `@zukhruf/evals` `wall.concurrency = workers × concurrency`, the calls in flight at once. Records written by 0.1.3 have no `workers` and the strict schema refuses them; no default stands in for the missing key. A consumer reruns its run stages on 0.1.4, which the lock makes stale anyway, since it fingerprints the installed `@capricious/*` (retrieval-eval held 53 such records at 0b86288 and reruns them with the move to 0.1.4). **Caller-visible: the record's shape.**
6. **An abort ends every worker.** The main thread sends no further query and posts the abort to each worker; a worker aborts the signal of each retrieval in flight, disposes its scope and exits. The run rejects with the signal's reason once every worker has exited, as the runner does with one thread. A worker still in its factory finishes it first, as a factory in the main thread does: the factory takes no signal.
7. **A failing query fails as today, and a thrown error ends the run.** A query whose answer has failures, or passages from documents the corpus does not hold, is an outcome; the run ends in one `RunError` with the same message. An error thrown by a factory or a `retrieve` in a worker, or a worker that exits, aborts the other workers as in decision 6, and the run rejects with that error once all have exited. Node clones a thrown error to the main thread with its name, message and stack; its class is not kept.
8. **`@capricious/run` keeps the reduction of an answer and the assembly of a run, and `@capricious/cli` owns the workers.** `Runner` gives the answer of one query as its outcome, and a run from the outcomes of its queries, so the main thread and each worker share one reduction. The worker module (`packages/cli/src/run-worker.ts`, started by `run-workers.ts`) is in `@capricious/cli`, beside `runSystem`, because building a system takes the declarations: the evaluation's file, its collection loader and the factory's signature. The lock fingerprints `serve-queries.ts`, what the worker runs, with the run stage's code, and not the worker's entry, which finds the declarations (see "Changed 2026-12-14").

## Considered Options

- **`--concurrency` as the number of threads.** It would make every run with `--concurrency` above 1 build its system that many times, and a hosted system, which gains from interleaving alone, would call its factory (and pay for any embedding it does there) once per thread.
- **`--threads`, as Pyserini.** A worker thread of Node has its own heap and builds its own system; "workers" names that, and it is the ticket's and the bench's word.
- **A default of `availableParallelism()`.** SciFact's FTS5 is slower at 16 workers than at 2, and each worker loads the collection and builds its index again.
- **Fixed shares of the queries.** One slow query would hold its share's worker; a free-slot dispatch costs one message for each query, small against a query of milliseconds.
- **`concurrency` as `workers × concurrency` in the record, with no new key.** It keeps the record's four keys but hides whether the queries ran on many threads or interleaved on one, which is what a throughput row needs to be read.
- **`@zukhruf/pool`.** It keeps one pool of long-lived workers for each computer, in a store that every program sends its jobs to; a run's workers live for one system's queries in one process.
- **Workers in every run, 1 included.** It loads the collection a second time for no gain (the probe's in-thread and 1-worker rows read the same).

## Consequences

- Every run stage of a root is stale once: the stage's code changes.
- A run with `--workers` above 1 uses N times the system's memory, and N times its build when its factory builds an index; a system whose factory calls a paid API calls it N times.
- The best count is the system's: measure it with the record (`wallMs`, `workers`, `concurrency`).

## Confirmation

- `packages/cli/src/past-version.test.ts`, through the bin on a temporary root: on 3 workers of 1 query at once and on 2 workers of 2, the run file is the run file of one thread and the record holds `workers` and `concurrency`; a query whose answer fails gives the same exit code and stderr on 1 and 2 workers, and every worker disposes its system; an error thrown by a `retrieve` on a worker ends the run with its message, every worker disposes its system and no run file is written; SIGINT during a run on 3 workers whose retrieves wait for their signal exits 130, every worker disposes its system, and no run file is written. Changed 2026-12-16 (#8630, capricious 9148485): Ctrl-C stops through a `Shutdown` of `@zukhruf/shutdown`, so the same test now asserts that the bin dies by SIGINT and prints `capricious: The process received SIGINT`; the workers and the run file are as before.
- On a scratch root that re-exports SciFact's declarations (retrieval-eval `apps/scifact/src`, the test split, 300 queries, depth 100), the built bin's `run scifact-bm25 --workers <n>` (2026-12-13, the same machine) wrote run files byte-identical (`cmp`) to retrieval-eval's committed `apps/scifact/output/runs/scifact/` at every count. From the records, the queries per second are the 300 queries over `wallMs`:

  | system                  | workers | build (slowest factory) | wall of the queries | queries/s |
  | ----------------------- | ------: | ----------------------: | ------------------: | --------: |
  | `sqlite-bm25`           |       1 |                  125 ms |            2,218 ms |     135.2 |
  | `sqlite-bm25`           |       4 |                  184 ms |              977 ms |     307.1 |
  | `sqlite-bm25`           |       8 |                  324 ms |            1,345 ms |     223.1 |
  | `sqlite-bm25`           |      16 |                  933 ms |            1,969 ms |     152.4 |
  | `sqlite-bm25-unicode61` |       1 |                  110 ms |            2,081 ms |     144.2 |
  | `sqlite-bm25-unicode61` |       4 |                  189 ms |            1,037 ms |     289.2 |
  | `sqlite-bm25-unicode61` |       8 |                  360 ms |            1,362 ms |     220.3 |
  | `sqlite-bm25-unicode61` |      16 |                1,295 ms |            1,979 ms |     151.6 |

  FTS5 on SciFact gains 2.1 to 2.3 times at 4 workers and less beyond, as the probe found. A vector system with the JS port, whose bench scaled to 32 workers, is not measured here.
