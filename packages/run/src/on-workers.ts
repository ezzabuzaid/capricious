import { extname } from 'node:path';
import { Worker } from 'node:worker_threads';

import type { ModelCall } from '@zukhruf/evals';
import type { Topics } from '@zukhruf/evals/ranking';
import type { QueryType } from '@zukhruf/retrieval';

import type { Answering, BuildSystem, Progress } from './answering.ts';
import type { Outcome, Runner } from './runner.ts';

// A value that postMessage and workerData clone.
export type StructuredCloneable =
  | string
  | number
  | bigint
  | boolean
  | null
  | undefined
  | Date
  | RegExp
  | ArrayBuffer
  | ArrayBufferView
  | readonly StructuredCloneable[]
  | ReadonlyMap<StructuredCloneable, StructuredCloneable>
  | ReadonlySet<StructuredCloneable>
  | { readonly [key: string]: StructuredCloneable };

// What a worker builds and answers with: the topics it reads each query from,
// by the id the main thread sends, so a host's record is never cloned (ADR
// 0005), and the build of its system on them.
export type WorkerSystem<Q extends QueryType> = {
  readonly topics: Topics<Q>;
  readonly build: BuildSystem<Q>;
};

// The export of a system module that each worker calls with the module's
// data.
export type SystemFactory<D extends StructuredCloneable> = (
  data: D,
) => Promise<WorkerSystem<QueryType>>;

// The module that each worker imports to build its own system: it calls the
// module's export named factory, a SystemFactory, with data.
export type SystemModule = {
  readonly url: URL;
  readonly factory: string;
  readonly data: StructuredCloneable;
};

// What each worker thread gets: the system module by its href, as a URL is
// not cloned, and the depth of the runner it answers with.
export type WorkerJob = {
  readonly module: string;
  readonly factory: string;
  readonly data: StructuredCloneable;
  readonly depth: number;
};

// A query goes by its id: the worker reads the query from its own topics.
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

// The entry of each worker thread, which imports the system module.
const workerEntry = new URL(`./worker${extension}`, import.meta.url);

// What each worker runs on the system that the system module gives.
const servingModule = new URL(`./serve${extension}`, import.meta.url);

// Answers on worker threads, each of which builds its own system from the
// system module, with up to the runner's concurrency of queries in flight on
// each (ADR 0004). Each worker answers with a runner of the same depth on
// the real clock. The build is the slowest worker's factory, with the model
// calls of every worker's factory; a query's ms since the first query is
// measured on the main thread, which hands each event to the progress as it
// comes, so it is the progress's one writer (ADR 0009). An abort, a worker's
// error or exit, or a rejection of the progress, stops every worker, and the
// promise rejects once all have exited.
export class OnWorkers implements Answering<QueryType> {
  // The code that the workers run and that no import of the main thread
  // reaches, so a host that fingerprints the code of a run lists it: the
  // serving of the queries. The worker entry imports the system module by an
  // expression, which a lock cannot follow, so neither is listed; the host
  // lists what the system module's system is built from. It is the same for
  // every system, so a host lists it before it builds any.
  static readonly modules: readonly URL[] = [servingModule];
  readonly #system: SystemModule;
  readonly #workers: number;
  readonly #runner: Runner;

  constructor(
    system: SystemModule,
    { workers, runner }: { readonly workers: number; readonly runner: Runner },
  ) {
    this.#system = system;
    this.#workers = workers;
    this.#runner = runner;
  }

  async answer(
    topics: Topics<QueryType>,
    {
      signal,
      progress,
    }: {
      readonly signal?: AbortSignal;
      readonly progress?: Progress;
    } = {},
  ): Promise<readonly Outcome[]> {
    signal?.throwIfAborted();
    const queries = [...topics.queries.keys()];
    const workers = this.#workers;
    const { concurrency } = this.#runner;
    const job: WorkerJob = {
      module: this.#system.url.href,
      factory: this.#system.factory,
      data: this.#system.data,
      depth: this.#runner.depth,
    };
    const threads = Array.from(
      { length: workers },
      () => new Worker(workerEntry, { workerData: job }),
    );
    const exits = threads.map(
      (thread) =>
        new Promise<void>((resolve) => {
          thread.once('exit', () => resolve());
        }),
    );
    const send = (thread: Worker, message: ToWorker) =>
      thread.postMessage(message);
    const {
      promise: done,
      resolve,
      reject,
    }: PromiseWithResolvers<void> = Promise.withResolvers();
    let settled = false;
    const stop = (error: unknown) => {
      if (settled) return;
      settled = true;
      for (const thread of threads) send(thread, { kind: 'abort' });
      reject(error);
    };
    const onAbort = () => stop(signal?.reason);
    signal?.addEventListener('abort', onAbort, { once: true });
    // The progress's promises, awaited before the outcomes are given.
    const handed: Promise<void>[] = [];
    const hand = (promise: Promise<void> | undefined) => {
      if (promise === undefined) return;
      handed.push(promise);
      promise.catch(stop);
    };

    const builds: number[] = [];
    const buildCalls: ModelCall[] = [];
    const outcomes = new Map<string, Outcome>();
    const inFlight = new Map(threads.map((thread) => [thread, 0]));
    let next = 0;
    let started = 0;
    const finish = () => {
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
        // that was in flight, is still handed, so a journal keeps it; it
        // takes no next query.
        if (settled && message.kind !== 'outcome') return;
        switch (message.kind) {
          case 'ready':
            builds.push(message.buildMs);
            buildCalls.push(...message.buildCalls);
            if (builds.length < workers) return;
            hand(
              progress?.began({
                build: {
                  replayed: false,
                  latencyMs: Math.max(...builds),
                  calls: buildCalls,
                },
                workers,
                concurrency,
              }),
            );
            started = performance.now();
            if (queries.length === 0) {
              finish();
              return;
            }
            for (const each of threads) dispatch(each);
            return;
          case 'outcome':
            outcomes.set(message.outcome.query, message.outcome);
            hand(
              progress?.answered(
                message.outcome,
                message.calls,
                performance.now() - started,
              ),
            );
            inFlight.set(thread, (inFlight.get(thread) ?? 1) - 1);
            if (settled) return;
            if (outcomes.size === queries.length) {
              finish();
              return;
            }
            dispatch(thread);
            return;
          case 'failed':
            stop(message.error);
            return;
        }
      });
      thread.on('error', stop);
      thread.on('exit', (code) =>
        stop(
          new Error(
            `a worker of ${this.#system.url.href} exited with code ${code} before its queries were answered`,
          ),
        ),
      );
    }

    try {
      await done;
      await Promise.all(handed);
    } catch (error) {
      // The progress can reject after the last outcome, when no worker is
      // told to stop yet. A worker exits once each query it had in flight
      // has posted its outcome or ended with the abort, so once every worker
      // has exited, each outcome that came is handed; the failure is given
      // once they are written (ADR 0009).
      for (const thread of threads) send(thread, { kind: 'abort' });
      await Promise.all(exits);
      await Promise.allSettled(handed);
      throw error;
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
    for (const thread of threads) send(thread, { kind: 'close' });
    await Promise.all(exits);
    return queries.map((query) => {
      const outcome = outcomes.get(query);
      if (outcome === undefined)
        throw new Error(`no worker gave the outcome of query ${query}`);
      return outcome;
    });
  }
}
