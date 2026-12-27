import { RefusedDataError } from '@zukhruf/evals/ranking';

import type { Document } from './corpus.ts';
import { type SplitData, TopicsWithQrels } from './topics-with-qrels.ts';

/**
 * The corpus, the queries and the qrels of a retrieval eval: topics with
 * qrels that judge each query of the collection.
 */
export class TestCollection<
  Q = string,
  D extends Document = Document,
> extends TopicsWithQrels<Q, D> {
  constructor({
    corpus,
    queries,
    qrels,
    ignoreIdenticalIds,
  }: SplitData<Q, D> & { readonly ignoreIdenticalIds: boolean }) {
    super({ corpus, queries, qrels, ignoreIdenticalIds });
    for (const query of queries.keys())
      if (!qrels.queries.has(query))
        throw new RefusedDataError(
          `the test collection holds the query "${query}", which its qrels do not judge`,
        );
  }
}
