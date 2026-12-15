// The call scope of a run (#8119): the model calls that the AI SDK's
// telemetry records (model-calls.ts) land in the scope that the current async
// context runs in, one query's answer or a system's build. It stays in the
// bin: @capricious/run exports no way to record a call (Ezz, 2026-12-14).
import { AsyncLocalStorage } from 'node:async_hooks';

import type { ModelCall } from '@zukhruf/evals';
import type { QueryType } from '@zukhruf/retrieval';

import { type Outcome, Runner } from '@capricious/run';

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

type Answered = (
  outcome: Outcome,
  calls: readonly ModelCall[],
) => Promise<void>;

// A Runner that answers each query in a scope of its own and hands its
// outcome with the calls it made to answered, once per query it answered.
// Runner's run answers each query with answer, so a run of one thread scopes
// each query too; the bin's test of a run on one worker proves that the
// calls land under their query.
export class CallScopedRunner extends Runner {
  readonly #answered: Answered;

  constructor({
    answered,
    ...options
  }: ConstructorParameters<typeof Runner>[0] & {
    readonly answered: Answered;
  }) {
    super(options);
    this.#answered = answered;
  }

  override async answer<Q extends QueryType>(
    ...args: Parameters<typeof Runner.prototype.answer<Q>>
  ): Promise<Outcome> {
    const { value, calls } = await collectCalls(() => super.answer(...args));
    await this.#answered(value, calls);
    return value;
  }
}
