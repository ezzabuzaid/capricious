// A worker thread of a run (ADR 0004): it builds its own system from the
// declarations, answers each query the main thread sends, and disposes the
// system's scope before it exits.
import { parentPort, workerData } from 'node:worker_threads';

import { Runner } from '@capricious/run';

import { EvaluationLoader } from './evaluation-loader.ts';
import type { FromWorker, ToWorker, WorkerJob } from './run-workers.ts';

async function serve(job: WorkerJob): Promise<void> {
  const port = parentPort;
  if (port === null)
    throw new Error('run-worker runs in a worker thread of a run stage');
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
    answer?: (query: readonly [string, string]) => void;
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
    const { evaluation } = await new EvaluationLoader({
      srcDir: job.srcDir,
    }).load(job.evaluation);
    const factory = evaluation.systems[job.system];
    if (factory === undefined)
      throw new Error(
        `evaluation ${job.evaluation} declares no system ${job.system}`,
      );
    const { collection, snapshot } = await evaluation.collection.load();
    const started = performance.now();
    const retriever = await factory(collection, scope, snapshot);
    const buildMs = performance.now() - started;
    const runner = new Runner({ depth: evaluation.depth, concurrency: 1 });
    answering.answer = (query) => {
      const task = runner
        .answer(collection, retriever, query, { signal: controller.signal })
        .then((outcome) => send({ kind: 'outcome', outcome }), fail)
        .finally(() => tasks.delete(task));
      tasks.add(task);
    };
    send({ kind: 'ready', buildMs });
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

await serve(workerData);
