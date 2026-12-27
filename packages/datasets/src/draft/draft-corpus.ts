import type { DatabaseSync } from 'node:sqlite';

import type { View } from '@eltjs/elt-sqlite';

import { MemoryCorpus } from '@capricious/collections';

import type { Subset } from '../declaration/subset.ts';
import type { FrozenSubset } from '../release/frozen-subset.ts';
import { type DocumentRow, readDocuments } from '../warehouse/gold-rows.ts';

export type DraftCorpus = {
  readonly table: string;
  readonly path: string;
  readonly documents: readonly DocumentRow[];
};

/** One corpus for each corpus View, with the documents that only a frozen answer still has. */
export function readCorpora(
  sql: DatabaseSync,
  subsets: ReadonlyMap<Subset, FrozenSubset>,
): Map<View, DraftCorpus> {
  const corpora = new Map<View, DraftCorpus>();
  for (const { name, corpus: view } of subsets.keys())
    corpora.getOrInsertComputed(view, () => {
      const documents = readDocuments(sql, view);
      const present = new Set(documents.map(({ _id }) => _id));
      const removed = new Map(
        [...subsets]
          .filter(
            ([{ corpus, qrels }]) => corpus === view && qrels !== undefined,
          )
          .flatMap(([, frozen]) => [...frozen.documents])
          .filter(([id]) => !present.has(id)),
      );
      return {
        table: view.name,
        path: corpora.size === 0 ? 'corpus.parquet' : `corpus/${name}.parquet`,
        documents: [...documents, ...removed.values()],
      };
    });
  return corpora;
}

export function loadCorpus({ documents }: DraftCorpus): MemoryCorpus {
  return new MemoryCorpus(
    new Map(
      documents.map(({ _id, title, text }) => [
        _id,
        { title: title ?? undefined, text },
      ]),
    ),
  );
}
