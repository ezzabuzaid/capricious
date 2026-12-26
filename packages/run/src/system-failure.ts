import { report } from '@zukhruf/errors';
import { modelCallError } from '@zukhruf/model-middleware/calls';

import { SystemFailedError } from './errors.ts';

// Runs work of a system, its build or its answer to a query, and rejects with a
// SystemFailedError when a person can fix what stopped it. A bug rejects as it
// is, so it keeps its stack. A worker calls this before the error crosses: its
// class, and so its mark, would not arrive.
export async function explainFailure<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    // Undefined for an error that is no failed model call.
    const reported = report(modelCallError(error) ?? error);
    if (reported.kind === 'unexpected') throw error;
    throw new SystemFailedError(reported.message);
  }
}
