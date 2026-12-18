// The entry of a worker thread of a run (ADR 0004): it finds the system that
// the evaluation declares under the job's key, from the declarations as the
// main thread found it, and serves it. Its loader imports a declared file by
// an expression, which the lock cannot follow, so no stage's code lists this
// module; the run stage lists serve-queries.ts and the declared files.
import { parentPort, workerData } from 'node:worker_threads';

import { EvaluationLoader } from '@capricious/declarations/loaders';

import type { WorkerJob } from './run-workers.ts';
import { serveQueries } from './serve-queries.ts';

const job: WorkerJob = workerData;
if (parentPort === null)
  throw new Error('run-worker runs in a worker thread of a run stage');
await serveQueries(parentPort, async () => {
  const { evaluation } = await new EvaluationLoader({
    srcDir: job.srcDir,
  }).load(job.evaluation);
  const system = evaluation.systems[job.system];
  if (system === undefined)
    throw new Error(
      `evaluation ${job.evaluation} declares no system ${job.system}`,
    );
  return {
    system,
    collection: evaluation.collection,
    split: job.split,
    depth: evaluation.depth,
  };
});
