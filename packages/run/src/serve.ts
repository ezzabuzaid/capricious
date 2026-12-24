// What a worker thread of OnWorkers runs (ADR 0004) once worker.ts has
// imported the system module: it builds the system, answers each query the
// main thread sends, and disposes the system's scope before it exits. Its
// imports are all static, so a lock follows every module it reaches.
import type { MessagePort } from 'node:worker_threads';

import { collectCalls } from './call-scope.ts';
import { recordModelCalls } from './model-calls.ts';
import type {
  FromWorker,
  StructuredCloneable,
  SystemFactory,
  ToWorker,
  WorkerJob,
} from './on-workers.ts';
import { Runner } from './runner.ts';

// Serves a worker's queries with the system that factory gives: a failure
// to give or to build the system is sent as the worker's failure.
export async function serve(
  port: MessagePort,
  factory: () => Promise<SystemFactory<StructuredCloneable>>,
  job: WorkerJob,
): Promise<void> {
  const send = (message: FromWorker) => port.postMessage(message);
  const controller = new AbortController();
  const ended: PromiseWithResolvers<void> = Promise.withResolvers();
  const tasks = new Set<Promise<void>>();
  const fail = (error: unknown) => {
    if (controller.signal.aborted) return;
    controller.abort();
    ended.reject(error);
  };
  // Queries come only after ready, so the handler that answers them is set
  // before ready is sent.
  const answering: {
    answer?: (query: string) => void;
  } = {};
  port.on('message', (message: ToWorker) => {
    switch (message.kind) {
      case 'query':
        return answering.answer?.(message.query);
      case 'abort':
        controller.abort();
        ended.resolve();
        return;
      case 'close':
        ended.resolve();
        return;
    }
  });

  const scope = new AsyncDisposableStack();
  try {
    recordModelCalls();
    const { topics, build } = await (await factory())(job.data);
    const started = performance.now();
    const { value: retriever, calls: buildCalls } = await collectCalls(() =>
      build(scope),
    );
    const buildMs = performance.now() - started;
    const runner = new Runner({
      depth: job.depth,
      concurrency: 1,
      clock: globalThis,
    });
    answering.answer = (query) => {
      const task = collectCalls(() => {
        const topic = topics.queries.get(query);
        if (topic === undefined)
          throw new Error(`the topics of the worker hold no query ${query}`);
        return runner.answer(topics, retriever, [query, topic], {
          signal: controller.signal,
        });
      })
        .then(
          ({ value: outcome, calls }) =>
            send({ kind: 'outcome', outcome, calls }),
          fail,
        )
        .finally(() => {
          tasks.delete(task);
        });
      tasks.add(task);
    };
    send({ kind: 'ready', buildMs, buildCalls });
    await ended.promise;
  } catch (error) {
    try {
      send({ kind: 'failed', error });
    } catch {
      // An error with a member that cannot be cloned goes as its text.
      send({ kind: 'failed', error: new Error(String(error)) });
    }
  } finally {
    controller.abort();
    await Promise.allSettled(tasks);
    await scope.disposeAsync();
    port.close();
  }
}
