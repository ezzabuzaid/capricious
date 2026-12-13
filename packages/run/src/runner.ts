import { ErrGroup } from '@zukhruf/async';
import {
  Run,
  type ScoredDocument,
  type TestCollection,
} from '@zukhruf/evals/ranking';
import type { Passage, Retriever, ScoredPassage } from '@zukhruf/retrieval';

import { RunError } from './run-error.ts';

type Outcome = { readonly query: string; readonly latencyMs: number } & (
  | { readonly failure: string }
  | { readonly documents: readonly ScoredDocument[] }
);

// A system's run and how long it took: the ms of each query's retrieve, by
// query id, a query with no document included, and the wall ms of all of them
// at the runner's concurrency, as ann-benchmarks keeps the time of each query
// beside its results and VectorDBBench the wall time of the search. The times
// stay out of the Run: a TREC run file has no column for them.
export type TimedRun = {
  readonly run: Run;
  readonly wallMs: number;
  readonly latencyMs: ReadonlyMap<string, number>;
};

// The retrievers must already hold the indexed corpus. Systems run one after
// another; concurrency bounds the retrievals of one system. Failed queries,
// and queries answered with a source the corpus does not hold, end up in one
// RunError; a thrown error aborts the run. An abort of the signal starts no
// further query, gives each retrieval in flight the abort, and rejects with
// the signal's reason once they have settled, as Node's functions that take a
// signal do.
export class Runner {
  readonly #depth: number;
  readonly #concurrency: number;

  constructor({
    depth,
    concurrency,
  }: {
    readonly depth: number;
    readonly concurrency: number;
  }) {
    this.#depth = depth;
    this.#concurrency = concurrency;
  }

  async run(
    collection: TestCollection,
    systems: ReadonlyMap<
      string,
      Retriever<string, Passage, ScoredPassage<Passage>>
    >,
    { signal }: { readonly signal?: AbortSignal } = {},
  ): Promise<TimedRun[]> {
    const queries = [...collection.queries];
    const runs: TimedRun[] = [];
    const failures = new Map<string, ReadonlyMap<string, string>>();
    for (const [name, retriever] of systems) {
      // Each query keeps only its outcome, so its passages are released as it
      // ends instead of once the whole system has answered.
      const started = performance.now();
      const outcomes = await ErrGroup.map(
        queries,
        { limit: this.#concurrency, signal },
        async ([query, text], signal): Promise<Outcome> => {
          // Only the retrieve is the system's query time; what follows is the
          // runner's.
          const asked = performance.now();
          const answer = await retriever.retrieve(text, {
            topK: this.#depth,
            signal,
          });
          const latencyMs = performance.now() - asked;
          if (answer.failures.size > 0) {
            return {
              query,
              latencyMs,
              failure: [...answer.failures]
                .map(([failure, { message }]) => `${failure}: ${message}`)
                .join('\n'),
            };
          }
          // A run line names a document: a passage's source. A source the
          // corpus does not hold matches no judgment and would score 0 with no
          // error.
          const foreign = answer.passages
            .map(({ passage }) => passage.source)
            .filter((source) => !collection.corpus.has(source));
          const [firstForeign] = foreign;
          if (firstForeign !== undefined) {
            return {
              query,
              latencyMs,
              failure: `${foreign.length} of ${answer.passages.length} passages come from documents the corpus does not hold, the first "${firstForeign}": a run ranks documents of the corpus, so give each passage the id of its document as its source`,
            };
          }
          // Each document takes the rank and score of its best passage, the
          // first of its source in the ranking (MaxP), the standard way to
          // score passages against document qrels.
          const documents = new Map<string, number>();
          for (const { passage, score } of answer.passages) {
            if (!documents.has(passage.source)) {
              documents.set(passage.source, score);
            }
          }
          return {
            query,
            latencyMs,
            documents: [...documents].map(([id, score]) => ({ id, score })),
          };
        },
      );
      const wallMs = performance.now() - started;
      const results = new Map<string, readonly ScoredDocument[]>();
      const failed = new Map<string, string>();
      for (const outcome of outcomes) {
        if ('failure' in outcome) {
          failed.set(outcome.query, outcome.failure);
        } else if (outcome.documents.length > 0) {
          // A run holds no query without a document, as a TREC run file
          // cannot.
          results.set(outcome.query, outcome.documents);
        }
      }
      if (failed.size > 0) failures.set(name, failed);
      else
        runs.push({
          run: new Run(results, { name }),
          wallMs,
          latencyMs: new Map(
            outcomes.map(({ query, latencyMs }) => [query, latencyMs]),
          ),
        });
    }
    if (failures.size > 0) throw new RunError(failures);
    return runs;
  }
}
