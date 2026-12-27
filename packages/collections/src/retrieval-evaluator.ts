import {
  type Measure,
  RelevanceEvaluator,
  Run,
  type RunEvaluation,
} from '@zukhruf/evals/ranking';

import type { TestCollection } from './test-collection.ts';

/**
 * Scores runs on one test collection with a list of measures, as BEIR and MTEB
 * do above pytrec_eval: it applies the collection's `ignoreIdenticalIds`, and
 * `RelevanceEvaluator` of `@zukhruf/evals/ranking` scores the run on the qrels.
 * A list that names one measure twice is a RangeError.
 */
export class RetrievalEvaluator {
  readonly #evaluator: RelevanceEvaluator;
  readonly #ignoreIdenticalIds: boolean;

  constructor(
    collection: TestCollection<unknown>,
    measures: readonly Measure[],
  ) {
    this.#evaluator = new RelevanceEvaluator(collection.qrels, measures);
    this.#ignoreIdenticalIds = collection.ignoreIdenticalIds;
  }

  /**
   * The value of each measure for each judged query, in the order of the
   * qrels, and its mean over them. When the collection sets
   * `ignoreIdenticalIds`, the query's own document leaves the run before any
   * measure, so the next one moves up a rank.
   */
  evaluate(run: Run): RunEvaluation {
    return this.#evaluator.evaluate(
      this.#ignoreIdenticalIds ? withoutQueryIds(run) : run,
    );
  }
}

// BEIR's EvaluateRetrieval.evaluate(ignore_identical_ids=True): the query's
// own document leaves the run before any measure, so the next one moves up a
// rank. A query left with no document leaves the run, and RelevanceEvaluator
// scores it as one with no result.
function withoutQueryIds(run: Run): Run {
  const queries = new Map(
    run.queries
      .values()
      .map(
        (query) =>
          [query, run.ranked(query).filter(({ id }) => id !== query)] as const,
      )
      .filter(([, documents]) => documents.length > 0),
  );
  return new Run(queries, { name: run.name });
}
