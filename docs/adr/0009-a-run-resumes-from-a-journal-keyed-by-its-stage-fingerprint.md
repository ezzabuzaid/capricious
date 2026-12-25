# A run resumes from a journal keyed by its stage's fingerprint

Status: Accepted 2026-12-15 (backlog #8429, plan step 4).

Changed 2026-12-25 (#10649), decision 6: the run file and the speed record are on the disk before the stage removes the journal. Each is written with `durableWrite` of `@zukhruf/fs`, which syncs the file and its folder, so a power loss after the removal takes neither. The stage's lock entry is still not durable: `@zukhruf/incremental` writes it after the stage ends, so after the journal is gone, and does not sync it (zukhruf #10821). A process that is killed before that write, or a power loss that takes it, leaves the stage stale, and the next command asks every query again although the run file is there. Removing the journal only after the engine has recorded the stage is #10822.

Changed 2026-12-25 (#9203): the `outcome` message and its handler of decision 4 are gone. The main thread asks each query with a call of the worker's method `answer` over `@zukhruf/rpc`, and hands the outcome that the call gives to the progress, the `RunJournal`, which appends the line of each query that succeeded (`OnWorkers.answer`, `packages/run/src/on-workers.ts`). The rule of decision 4 holds: the call gets no abort signal, so an answer that comes after the run is aborted, as by the loss of another worker, is written too and its slot takes no next query, and the failure is given once every worker has exited and each write has settled.

Changed 2026-12-25 (#10293, Ezz approved the design on 2026-12-25): `.journal/` holds a second kind of journal, the replies of a judging that has not ended, in `judgments/` and `judge-checks/` of the split's folder ([ADR 0018](./0018-the-judge-stage-keeps-each-paid-reply-in-a-journal-and-settles-it-at-the-next-start.md)). This record's decisions are for the journal of a run: a judge's has no key, is not deleted unread and keeps failed replies.

Changed 2026-12-18 (#9220 step C5, Ezz approved the design on 2026-12-18): the engine left `@capricious/cli` for `@capricious/stages` ([ADR 0013](./0013-the-engine-is-capricious-stages-the-bin-parses-renders-and-exits.md)). The run stage's journal is `runJournal` of `packages/stages/src/run-stage.ts`. The engine's code that this record names under `packages/cli/src/` is under `packages/stages/src/`, and `stages.ts` is split into modules: `stages.ts` declares the stages and is the code that every stage lists, and the stage bodies are `run-stage.ts`, `judge-stage.ts`, `agreement-stage.ts`, `score-stage.ts`, `operands.ts`, `compare-stage.ts` and `confirm-stage.ts`. The pointers below name the new paths; what the record tells of the code as it was stays as written.

Changed 2026-12-18 (#9220 step C4, Ezz approved the design on 2026-12-18): the mapping of a resumed record onto the page's `ResumedSpeed` of decision 10, each segment's `answers` its `queries` and its concurrency its workers times the concurrency of each, is `timedLog` of `@capricious/report` (`packages/report/src/timed-log.ts`), not the report stage of `@capricious/cli`, which reads the record and gives it to `timedLog`.

Changed 2026-12-18 (#9220 step C2, Ezz approved the design on 2026-12-18): the journal is `RunJournal` of `@capricious/run` (`packages/run/src/run-journal.ts`), keyed by a fingerprint, not by the engine's stage identity: `new RunJournals({ folder, system })` are a system's journals: `open(fingerprint)` deletes those of other keys and gives the journal, and `prune()` deletes them all. The run stage of `@capricious/cli` opens it with the stage's fingerprint, or discards them for an untracked stage, and writes the `.gitignore` of decision 2 itself. A `RunJournal` is the `Progress` of the run's `Answering`, so `InThread` and `OnWorkers` append its lines in the order of decision 4; a segment starts at its process's first answer, so a rerun that asks no query adds none, and the record of a run whose journal holds every answer has the journal's segments alone; `CallScopedRunner` and the callbacks of `answerOnWorkers` are gone.

Decision-makers: Ezz, on retrying and keeping a journal of a run ("Both now", 2026-12-14), on keying the journal by the stage's fingerprint, and on the speed record as a union of a whole and a resumed run (the approved plan of #8429); the implementer session of step 4, on the rest from the evidence below.

Since ADR 0008 a run asks a query again after a transient failure. A run that still fails, or whose process dies, kept nothing: `runSystem` wrote no file until every query had its outcome, so a paid run that died at query 280 of 300 asked all 300 again, and paid for them again.

The leaders that run an evaluation over remote systems keep a record of each item as it ends, and a rerun runs only the items the record lacks (`run-retry-journal.md` of `~/.claude/scratch/research/capricious-decision-api-2026-12-14/`):

- inspect_ai 0.3.297 writes each sample to its `.eval` log as it ends; `eval_retry(log)` reuses each sample with no error and runs the rest (`_eval/eval.py:1711-1760`, `_eval/task/log.py:206-208`). Its `eval_set` pairs a task with its log by a hash of the task's file, arguments, model, solver and config.
- Arize Phoenix's `resume_experiment` runs only the incomplete runs of an experiment, the missing and the failed ones (`client/resources/experiments/__init__.py:1230-1389`).
- promptfoo 0.128.0's `--resume` replays the stored config and counts an error as done; `--retry-errors` runs it again (`src/evaluator/engine.ts:1804-1856`).
- PyTerrier's `save_mode='reuse'` reuses a whole run file by the system's name and deletes the partial file on any error (`_evaluation/_execution.py:193-216`): the opposite of a journal.

No leader keys the record by the code. `@zukhruf/incremental` does: since its ADR 0012 a stage gets its own identity, `{ kind: 'tracked', fingerprint }`, the hash of the definition, the modules, the packages and the inputs that its lock entry records, or `{ kind: 'untracked' }` when its code cannot be known.

## Decision

1. **A run stage keeps a journal of `@zukhruf/journal` at `<outDir>/.journal/<collection>/<split>/<system>.<key>.jsonl`**, where the key is the first 12 hex digits of its fingerprint after `sha256:`. The identity is in the path and the journal checks no binding (`@zukhruf/journal` ADR 0002, `@zukhruf/checkpoint` ADR 0003). The stage declares no journal as its output: the engine would find it missing once the run deletes it, and the journal would enter the output fingerprints. No stage reads `.journal/`.
2. **The root of the journals ignores itself.** The bin writes `<outDir>/.journal/.gitignore` with `*` when it is missing, as pytest's cache folder does, so a root that commits its outDir needs no line of its own.
3. **On start, the stage deletes each journal of the system under another key**: the run of another code, definition or collection, whose answers are worth nothing now. A system whose key holds a dot shares a prefix with another system's journals, so a file is deleted only when the rest of its name is a key alone.
4. **The main thread is the journal's one writer.** A process appends a `segment` line once its system is built, before its first query: the build with its model calls, the workers and the concurrency. Then it appends an `answer` line for each query that succeeded, as the outcome comes: the query, its `latencyMs`, its `retries`, its documents with their scores, its model calls, and `wallMs`, the ms from the process's first query to the end of this answer. With one thread, `CallScopedRunner` appends in `answer` before it returns, so with a concurrency of 1 the next query starts after the line is written. On workers, the main thread appends in its `outcome` handler. An outcome that a worker posts after another worker's failure, of a query that was in flight, is appended too and takes no next query; the failure is given once every worker has exited and each outcome that came is written, so a paid answer in flight is not paid twice. A failed outcome is not written, so a rerun asks it again, as Phoenix and inspect do.
5. **A rerun reads the journal and asks only the queries it lacks.** When the journal holds every answer (the run failed after its last answer, before its run file landed), it builds no system: no factory and no worker runs, and the run file and the speed record come from the journal and its segments alone. It assembles the outcomes of the journal and of its own process in the order of the topics' queries, so the run file is byte for byte the one of a run that never stopped. A torn last line, which a crash leaves, is dropped and its query asked again (`@zukhruf/journal` ADR 0001); any other bad line fails the stage with `CorruptJournalError`, which names the file and the line.
6. **The stage removes the journal after the run file and the speed record are written.** A failed stage leaves it; the lock already leaves a failed stage stale, so the next command runs the stage and finds it.
7. **A stage whose code is untracked keeps no journal**, as DVC keeps no run-cache for an `always_changed` stage: with no fingerprint, nothing tells a changed system from the one that wrote the journal. Such a stage runs whole each time, as before, and deletes each journal of its system that a tracked run left, so no later run of the same code resumes from answers older than the runs between.
8. **The speed record is a union of two kinds** (ADR 0003, note of 2026-12-15):
   - `{ "kind": "whole", build, workers, concurrency, wallMs, latencyMs, retries, calls }`: a run of one process, the fields of before and `retries`;
   - `{ "kind": "resumed", segments, latencyMs, retries, calls }`: each process that answered a query, two or more, in the order they ran. A segment is `{ build, workers, concurrency, wallMs, queries }`: its build with its model calls, its workers and concurrency, the wall time of the queries it answered, and how many it answered.

   `latencyMs`, `retries` and `calls` keep each query's own values, from the process that answered it, so a resumed query keeps the time, the retries and the calls it was paid for. `retries`, how many times each query was asked again by query id, is what ADR 0008 (decision 7) left to this step; it comes from the outcome, or from the journal's `answer` line for a query an earlier process answered. A process that answers no query, because the journal held every answer, is no segment. A run whose only process that answered is an earlier one is whole.

9. **The segments come from the journal's own lines.** A process writes its `segment` line before its first answer, and each `answer` line belongs to the `segment` line before it: a segment's `queries` is the count of its answers, and its `wallMs` the largest `wallMs` of its answers. A process that dies cannot write a line at its end, so a segment's wall time is the time to its last answer that was written. A segment line with no answer after it is dropped.
10. **The report marks a resumed run.** Build and Throughput of `@zukhruf/evals` hold one build and one wall time per run, so they show the whole runs only. A section of `@capricious/report`, `Resumed`, shows each segment of each resumed run: its build, its answers, its concurrency and its wall time. Latency and Cost show every run, from the times and calls of its queries.

## Considered Options

- **`@zukhruf/checkpoint`'s SQLite store, keyed by query.** Its positions model an ordered stream (its ADR 0010), and a run ends its queries out of order across workers; a SQLite file and a schema to apply are heavier than a file of lines.
- **A key that capricious computes itself**, the hash of the definition and the files of the stage's `code` list. It misses an edit of a module that a system imports and of an installed package, which the lock sees (incremental ADR 0011), so a journal could reuse answers of an older system.
- **The segments in a second file, or in a header the stage rewrites.** A rewrite is no append, and a second file is a second thing to key, ignore and remove. The journal's own lines say which process answered what.
- **A segment line at the end of each process.** A process that dies writes no last line, and the run that dies is the one a journal is for.
- **A whole record whose `build` and `wallMs` sum the segments.** The sum of two builds is no build of the system, and two processes can run at different concurrencies.
- **The model-call cache of `@zukhruf/model-middleware` alone.** It covers only the AI SDK's calls of a system that wraps its models, not a system's own `fetch`, and a replayed call would be recorded as a fresh one in the speed record.

## Consequences

- Every run stage of a root is stale once: `stages.ts` changed, and each run stage writes a speed record with `kind`.
- A record written before this change has no `kind`. A past operand reads its record from a git blob at its revision, which no rerun rewrites, so a record with no `kind` reads as a whole run, as a record with no `calls` reads as one of no call (#8119).
- `ReportPage.page()` takes logs whose info is a `WholeSpeed` (`kind`, `build`, `wall`) or a `ResumedSpeed` (`kind`, `segments`); `answerOnWorkers` takes the queries to ask and `built` and `answered` callbacks; `CallScopedRunner` takes `answered`.
- A rerun with a query left builds the system again: the journal keeps the answers, not the index. A rerun whose journal holds every answer builds nothing.
- The outDir of a root that ran a tracked run stage holds `.journal/` with its `.gitignore`, and an empty folder for each split, after the run ends.

## Confirmation

`packages/cli/src/past-version.test.ts`, through the bin on a temporary root, with a system that stops at a named query while a marker file is there:

- a run whose process exits, or whose system throws, at its second query leaves a journal of the first; the rerun asks only the second and the third, writes the run file of a run that never stopped, removes the journal, and writes a record of kind `resumed` with segments of 1 and 2 queries;
- on 2 workers, the rerun asks exactly the queries that the journal lacks, and the record has 2 segments of 2 workers;
- an edit of the system's file deletes the journal of the earlier code and asks every query again;
- a system file that imports a module by an expression keeps no journal, and its rerun asks every query and writes a whole record;
- a journal whose last line is cut short drops it, and the rerun asks that query again;
- on 2 workers, a query that fails while another is in flight leaves the in-flight answer in the journal, and the rerun does not ask it again;
- a system that retries a query once and makes a model call in each retrieve, and dies at its third query: the resumed record holds exactly the journal's `latencyMs`, `retries` and `calls` of the first two;
- a process that dies at its first query is no segment: the resumed record has segments of 2 and 1 queries;
- a run whose run file cannot be written after its last answer: the rerun runs no factory, asks nothing, writes the run file of a run that never stopped and a whole record, and removes the journal;
- an untracked run of a system deletes the journal that a tracked run of it left;
- the report of a resumed run against a whole past run shows Build and Throughput of the whole run and a `resumed` section of 2 segments.

Each of these mutations fails the test that names it: the filter of the asked queries removed (the rerun asks `apple, banana, cherry`, not `banana, cherry`); a late outcome on workers dropped (the journal holds `[]`, not `q2`); the journal writing `retries` 0, or reading no `calls` (the record's `q1` loses its retry or its 2 calls); a segment of no answer kept (segments of 0, 2 and 1 queries); a system built when the journal holds every answer (the factory runs twice); an untracked run that keeps old journals (one is left).
