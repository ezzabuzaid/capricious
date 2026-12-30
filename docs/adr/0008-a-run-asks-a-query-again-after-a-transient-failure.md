# A run asks a query again after a transient failure

Status: Accepted 2026-12-15 (backlog #8429, plan step 3).

Changed 2026-12-30 (#12047): decision 2 asks again after a thrown error of a class that the system's retriever declares in `unavailable` (`isUnavailableError` of `@zukhruf/retrieval`, its ADR 0037), in place of a thrown `RetrieverUnavailableError`. Such an error that the system does not declare fails at once, as a bug does. A system lists its own classes, with no wrap, and an answer with `failures` holds those errors as they are. `InThread` and `OnWorkers` refuse a system whose `unavailable` is no array when they build it, with a `TypeError` that says what to write: a declared system runs with no typecheck, and without the check its own error would give way to a `TypeError` about undefined. The other decisions hold.

Changed 2026-12-26 (#10156, effb40b), decision 6: `Runner.answer` still rejects with the last error, but the run rejects with a `SystemFailedError` that holds the reason when a person can fix it, such as a 429 that outlasts the retries ([ADR 0004](./0004-a-run-answers-its-queries-on-worker-threads-each-with-its-own-system.md), decision 7). Any other thrown error rejects the run as before.

Changed 2026-12-25 (#10168): decision 2 judges a `RetryError` by its `lastError`, whatever its `reason`. The reason `maxRetriesExceeded` does not say that the last failure was retryable: `retryWithExponentialBackoff` of `@ai-sdk/provider-utils` counts the attempts before it asks whether to retry, so two 429s and then a `TypeError` end with that reason, and the runner asked a bug again. A `GatewayError` of `@ai-sdk/gateway` whose `isRetryable` is true, such as a 429, is transient too: it is no `APICallError`, so a bare one ended the run. A `GatewayResponseError` is judged by its `cause`, because the gateway makes one with the status 500 of a `TypeError` in `fetch`. The other decisions hold.

Changed 2026-12-18 (#9220 step C2): on workers, `serve` of `@capricious/run` (`packages/run/src/serve.ts`) calls `answer` in place of `serve-queries.ts`, and `CallScopedRunner` is gone: `InThread` and `OnWorkers` run each whole `answer` in the query's call scope. Decision 1 and its consequences hold.

Decision-makers: Ezz, on retrying and keeping a journal of a run ("Both now", 2026-12-14) and on the approved plan of #8429; the implementer session of step 3, on the rest from the evidence below.

A run stage fails on the first query that fails, and keeps nothing. With one thread, `Runner.run` answers through `ErrGroup.map`, which rejects with the first thrown error and drops every outcome it has (`packages/run/src/runner.ts`); on workers, a thrown error aborts every worker (ADR 0004, decision 7). A system that calls a hosted model or a remote index meets a 429, a 503 or a dropped connection now and then, and one of them at query 280 of 300 costs the whole run, and the money of a paid one.

The AI SDK already retries each model call: 2 retries by default, 2 s then 4 s, `Retry-After` followed up to 60 s, and only for an `APICallError` (or a `GatewayError`) whose `isRetryable` is true, which it sets for 408, 409, 429, 5xx and the network errors (`node_modules/ai/dist/default-stop-condition-*.js`, `retryWithExponentialBackoffRespectingRetryHeaders`; `@ai-sdk/provider-utils`, `retryWithExponentialBackoff`). When its retries run out it throws a `RetryError` with `reason: 'maxRetriesExceeded'`; when a retryable failure is followed by one that is not, a `RetryError` with `reason: 'errorNotRetryable'`. A query spans several model calls and calls that are not the AI SDK's (a system's own `fetch`), so a failure that outlasts the SDK's retries, or comes from outside it, still ends the run.

The leaders that run an evaluation over remote systems retry at two layers, or at one:

| Tool                | Each call                                                                                                                                                                        | Each item                                                                                                                                                                         |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| inspect_ai 0.3.297  | tenacity, exponential with jitter, a `should_retry` for each provider (`model/_retry.py`)                                                                                        | `retry_on_error=N` retries a sample on any error; off by default, so an error fails the eval (`_eval/eval.py:292`)                                                                |
| promptfoo 0.128.0   | `DEFAULT_RETRY_POLICY`: 3 retries, 1 s × 2^n, at most 60 s, ±20% jitter, `Retry-After` first; only 429, 502-504, timeouts and connection errors (`src/scheduler/retryPolicy.ts`) | none                                                                                                                                                                              |
| Arize Phoenix 5.0.0 | none                                                                                                                                                                             | `run_experiment(retries=3)` retries any exception but its own, at once (sync) or by requeueing (async) (`phoenix/client/resources/experiments/__init__.py`, `utils/executors.py`) |

(Read for #8429; the research is `capricious-decision-api-2026-12-14/run-retry-journal.md`. PyTerrier, the run format's own tool, has no retry.)

## Decision

1. **`Runner.answer` asks one query again after a transient failure, at most 2 times (3 attempts).** It is the one place every run passes, one thread or workers (`serve-queries.ts` calls `answer` on each worker), and a retry of one query against a remote system is a runner's own concern: any host of the Runner meets transient failures, so it passes the zero-consumer test. The AI SDK keeps its retry of each call, as inspect keeps its call layer under `retry_on_error`, so a query makes at most 3 × 3 provider attempts of one call.
2. **Only a transient failure is retried**:
   - an answer with `failures`: each is a `RetrieverUnavailableError` by the type of `RetrievalResult`, `@zukhruf/retrieval`'s name for "HTTP 503 or 429, a timeout of its own, a refusal";
   - a thrown `RetrieverUnavailableError` (a `NoRetrieverAnsweredError` is one);
   - a thrown `APICallError` whose `isRetryable` is true (`APICallError.isInstance`, so a second copy of the SDK is one too);
   - a thrown `RetryError` whose `reason` is `maxRetriesExceeded`: the SDK's own retries ran out on a retryable call.
3. **Everything else fails at once, as before**: the run's signal aborting (a failure after the abort is not retried, whatever it is), a passage from a document the corpus does not hold (the system's declaration; asking again cannot mend it), a non-retryable `APICallError` (a 400, a 401), a `RetryError` whose last error was not retryable, `LoadAPIKeyError`, and any other error, which is a bug or a declaration error. That is inspect's default and promptfoo's set, not Phoenix's "any exception": a bug answered three times costs three times.
4. **The wait before retry `n` (from 0) is `Backoff` of `@zukhruf/async`: from 0 to `min(60 s, 10 s · 2^n)`, full jitter, waited with `delay` on the clock the host gives.** It is longer than the SDK's 2 s and 4 s, which it has already waited; 60 s is promptfoo's cap; full jitter spreads the retries of queries that failed together. The numbers are not measured against a real 429 storm. `@zukhruf/async`'s ADR 0011 leaves the loop to the caller, so the Runner keeps the count and decides what to retry. `Runner` takes `clock` (`globalThis` in production, a fake clock in a test), as every wait of `@zukhruf/async` does (its ADR 0005).
5. **An abort during a wait stops it at once**: `delay` takes the run's signal and rejects with its reason, as the retrieve in flight does.
6. **A failure that outlasts the retries ends as before.** A thrown error rejects the run with the last error; an answer with failures is a failed outcome, and the run a `RunError` that names the last answer's failures.
7. **The outcome records `retries`, how many times its query was asked again**, and `latencyMs` times the last retrieve only, so a query's time stays the system's and not the runner's waits. The outcome crosses from a worker as before (ADR 0004); the run stage does not write `retries` yet: the journal and the speed record take it in the next step of #8429 (done 2026-12-15, [ADR 0009](./0009-a-run-resumes-from-a-journal-keyed-by-its-stage-fingerprint.md): the journal's `answer` line and the speed record's `retries` by query id).

## Considered Options

- **A retry in the cli's run stage, around the whole system.** It would build the system again and ask every query again, and the one-thread and the worker paths would each need their own.
- **A retry middleware in `@zukhruf/model-middleware`.** That package leaves retries to the AI SDK's `maxRetries` loop (its ADR 0015) and only makes failures retryable; a query spans several calls and calls that are not the SDK's.
- **Retry any error (Phoenix).** A bug or a 400 would cost three attempts of every query before the run fails, and a paid system three times the money.
- **Raise the SDK's `maxRetries` instead.** It is the system's own setting, it covers only the SDK's calls, and a `RetrieverUnavailableError` of a system's own source never reaches it.
- **An option for the count and the waits.** One host and one policy; a host that needs another is a package gap to name then.

## Consequences

- A run that meets a 429 storm takes up to 10 s + 20 s of waits on a query before it fails, so a failing run fails later than before.
- A paid system can make up to 9 provider attempts of one call; a `budgetMiddleware` of `@zukhruf/model-middleware` refuses the retries once its budget is spent.
- The calls of every attempt land in the query's call scope (`CallScopedRunner` scopes the whole `answer`), so the speed record keeps the calls that failed too: they were made, and paid.
- `new Runner({ depth, concurrency, clock })`: every host gives a clock.

## Confirmation

- `packages/run/src/runner.test.ts`, on a clock whose timers fire at once: each transient kind twice, then an answer, gives one outcome with `retries: 2` after two waits of at most 10 s and 20 s; a third thrown transient failure rejects the run with that error after 3 retrieves; a third answer with failures is the failed outcome with `retries: 2` and the run a `RunError`; a non-retryable `APICallError`, a `LoadAPIKeyError`, a `RetryError` whose last error was not retryable, any other error, and a passage outside the corpus each fail at once with no wait; a transient failure after the abort fails at once; an abort during the wait rejects with the signal's reason and clears the timer.
- With `RETRIES` set to 0, 7 of these tests fail.
