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

function isWorkerJob(value: unknown): value is WorkerJob {
  return (
    typeof value === 'object' &&
    value !== null &&
    'module' in value &&
    typeof value.module === 'string' &&
    'factory' in value &&
    typeof value.factory === 'string' &&
    'data' in value &&
    'depth' in value &&
    typeof value.depth === 'number'
  );
}

// What the module exports is checked for a function only.
function isFactory(
  value: unknown,
): value is SystemFactory<StructuredCloneable> {
  return typeof value === 'function';
}

// The system module's factory export.
async function factory({
  module,
  factory: name,
}: WorkerJob): Promise<SystemFactory<StructuredCloneable>> {
  const exports: unknown = await import(module);
  const exported: unknown =
    typeof exports === 'object' && exports !== null
      ? Reflect.get(exports, name)
      : undefined;
  if (!isFactory(exported))
    throw new TypeError(`${module} exports no function ${name}`);
  return exported;
}

if (parentPort === null)
  throw new Error('the worker of OnWorkers runs in a worker thread');
const job: unknown = workerData;
if (!isWorkerJob(job))
  throw new TypeError('the worker of OnWorkers got no worker job');
await serve(parentPort, () => factory(job), job);
