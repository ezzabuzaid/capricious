# A run's speed is a JSON record beside its TREC run file

Status: Accepted 2026-12-13 (backlog #8093).

Changed 2026-12-18 (#9220 step C0, Ezz approved the design on 2026-12-18), Consequences: the report of a comparison whose past revision lacks the record is not declared ([ADR 0014](./0014-a-stage-that-cannot-run-now-is-left-out-and-named-in-the-plan.md)); `plan` names it blocked after the planned steps, and `report <comparison>` refuses with that line before it runs anything, compare included. The report's definition no longer holds `{ unrecorded: '<at>:<path>' }`.

Changed 2026-12-18 (#9220 step C4, Ezz approved the design on 2026-12-18): `timedLog(scores, run, speed, createdAt)` of `@capricious/report` (`packages/report/src/timed-log.ts`) builds each `RunLog` of decision 4 from the values: its samples with `call: { replayed: false, latencyMs }` and `calls` from the record, and its `build` and `wall` at the workers times the concurrency of each. The report stage of `@capricious/cli` still reads the record of each system now and of each past version from its git blob, parses it with `SpeedRecord`, and composes the log; a record that lacks a query of the scores is refused as before, with the file the engine read.

Changed 2026-12-18 (#9220 step C2, Ezz approved the design on 2026-12-18): the record's format is `SpeedRecord` of `@capricious/run` (`packages/run/src/speed-record.ts`), as `TrecRun` of `@zukhruf/evals` is the run file's: `parse(text)` gives a `RunSpeed` and refuses text that is no JSON, or JSON of another shape, with a `SyntaxError`; `stringify(speed)` gives the JSON. The run stage of `@capricious/cli` still builds the record and writes it beside the run file; `report` reads it with `parse`. The file is unchanged.

Decision-makers: Ezz, on the unit (milliseconds, as `Call.latencyMs` of `@zukhruf/evals`), on the place (`runs/<collection>/<system>.json` beside the unchanged TREC run file) and on the readers (`score` never reads it, `report` does) (2026-12-13, #8093); the implementer session of #8093, on the rest from the evidence below.

A run stage of `capricious` wrote one file, the TREC run file, and printed its system's index time, `<system>: indexed in <n> ms` (#7989). The time of each query was measured nowhere, and nothing was kept. A comparison of search systems for speed beside quality, such as the speed and quality Pareto front of the vector-search experiment, needs each run's build time, the time of each query and the wall time of all of them. The TREC run format is six fixed columns, `query Q0 document rank score tag`, with no room for a time, and trec_eval and BEIR measure only quality.

The leaders of speed beside quality keep the speed in the run's own record and work out the aggregates when a report reads it. The two surveys of #8093 read their sources, `~/.claude/scratch/research/query-time-in-retrieval-runs.md` and `~/.claude/scratch/research/speed-record-format-leaders.md`:

- ann-benchmarks writes one result file per run, with a `times` dataset (one time per query) beside `neighbors` and `distances`, and `build_time` as an attribute apart from the search (`ann_benchmarks/runner.py`, `results.py`). Its plots put recall against queries per second.
- VectorDBBench keeps one `Metric` per run with `load_duration`, `qps` and `serial_latency_p50`, `p95` and `p99` beside `recall` and `ndcg` (`vectordb_bench/metric.py:22-44`). Its `qps` is the queries over the wall time at a concurrency.
- OpenSearch Benchmark and Qdrant's vector-db-benchmark keep the latencies of each query and the throughput over the wall time, and show the percentiles beside recall.
- PyTerrier shows `mrt` beside the measures, and loses it when a saved TREC run is reused: a run format with no time cannot carry it (`pyterrier/_evaluation/_execution.py`).
- `@zukhruf/evals` models a run's build as `build: Call` (ADR 0016), each sample's time as `call: Call` (ADR 0012), and a run's wall time as `wall: { ms, concurrency }` (ADR 0017), with `Build`, `Latency` and `Throughput` sections, one row per run.

Changed 2026-12-15 (#8429, the approved plan's union of a whole and a resumed run): a run that fails, or whose process dies, resumes from a journal and asks only the queries that it lacks ([ADR 0009](./0009-a-run-resumes-from-a-journal-keyed-by-its-stage-fingerprint.md)), so a run can take two processes or more, each with its own build and wall time. The record gains `kind` and `retries`, how many times each query was asked again after a transient failure (ADR 0008), by query id beside `latencyMs`. `{ "kind": "whole", build, workers, concurrency, wallMs, latencyMs, retries, calls }` is the record of one process, its other fields as below; `{ "kind": "resumed", segments, latencyMs, retries, calls }` holds each process that answered a query, two or more, as `{ build, workers, concurrency, wallMs, queries }`. `latencyMs`, `retries` and `calls` keep their meaning in both kinds: each query's own values, from the process that answered it, the journal's for a query an earlier process answered. The report shows a whole run in `Build` and `Throughput` and each segment of a resumed run in a `resumed` section; `Latency` and `Cost` show both. A record with no `kind`, written before, reads as a whole run of no retry: no run asked a query again before c42b290, and none recorded it after. The report does not show retries: no section of `@zukhruf/evals/report` has a column for them, so they stay in the record.

## Decision

1. **The run stage writes a second output beside the run file, its speed record `runs/<collection>/<system>.json`.** The run file stays TREC and byte-identical to the one written before the record. The stage declares both outputs, so the lock records the record's hash.
2. **The record holds what was measured and nothing derived, in ms:**

   ```json
   {
     "build": { "replayed": false, "latencyMs": 134.905055 },
     "concurrency": 1,
     "wallMs": 3401.546195,
     "latencyMs": { "1": 3.641994000000011, "3": 8.433947999999987 }
   }
   ```

   `build` is a `Call` of `@zukhruf/evals`: the time of the system's factory, its index time (#7989). It is `{ replayed: false, latencyMs }` on every run, because the run stage calls the factory on every run and no factory tells it that it reused an index; `{ replayed: true }` is the record of a reused index, which a factory with such a cache would need to report first. `concurrency` is the `--concurrency` of the command. `wallMs` is the time of all the system's queries. `latencyMs` holds the time of each query's `retrieve` by query id, every query of the collection, a query with no passage included. The report works out the percentiles and the queries per second.

3. **`Runner` of `@capricious/run` measures the times and gives them beside each run.** It times `retriever.retrieve` with `performance.now()`, so a query's time is the system's alone and not the runner's reduction of its answer, and it times all the queries of a system for the wall time. `run()` gives `TimedRun[]`: `{ run, wallMs, latencyMs }`. The `Run` is unchanged.
4. **`score` never reads the record; `report` does.** The record is no input of the score stage, so a run's new times stale the report and no score. The report stage reads the record of each system now, as an input, and of each past version from its git blob at the revision, whose hash is in its definition. It builds each `RunLog` with `build` and `wall` from the record and each sample with `call: { replayed: false, latencyMs }`, and the page shows `Build`, `Latency` (p50, p95, p99) and `Throughput` (queries per second at the concurrency) after the verdicts, one row per run.
5. **A run with no record is an error, not a skip.** A run file made before this change, or a past revision that committed the run file and not the record, fails the report with `MissingSpeedRecordError`, which names the file (or the revision and the path) and the command that writes it, `capricious run <evaluation>`. A past revision that lacks the record blocks only the report: the comparison still compares.

## Considered Options

- **Times in the run file.** A TREC line has six fixed columns, and trec_eval-compatible readers would refuse a seventh.
- **Times as a measure in the scores file.** The score stage would read the times, and the paired tests would treat a time as a quality measure. PyTerrier computes `mrt` outside its evaluator for this reason.
- **A field of `Run` of `@zukhruf/evals/ranking`.** `Run` is the TREC run, the input of the scorers; a time is no fact of a ranking.
- **Seconds, as five of the seven leaders store them.** Ezz chose milliseconds, the unit of `Call.latencyMs`, so the record reads into `@zukhruf/evals` without a conversion.
- **Aggregates stored in the record (p50, p95, p99, QPS).** They can be worked out from the times at any time, and a stored aggregate can disagree with its times.
- **A `.timings.json` name with `indexMs` and `queries` keys**, the first design of #8093. The second survey found the leaders keep the speed in the run's own record under the names of their result model; the keys follow `@zukhruf/evals`.

## Consequences

- Every run stage of a root is stale once: `stages.ts`, in every stage's code, changed, and the run stage declares a new output. A rerun writes run files byte-identical to before and a new record.
- A record changes with every run, so a check that a rerun is byte-identical compares the run files and not the records.
- A comparison with a past version needs that revision to hold the record: commit the record with its run file. Until then, `plan` shows the report as blocked.
- `Runner.run()` returns `TimedRun[]` in place of `Run[]`, and `ReportPage.page()` takes logs with `build`, `wall` and each sample's `call` (`TimedLog`). A script that calls either changes with this release.

## Confirmation

- `packages/cli/src/past-version.test.ts`, through the bin on a temporary root: a run writes the run file byte for byte as `@capricious/cli` 0.1.2 wrote it and the record with its four keys in order, one time per query; a changed record reruns the run stage, leaves `score` up to date and runs `report`; the page shows `build`, `latency` and `throughput` after `verdicts`; a revision with the run file and no record fails the report with the message, and the comparison compares.
- On the SciFact test split (2026-12-13), the run files of `sqlite-bm25` and `sqlite-bm25-unicode61` are byte-identical to those of `@capricious/cli` 0.1.2 and to retrieval-eval's committed `apps/scifact/output/runs/scifact/` (`cmp`).
