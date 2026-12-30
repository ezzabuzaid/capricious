import { addAbortListener } from 'node:events';
import { inspect } from 'node:util';

import { ErrGroup, untilAborted } from '@zukhruf/async';
import type { QueryType } from '@zukhruf/retrieval';

import type { Topics } from '@capricious/collections';

import type { Answering, BuildSystem, Progress } from './answering.ts';
import { buildSystem } from './build-system.ts';
import { collectCalls } from './call-scope.ts';
import { recordModelCalls } from './model-calls.ts';
import type { Outcome, Runner } from './runner.ts';
import { explainFailure } from './system-failure.ts';

// Answers on the thread that calls it: one system, built when the queries are
// asked, answers up to the runner's concurrency of them at once.
export class InThread<Q extends QueryType> implements Answering<Q> {
  readonly #build: BuildSystem<Q>;
  readonly #runner: Runner;

  constructor(build: BuildSystem<Q>, runner: Runner) {
    this.#build = build;
    this.#runner = runner;
  }

  async answer(
    topics: Topics<Q>,
    {
      signal,
      progress,
    }: {
      readonly signal: AbortSignal;
      readonly progress?: Progress;
    },
  ): Promise<readonly Outcome[]> {
    signal.throwIfAborted();
    recordModelCalls();
    // The build's signal, apart from the caller's: the caller may abort its own
    // after a run that ended well, and a child process that a build spawned
    // with it would end with an error event.
    const run = new AbortController();
    using _abort = addAbortListener(signal, () => run.abort(signal.reason));
    await using owner = new AsyncDisposableStack();
    // Nested in its owner, which an abort moves: a stack that is moved itself
    // takes nothing more from the build that holds it.
    const scope = owner.use(new AsyncDisposableStack());
    const asked = performance.now();
    const building = collectCalls(() =>
      explainFailure(() => buildSystem(() => this.#build(scope, run.signal))),
    );
    let built: Awaited<typeof building>;
    try {
      built = await untilAborted(building, signal);
    } catch (error) {
      if (signal.aborted) void disposeOnceSettled(building, owner.move());
      throw error;
    }
    const { value: retriever, calls } = built;
    await progress?.began({
      build: {
        replayed: false,
        latencyMs: performance.now() - asked,
        calls,
      },
      workers: 1,
      concurrency: this.#runner.concurrency,
    });
    const started = performance.now();
    // Awaited here, so the scope outlives every query.
    return await ErrGroup.map(
      topics.queries,
      { limit: this.#runner.concurrency, signal },
      async (query, signal) => {
        // Each query's answer runs in a scope of its own, so its model calls
        // are its own.
        const { value: outcome, calls } = await collectCalls(() =>
          explainFailure(() =>
            this.#runner.answer(topics, retriever, query, { signal }),
          ),
        );
        await progress?.answered(outcome, calls, performance.now() - started);
        return outcome;
      },
    );
  }
}

// Disposes of the scope of a build that an abort left behind. The run has
// rejected by then, so the build's value or error is dropped, and a failure to
// dispose goes to the process.
async function disposeOnceSettled(
  building: Promise<unknown>,
  scope: AsyncDisposableStack,
): Promise<void> {
  await Promise.allSettled([building]);
  try {
    await scope.disposeAsync();
  } catch (error) {
    process.emitWarning(
      'The scope of a system whose build an abort left behind was not disposed of.',
      {
        type: 'LateDisposeWarning',
        code: 'CAPRICIOUS_RUN_LATE_DISPOSE_FAILED',
        detail: inspect(error),
      },
    );
  }
}
