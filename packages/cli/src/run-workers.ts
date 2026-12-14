import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

import type { TestCollection } from '@zukhruf/evals/ranking';

import type { Outcome } from '@capricious/run';

// What each worker builds: the system that the evaluation declares under its
// key, loaded from the srcDir as the main thread loaded it.
export type WorkerJob = {
  readonly srcDir: string;
  readonly evaluation: string;
  readonly system: string;
};

export type ToWorker =
  | { readonly kind: 'query'; readonly query: readonly [string, string] }
  | { readonly kind: 'close' }
  | { readonly kind: 'abort' };

export type FromWorker =
  | { readonly kind: 'ready'; readonly buildMs: number }
  | { readonly kind: 'outcome'; readonly outcome: Outcome }
  | { readonly kind: 'failed'; readonly error: unknown };

// The modules beside this one: .ts from the sources, .js from dist.
const extension = extname(fileURLToPath(import.meta.url));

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

// Answers every query of the collection on workers threads, each with its own
// system built from the declarations, and up to concurrency queries in flight
// on each (ADR 0004). The outcomes come back in the collection's order of
// queries, so the run is the run of one thread. buildMs is the slowest
// worker's factory; wallMs runs from every worker ready to the last outcome.
// An abort, a worker's error or a worker's exit stops every worker, and the
// promise rejects once all have exited.
export async function answerOnWorkers(
  job: WorkerJob,
  {
    collection,
    workers,
    concurrency,
    signal,
    built,
  }: {
    readonly collection: TestCollection;
    readonly workers: number;
    readonly concurrency: number;
    readonly signal: AbortSignal;
    // Called with the slowest factory's ms once every worker is ready,
    // before the first query.
    readonly built: (buildMs: number) => void;
  },
): Promise<{
  readonly buildMs: number;
  readonly wallMs: number;
  readonly outcomes: readonly Outcome[];
}> {
  signal.throwIfAborted();
  const queries = [...collection.queries];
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
  const { promise: answered, resolve, reject } = Promise.withResolvers<void>();
  let settled = false;
  const stop = (error: unknown) => {
    if (settled) return;
    settled = true;
    for (const thread of threads) send(thread, { kind: 'abort' });
    reject(error);
  };
  const onAbort = () => stop(signal.reason);
  signal.addEventListener('abort', onAbort, { once: true });

  const builds: number[] = [];
  const outcomes = new Map<string, Outcome>();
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
      if (settled) return;
      switch (message.kind) {
        case 'ready':
          builds.push(message.buildMs);
          if (builds.length < workers) return;
          built(Math.max(...builds));
          started = performance.now();
          if (queries.length === 0) return finish();
          for (const each of threads) dispatch(each);
          return;
        case 'outcome':
          outcomes.set(message.outcome.query, message.outcome);
          inFlight.set(thread, (inFlight.get(thread) ?? 1) - 1);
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
    await answered;
  } catch (error) {
    await Promise.all(exits);
    throw error;
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
  for (const thread of threads) send(thread, { kind: 'close' });
  await Promise.all(exits);
  return {
    buildMs: Math.max(...builds),
    wallMs,
    outcomes: queries.map(([query]) => {
      const outcome = outcomes.get(query);
      if (outcome === undefined)
        throw new Error(`no worker answered query ${query}`);
      return outcome;
    }),
  };
}
