import type { TestCollection } from '@zukhruf/evals/ranking';
import { OrMatch, SqliteBM25Retriever } from '@zukhruf/retrieval/sqlite';

import { Fts5Indexer } from '../indexing/fts5-indexer.ts';

export default async function sqliteBm25Unicode61(
  collection: TestCollection,
  scope: AsyncDisposableStack,
) {
  const index = scope.use(
    await new Fts5Indexer({ tokenize: 'unicode61' }).index(collection),
  );
  return new SqliteBM25Retriever({ matching: new OrMatch(index.keywordIndex) });
}
