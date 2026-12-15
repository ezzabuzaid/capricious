import { extname } from 'node:path';
import { Worker } from 'node:worker_threads';

import type { ModelCall } from '@zukhruf/evals';

import type { Outcome } from '@capricious/run';

// What each worker builds: the system that the evaluation declares under its
// key, loaded from the srcDir as the main thread loaded it, on the split of
// the evaluation's collection that the run answers.
export type WorkerJob = {
  readonly srcDir: string;
  readonly evaluation: string;
  readonly split: string;
  readonly system: string;
};

// A query goes by its id: the worker reads the query from its own topics, so
// a host's record is never cloned for the message (ADR 0005).
export type ToWorker =
  | { readonly kind: 'query'; readonly query: string }
  | { readonly kind: 'close' }
  | { readonly kind: 'abort' };

export type FromWorker =
  | {
      readonly kind: 'ready';
      readonly buildMs: number;
      readonly buildCalls: readonly ModelCall[];
    }
  | {
      readonly kind: 'outcome';
      readonly outcome: Outcome;
      readonly calls: readonly ModelCall[];
    }
  | { readonly kind: 'failed'; readonly error: unknown };

// The modules beside this one: .ts from the sources, .js from dist.
const extension = extname(import.meta.filename);

// The entry of each worker thread, which finds the declarations.
export const workerModule = new URL(
  `./run-worker${extension}`,
  import.meta.url,
);

// What each worker runs on the declarations it found: the run stage's code,
// beside the system's file and the collection's file.
export const servingModule = new URL(
  `./serve-queries${extension}`,
  import.meta.url,
);

// Answers the queries on workers threads, each with its own system built
// from the declarations, and up to concurrency queries in flight on each (ADR
// 0004). buildMs is the slowest worker's factory, and buildCalls the model
// calls of every worker's factory, as each builds its own system; wallMs runs
// from every worker ready to the last outcome, and outcomes and calls hold
// the outcome and the model calls of each query by query id. The main thread
// hands each to its callbacks as it comes, so it is their one writer (ADR
// 0009). An abort, a worker's error or a worker's exit, or a rejection of a
// callback, stops every worker, and the promise rejects once all have exited.
export async function answerOnWorkers(
  job: WorkerJob,
  {
    queries,
    workers,
    concurrency,
    signal,
    built,
    answered,
  }: {
    readonly queries: readonly string[];
    readonly workers: number;
    readonly concurrency: number;
    readonly signal: AbortSignal;
    // Called once every worker is ready, before the first query.
    readonly built: (build: {
      readonly buildMs: number;
      readonly buildCalls: readonly ModelCall[];
    }) => Promise<void>;
    // Called with each outcome as it comes, and the ms since the first query.
    readonly answered: (
      outcome: Outcome,
      calls: readonly ModelCall[],
      wallMs: number,
    ) => Promise<void>;
  },
): Promise<{
  readonly buildMs: number;
  readonly buildCalls: readonly ModelCall[];
  readonly wallMs: number;
  readonly outcomes: ReadonlyMap<string, Outcome>;
  readonly calls: ReadonlyMap<string, readonly ModelCall[]>;
}> {
  signal.throwIfAborted();
  const threads = Array.from(
    { length: workers },
    () => new Worker(workerModule, { workerData: job satisfies WorkerJob }),
  );
  const exits = threads.map(
    (thread) =>
      new Promise<void>((resolve) => thread.once('exit', () => resolve())),
  );
  const send = (thread: Worker, message: ToWorker) =>
    thread.postMessage(message);
  const { promise: done, resolve, reject } = Promise.withResolvers<void>();
  let settled = false;
  const stop = (error: unknown) => {
    if (settled) return;
    settled = true;
    for (const thread of threads) send(thread, { kind: 'abort' });
    reject(error);
  };
  const onAbort = () => stop(signal.reason);
  signal.addEventListener('abort', onAbort, { once: true });
  // The callbacks' promises, awaited before the answers are given.
  const handed: Promise<void>[] = [];
  const hand = (promise: Promise<void>) => {
    handed.push(promise);
    promise.catch(stop);
  };

  const builds: number[] = [];
  const buildCalls: ModelCall[] = [];
  const outcomes = new Map<string, Outcome>();
  const calls = new Map<string, readonly ModelCall[]>();
  const inFlight = new Map(threads.map((thread) => [thread, 0]));
  let next = 0;
  let started = 0;
  let wallMs = 0;
  const finish = () => {
    wallMs = performance.now() - started;
    settled = true;
    resolve();
  };
  // A worker with a free slot takes the next query, so one slow query holds
  // back no share of the others.
  const dispatch = (thread: Worker) => {
    for (
      let held = inFlight.get(thread) ?? 0;
      held < concurrency && next < queries.length;
      held++
    ) {
      const query = queries[next++];
      if (query === undefined) return;
      inFlight.set(thread, held + 1);
      send(thread, { kind: 'query', query });
    }
  };
  for (const thread of threads) {
    thread.on('message', (message: FromWorker) => {
      // An outcome that a worker posts after another's failure, of a query
      // that was in flight, is still handed, so a journal keeps it; it takes
      // no next query.
      if (settled && message.kind !== 'outcome') return;
      switch (message.kind) {
        case 'ready':
          builds.push(message.buildMs);
          buildCalls.push(...message.buildCalls);
          if (builds.length < workers) return;
          hand(built({ buildMs: Math.max(...builds), buildCalls }));
          started = performance.now();
          if (queries.length === 0) return finish();
          for (const each of threads) dispatch(each);
          return;
        case 'outcome':
          outcomes.set(message.outcome.query, message.outcome);
          calls.set(message.outcome.query, message.calls);
          hand(
            answered(
              message.outcome,
              message.calls,
              performance.now() - started,
            ),
          );
          inFlight.set(thread, (inFlight.get(thread) ?? 1) - 1);
          if (settled) return;
          if (outcomes.size === queries.length) return finish();
          return dispatch(thread);
        case 'failed':
          return stop(message.error);
      }
    });
    thread.on('error', stop);
    thread.on('exit', (code) =>
      stop(
        new Error(
          `a worker of system ${job.system} exited with code ${code} before its queries were answered`,
        ),
      ),
    );
  }

  try {
    await done;
    await Promise.all(handed);
  } catch (error) {
    // A callback can reject after the last outcome, when no worker is told
    // to stop yet. A worker exits once each query it had in flight has
    // posted its outcome or ended with the abort, so once every worker has
    // exited, each outcome that came is handed; the failure is given once
    // they are written (ADR 0009).
    for (const thread of threads) send(thread, { kind: 'abort' });
    await Promise.all(exits);
    await Promise.allSettled(handed);
    throw error;
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
  for (const thread of threads) send(thread, { kind: 'close' });
  await Promise.all(exits);
  return {
    buildMs: Math.max(...builds),
    buildCalls,
    wallMs,
    outcomes,
    calls,
  };
}
