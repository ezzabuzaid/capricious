// What a worker thread of a run runs (ADR 0004) once run-worker.ts has found
// its declarations: it builds the system, answers each query the main thread
// sends, and disposes the system's scope before it exits. It imports no
// loader of declared files, so the run stage's code lists it beside the
// system's file and the collection's file, and the lock knows every module
// that it reaches.
import type { MessagePort } from 'node:worker_threads';

import type { QueryType } from '@zukhruf/retrieval';

import { Runner } from '@capricious/run';

import { collectCalls } from './call-scope.ts';
import type { Evaluation, System } from './declarations.ts';
import { loadEachCollectionOnce, systemTopics } from './load-collection.ts';
import { recordModelCalls } from './model-calls.ts';
import type { FromWorker, ToWorker } from './run-workers.ts';

// The values of the declarations that a worker serves: the system that its
// evaluation declares under the job's key, its collection, the split that
// the run answers and its depth.
export type Served = {
  readonly system: System<QueryType>;
  readonly collection: Evaluation<QueryType>['collection'];
  readonly split: string;
  readonly depth: number;
};

// A failure to find the declarations is sent as the worker's failure, as a
// failure to build the system is.
export async function serveQueries(
  port: MessagePort,
  find: () => Promise<Served>,
): Promise<void> {
  const send = (message: FromWorker) => port.postMessage(message);
  const controller = new AbortController();
  const ended = Promise.withResolvers<void>();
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
        return ended.resolve();
      case 'close':
        return ended.resolve();
    }
  });

  const scope = new AsyncDisposableStack();
  try {
    recordModelCalls();
    const { system, collection: declared, split, depth } = await find();
    const { topics, snapshot } = await systemTopics(
      declared,
      split,
      loadEachCollectionOnce(),
    );
    const started = performance.now();
    const { value: retriever, calls: buildCalls } = await collectCalls(() =>
      system(topics, scope, snapshot),
    );
    const buildMs = performance.now() - started;
    const runner = new Runner({ depth, concurrency: 1, clock: globalThis });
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
        .finally(() => tasks.delete(task));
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
