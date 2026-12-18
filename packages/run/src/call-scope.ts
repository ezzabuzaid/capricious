// The call scope of a run (#8119): the model calls that the AI SDK's
// telemetry records (model-calls.ts) land in the scope that the current async
// context runs in, one query's answer or a system's build. It stays internal
// to the Answering strategies: the package exports no way to record a call
// (Ezz, 2026-12-14).
import { AsyncLocalStorage } from 'node:async_hooks';

import type { ModelCall } from '@zukhruf/evals';

const scope = new AsyncLocalStorage<ModelCall[]>();

// Records a model call into the scope it is made in, so a run keeps it under
// the query or the build that made it. A call made outside any scope, or
// after its scope has ended, is dropped: no query or build owns it. A promise
// that one query starts and another awaits records its calls under the first.
export function recordCall(call: ModelCall): void {
  scope.getStore()?.push(call);
}

// Runs work in a scope of its own and returns its value with the model calls
// recorded during it, in the order they were recorded.
export async function collectCalls<T>(
  work: () => Promise<T>,
): Promise<{ readonly value: T; readonly calls: readonly ModelCall[] }> {
  const calls: ModelCall[] = [];
  const value = await scope.run(calls, work);
  // A copy, so a call recorded after the scope ends reaches no record.
  return { value, calls: [...calls] };
}
