import type { Qrels } from '@zukhruf/evals/ranking';

import type { Document } from './corpus.ts';
import { UnmatchedQrelsError } from './errors.ts';
import { Topics, type TopicsData } from './topics.ts';

/**
 * The corpus, the queries and the qrels of one split, as a `Layout` reads
 * them from its files (MTEB's `RetrievalSplitData`).
 */
export type SplitData<Q = string, D extends Document = Document> = TopicsData<
  Q,
  D
> & { readonly qrels: Qrels };

/**
 * Topics and the qrels made so far, which judge one query of the topics or
 * more and may leave others unjudged, as ir_datasets' `msmarco-passage/dev`
 * holds qrels for a subset of its queries. A depth pool keeps these grades,
 * as TREC keeps the judgments of earlier rounds when it pools again. Each
 * judged query is a query of the topics, and each judged document is a
 * document of the corpus.
 */
export class TopicsWithQrels<
  Q = string,
  D extends Document = Document,
> extends Topics<Q, D> {
  readonly qrels: Qrels;

  constructor({
    corpus,
    queries,
    qrels,
    ignoreIdenticalIds,
  }: SplitData<Q, D> & { readonly ignoreIdenticalIds: boolean }) {
    super({ corpus, queries, ignoreIdenticalIds });
    // A grade of such a pair would be read by no scorer and no pool.
    for (const query of qrels.queries)
      if (!this.queries.has(query))
        throw new UnmatchedQrelsError({ kind: 'query', query });
    for (const query of qrels.queries)
      for (const document of qrels.case(query).expected.keys())
        if (!this.corpus.has(document))
          throw new UnmatchedQrelsError({ kind: 'document', document, query });
    this.qrels = qrels;
  }
}
