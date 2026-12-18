import { ErrGroup } from '@zukhruf/async';
import type { Topics } from '@zukhruf/evals/ranking';
import type { QueryType } from '@zukhruf/retrieval';

import type { Answering, BuildSystem, Progress } from './answering.ts';
import { collectCalls } from './call-scope.ts';
import { recordModelCalls } from './model-calls.ts';
import type { Outcome, Runner } from './runner.ts';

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
      readonly signal?: AbortSignal;
      readonly progress?: Progress;
    } = {},
  ): Promise<readonly Outcome[]> {
    recordModelCalls();
    await using scope = new AsyncDisposableStack();
    const building = performance.now();
    const { value: retriever, calls } = await collectCalls(() =>
      this.#build(scope),
    );
    await progress?.began({
      build: {
        replayed: false,
        latencyMs: performance.now() - building,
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
          this.#runner.answer(topics, retriever, query, { signal }),
        );
        await progress?.answered(outcome, calls, performance.now() - started);
        return outcome;
      },
    );
  }
}
