import { type Measure, Run, type RunEvaluation } from '@zukhruf/evals/ranking';

import { RetrievalEvaluator } from './retrieval-evaluator.ts';
import type { TestCollection } from './test-collection.ts';

/** How much of a collection a slice holds, which a score on it is printed with. */
export type SliceCounts = {
  readonly queries: {
    /** The queries that match and keep a relevant pair: each mean is over them. */
    readonly scored: number;
    /** Every query of the collection. */
    readonly of: number;
    /** The queries that match and keep no relevant pair, so no measure has a value for them. */
    readonly withoutRelevant: number;
    /** The queries that do not match because a column that decides it is null. */
    readonly unknown: number;
  };
  readonly pairs: {
    /** The judged pairs of the scored queries whose document matches. */
    readonly judged: number;
    /** Every judged pair of the collection. */
    readonly of: number;
    /** Those of `judged` with a grade of 1 or more, trec_eval's relevance level. */
    readonly relevant: number;
  };
  readonly documents: {
    /** The documents that match. */
    readonly matching: number;
    /** Every document of the corpus. */
    readonly of: number;
    /** The documents that do not match because a column that decides it is null. */
    readonly unknown: number;
  };
};

/**
 * The part of a test collection that a `PairSlice` picks, which `PairSlice.of`
 * makes. It scores runs as if each document outside the slice were not in the
 * collection (ADR 0012), so its values compare systems with each other, and
 * not with the values on the whole collection.
 */
export class SlicedCollection {
  readonly counts: SliceCounts;
  readonly #collection: TestCollection<unknown>;
  readonly #documents: ReadonlySet<string>;

  constructor(
    collection: TestCollection<unknown>,
    documents: ReadonlySet<string>,
    counts: SliceCounts,
  ) {
    this.#collection = collection;
    this.#documents = documents;
    this.counts = counts;
  }

  /**
   * What `RetrievalEvaluator` gives for each run on the slice. A document
   * outside the slice, or one that the corpus lacks, leaves the run before any
   * measure, so the next one moves up a rank. One in the slice with no grade
   * keeps its rank and counts as not relevant: `new Unjudged({ k })` among the
   * measures says how much of a top k such documents are.
   */
  evaluate(
    runs: readonly Run[],
    measures: readonly Measure[],
  ): readonly RunEvaluation[] {
    const evaluator = new RetrievalEvaluator(this.#collection, measures);
    return runs.map((run) => evaluator.evaluate(this.#within(run)));
  }

  #within(run: Run): Run {
    const queries = new Map(
      run.queries
        .values()
        .map(
          (query) =>
            [
              query,
              run.ranked(query).filter(({ id }) => this.#documents.has(id)),
            ] as const,
        )
        .filter(([, documents]) => documents.length > 0),
    );
    return new Run(queries, { name: run.name });
  }
}
