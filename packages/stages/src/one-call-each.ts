import type {
  BatchEstimate,
  BatchOptions,
  LocalBatch,
  RequestCounts,
} from '@zukhruf/batch';

import type { JudgedResult } from '@capricious/assessor';

import type { CallsProgress } from './events.ts';

// How a judge stage sends its requests (Strategy): a ProviderBatch, or
// OneCallEach.
export interface JudgeBatch {
  estimate(options: BatchOptions): Promise<BatchEstimate>;
  send(options: BatchOptions): AsyncIterable<JudgedResult>;
}

// The LocalBatch of a judge, which is the route of each result. It reports no
// progress of its own, as each result comes when its call ends, so the results
// are counted here, and a timer tells the counts while no answer comes.
export class OneCallEach implements JudgeBatch {
  readonly #batch: LocalBatch;
  readonly #progress: (progress: CallsProgress) => void;
  readonly #interval: number;

  constructor({
    batch,
    progress,
    interval,
  }: {
    readonly batch: LocalBatch;
    readonly progress: (progress: CallsProgress) => void;
    // Milliseconds between two statuses.
    readonly interval: number;
  }) {
    this.#batch = batch;
    this.#progress = progress;
    this.#interval = interval;
  }

  estimate(options: BatchOptions): Promise<BatchEstimate> {
    return this.#batch.estimate(options);
  }

  // The batch holds a call's place until the next result is asked for, so a
  // reader that stores each reply first loses none that it was given.
  async *send(
    options: BatchOptions,
  ): AsyncGenerator<JudgedResult, void, undefined> {
    const total = options.requests.length;
    let completed = 0;
    let failed = 0;
    const counts = (): RequestCounts => ({
      total,
      pending: total - completed - failed,
      completed,
      failed,
    });
    let answeredAt = performance.now();
    this.#progress({
      kind: 'started',
      requests: total,
      concurrency: this.#batch.concurrency,
    });
    using _status = setInterval(
      () =>
        this.#progress({
          kind: 'status',
          counts: counts(),
          sinceProgress: performance.now() - answeredAt,
        }),
      this.#interval,
    );
    for await (const result of this.#batch.send(options)) {
      if (result.status === 'succeeded') completed += 1;
      else failed += 1;
      answeredAt = performance.now();
      yield { ...result, route: this.#batch };
    }
    this.#progress({ kind: 'ended', counts: counts() });
  }
}
