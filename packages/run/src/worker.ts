// The entry of a worker thread of OnWorkers (ADR 0004): it imports the
// system module by its URL, which a lock cannot follow, and serves its
// system (serve.ts).
import { parentPort, workerData } from 'node:worker_threads';

import type {
  StructuredCloneable,
  SystemFactory,
  WorkerJob,
} from './on-workers.ts';
import { serve } from './serve.ts';

// The system module's factory export.
async function factory({
  module,
  factory: name,
}: WorkerJob): Promise<SystemFactory<StructuredCloneable>> {
  // What the module exports is checked for a function only.
  const exports: {
    readonly [name: string]: SystemFactory<StructuredCloneable> | undefined;
  } = await import(module);
  const exported = exports[name];
  if (typeof exported !== 'function')
    throw new TypeError(`${module} exports no function ${name}`);
  return exported;
}

if (parentPort === null)
  throw new Error('the worker of OnWorkers runs in a worker thread');
const job: WorkerJob = workerData;
await serve(parentPort, () => factory(job), job);
