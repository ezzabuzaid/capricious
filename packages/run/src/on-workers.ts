import { addAbortListener } from 'node:events';
import { extname } from 'node:path';
import { Worker } from 'node:worker_threads';

import { ErrGroup } from '@zukhruf/async';
import type { Topics } from '@zukhruf/evals/ranking';
import type { QueryType } from '@zukhruf/retrieval';
import {
  Client,
  ConnectionSupervisor,
  type RpcMessage,
  WorkerConnection,
} from '@zukhruf/rpc';

import type { Answering, BuildSystem, Progress } from './answering.ts';
import { type WorkerMethods, answers, errors, tag } from './protocol.ts';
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
// promise rejects once each worker whose system is built has exited. A worker
// that is still building is left behind: it exits once its build has settled
// and its scope is disposed of, unless the process ends first.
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
      readonly signal: AbortSignal;
      readonly progress?: Progress;
    },
  ): Promise<readonly Outcome[]> {
    signal.throwIfAborted();
    const { concurrency } = this.#runner;
    // Aborted by the loss of a worker and by a rejection of the progress.
    const stop = new AbortController();
    const threads = Array.from({ length: this.#workers }, () =>
      this.#start(stop),
    );
    // The threads whose build has not settled.
    const building = new Set(threads);
    const options = {
      limit: Infinity,
      signal: AbortSignal.any([signal, stop.signal]),
    };
    // The progress's promises: no query waits for them, and the run settles
    // only once they have.
    const handed: Promise<void>[] = [];
    const hand = (promise: Promise<void> | undefined) => {
      if (promise === undefined) return;
      handed.push(promise);
      promise.catch((error: unknown) => stop.abort(error));
    };
    try {
      const builds = await ErrGroup.map(
        threads,
        options,
        async (thread, signal) => {
          try {
            return await thread.client.call('build', [], { signal });
          } finally {
            if (!signal.aborted) building.delete(thread);
          }
        },
      );
      hand(
        progress?.began({
          build: {
            replayed: false,
            latencyMs: Math.max(...builds.map(({ buildMs }) => buildMs)),
            calls: builds.flatMap(({ buildCalls }) => buildCalls),
          },
          workers: this.#workers,
          concurrency,
        }),
      );
      const started = performance.now();
      const outcomes = new Map<string, Outcome>();
      // Each slot of a worker takes its next query from this one iterator, so
      // one slow query holds back no share of the others. A slot more than the
      // queries would ask nothing, and the concurrency may be Infinity.
      const queries = topics.queries.keys();
      const slots = threads.flatMap((thread) =>
        Array.from(
          { length: Math.min(concurrency, topics.queries.size) },
          () => thread,
        ),
      );
      await ErrGroup.map(slots, options, async ({ client, notify }, signal) => {
        using _abort = addAbortListener(signal, () => notify('abort'));
        for (const query of queries) {
          // The call gets no signal: an answer that comes after the abort
          // still goes to the progress, so a journal keeps it (ADR 0009).
          const { outcome, calls } = await client.call('answer', [query]);
          outcomes.set(query, outcome);
          hand(progress?.answered(outcome, calls, performance.now() - started));
          if (signal.aborted) return;
        }
      });
      await Promise.all(handed);
      return Array.from(topics.queries.keys(), (query) => {
        const outcome = outcomes.get(query);
        if (outcome === undefined)
          throw new Error(`no worker gave the outcome of query ${query}`);
        return outcome;
      });
    } catch (error) {
      for (const { notify } of threads) notify('abort');
      throw error;
    } finally {
      for (const { notify } of threads) notify('close');
      await Promise.all(
        threads
          .filter((thread) => !building.has(thread))
          .map(({ exited }) => exited),
      );
      await Promise.allSettled(handed);
    }
  }

  // Starts a worker thread and the link to it. The loss of the thread aborts
  // stop with the error that ended it, or with one that names its exit code.
  #start(stop: AbortController) {
    const { url, factory, data } = this.#system;
    const workerData: WorkerJob = {
      module: url.href,
      factory,
      data,
      depth: this.#runner.depth,
    };
    const worker = new Worker(workerEntry, { workerData });
    const { promise: exited, resolve }: PromiseWithResolvers<void> =
      Promise.withResolvers();
    // The connection hears the loss too, and rejects each call in flight with
    // an error that names no system module. The group reads that rejection only
    // after this event, which has aborted stop by then.
    worker.on('error', (error) => stop.abort(error));
    worker.once('exit', (code) => {
      stop.abort(
        new Error(
          `a worker of ${url.href} exited with code ${code} before its queries were answered`,
        ),
      );
      resolve();
    });
    const link = new ConnectionSupervisor(
      new WorkerConnection<RpcMessage>(worker, { tag }),
    );
    const client = new Client<WorkerMethods>(link, { errors, answers });
    // Tells nothing to a thread that has exited: its link refuses a
    // notification.
    const notify = (method: 'abort' | 'close') => {
      if (link.status === 'unavailable' || link.status === 'closed') return;
      client.notify(method, []);
    };
    return { client, notify, exited };
  }
}
