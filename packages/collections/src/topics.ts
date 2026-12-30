import type { Corpus, Document } from './corpus.ts';
import { EmptyCollectionError, EmptyIdError } from './errors.ts';

/**
 * The corpus and the queries of a collection, as a `Layout` reads them from a
 * folder that has no qrels yet (ir_datasets' `msmarco-passage/eval`).
 */
export type TopicsData<Q = string, D extends Document = Document> = {
  readonly corpus: Corpus<D>;
  readonly queries: ReadonlyMap<string, Q>;
};

/**
 * The corpus and the queries of a collection, with no grades yet: "topics", as
 * trectools and PyTerrier's `get_topics()` name them. A depth pool pools runs
 * from them before any judgment, as trectools' `make_pool(runs)` does. An
 * empty id of a query, or of a document of a host's own `Corpus`, is an
 * `EmptyIdError` (ranking ADR 0029 of @zukhruf/evals).
 */
export class Topics<Q = string, D extends Document = Document> {
  readonly corpus: Corpus<D>;
  /**
   * Each query by its id: a string, or a record of the host's that the
   * query format of its layout reads (ADR 0005).
   */
  readonly queries: ReadonlyMap<string, Q>;
  /**
   * The queries are documents of the corpus under the same ids, so a scorer
   * of this collection leaves out a ranked document whose id is its query's
   * id (BEIR's and MTEB's `ignore_identical_ids`).
   */
  readonly ignoreIdenticalIds: boolean;

  constructor({
    corpus,
    queries,
    ignoreIdenticalIds,
  }: TopicsData<Q, D> & { readonly ignoreIdenticalIds: boolean }) {
    // BEIR's load() reads the first document of the corpus and the first query
    // (beir/datasets/data_loader.py:79, :89), so it fails on a folder with none
    // of the one or the other.
    if (corpus.size === 0) throw new EmptyCollectionError('corpus');
    if (queries.size === 0) throw new EmptyCollectionError('queries');
    // MemoryCorpus and the corpus of a layout hold no empty id, but a host may
    // give a Corpus of its own.
    if (corpus.has('')) throw new EmptyIdError({ kind: 'document-of-topics' });
    if (queries.has('')) throw new EmptyIdError({ kind: 'query-of-topics' });
    this.corpus = corpus;
    this.queries = new Map(queries);
    this.ignoreIdenticalIds = ignoreIdenticalIds;
  }
}
