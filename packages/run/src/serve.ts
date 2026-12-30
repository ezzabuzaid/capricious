// What a worker thread of OnWorkers runs (ADR 0004): it builds the system
// that worker.ts imports, answers each query the main thread calls it with,
// and disposes the system's scope before the thread exits. Its imports are
// all static, so a lock follows every module it reaches.
import type { MessagePort } from 'node:worker_threads';

import { Future } from '@zukhruf/async';
import {
  ConnectionSupervisor,
  ParentPortConnection,
  type RpcMessage,
  Server,
} from '@zukhruf/rpc';

import { buildSystem } from './build-system.ts';
import { collectCalls } from './call-scope.ts';
import { recordModelCalls } from './model-calls.ts';
import type {
  StructuredCloneable,
  SystemFactory,
  WorkerJob,
} from './on-workers.ts';
import { type WorkerMethods, errors, params, tag } from './protocol.ts';
import { Runner } from './runner.ts';
import { explainFailure } from './system-failure.ts';

// Serves the main thread's calls with the system that factory gives: a
// failure to give or to build the system rejects the call to build.
export function serve(
  port: MessagePort,
  factory: () => Promise<SystemFactory<StructuredCloneable>>,
  job: WorkerJob,
): void {
  const link = new ConnectionSupervisor(
    new ParentPortConnection<RpcMessage>(port, { tag }),
  );
  const controller = new AbortController();
  // Apart from the run's abort, since the build's signal must not abort when a
  // run ends well: a child process that a build spawned with it would end with
  // an error event.
  const closing = new AbortController();
  const retrieving = AbortSignal.any([controller.signal, closing.signal]);
  const scope = new AsyncDisposableStack();
  const runner = new Runner({
    depth: job.depth,
    concurrency: 1,
    clock: globalThis,
  });
  const built = Future.run(() =>
    explainFailure(async () => {
      recordModelCalls();
      const { topics, build } = await (await factory())(job.data);
      controller.signal.throwIfAborted();
      const started = performance.now();
      const { value: retriever, calls: buildCalls } = await collectCalls(() =>
        buildSystem(() => build(scope, controller.signal)),
      );
      const buildMs = performance.now() - started;
      return { topics, retriever, buildMs, buildCalls };
    }),
  );
  const methods = {
    build: async () => {
      const { buildMs, buildCalls } = await built.wait();
      return { buildMs, buildCalls };
    },
    answer: async (query: string) => {
      const { topics, retriever } = await built.wait();
      const { value: outcome, calls } = await collectCalls(async () => {
        const topic = topics.queries.get(query);
        if (topic === undefined)
          throw new Error(`the topics of the worker hold no query ${query}`);
        return await explainFailure(() =>
          runner.answer(topics, retriever, [query, topic], {
            signal: retrieving,
          }),
        );
      });
      return { outcome, calls };
    },
    abort: () => controller.abort(),
    close: async () => {
      // Work that a retrieval left behind on its signal would keep the thread
      // from exiting.
      closing.abort();
      // A build that still runs gives the scope what it opens. One that never
      // settles must not keep the thread alive by the open port.
      port.unref();
      await Promise.allSettled([built.wait()]);
      // Keeps the thread alive until the scope is disposed of: the dispose may
      // wait on a handle that does not.
      port.ref();
      try {
        await scope.disposeAsync();
      } finally {
        await link.close();
        // A system that listens on the port would keep the thread alive.
        port.close();
      }
    },
  };
  new Server<WorkerMethods>(methods, { methods: params, errors }).serve(link);
}
