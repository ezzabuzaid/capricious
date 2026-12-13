import { ErrGroup } from '@zukhruf/async';
import {
  Run,
  type ScoredDocument,
  type TestCollection,
} from '@zukhruf/evals/ranking';
import type { Passage, Retriever, ScoredPassage } from '@zukhruf/retrieval';

import { RunError } from './run-error.ts';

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
  ): Promise<Run[]> {
    const queries = [...collection.queries];
    const runs: Run[] = [];
    const failures = new Map<string, ReadonlyMap<string, string>>();
    for (const [name, retriever] of systems) {
      const answers = await ErrGroup.map(
        queries,
        { limit: this.#concurrency, signal },
        async ([query, text], signal) => ({
          query,
          answer: await retriever.retrieve(text, { topK: this.#depth, signal }),
        }),
      );
      const results = new Map<string, readonly ScoredDocument[]>();
      const failed = new Map<string, string>();
      for (const { query, answer } of answers) {
        // A run line names a document: a passage's source. A source the
        // corpus does not hold matches no judgment and would score 0 with no
        // error.
        const foreign = answer.passages
          .map(({ passage }) => passage.source)
          .filter((source) => !collection.corpus.has(source));
        const [firstForeign] = foreign;
        if (answer.failures.size > 0) {
          failed.set(
            query,
            [...answer.failures]
              .map(([failure, { message }]) => `${failure}: ${message}`)
              .join('\n'),
          );
        } else if (firstForeign !== undefined) {
          failed.set(
            query,
            `${foreign.length} of ${answer.passages.length} passages come from documents the corpus does not hold, the first "${firstForeign}": a run ranks documents of the corpus, so give each passage the id of its document as its source`,
          );
        } else if (answer.passages.length > 0) {
          // A run holds no query without a document, as a TREC run file
          // cannot. Each document takes the rank and score of its best
          // passage, the first of its source in the ranking (MaxP), the
          // standard way to score passages against document qrels.
          const documents = new Map<string, number>();
          for (const { passage, score } of answer.passages) {
            if (!documents.has(passage.source)) {
              documents.set(passage.source, score);
            }
          }
          results.set(
            query,
            [...documents].map(([id, score]) => ({ id, score })),
          );
        }
      }
      if (failed.size > 0) failures.set(name, failed);
      else runs.push(new Run(results, { name }));
    }
    if (failures.size > 0) throw new RunError(failures);
    return runs;
  }
}
