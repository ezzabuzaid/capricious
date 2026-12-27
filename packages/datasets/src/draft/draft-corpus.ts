import type { View } from '@eltjs/elt-sqlite';

import { MemoryCorpus } from '@capricious/collections';

import type { DeclaredFeatures } from '../declaration/features.ts';
import type { DeclaredSubset } from '../declaration/subset.ts';
import type { PublishedDocument } from '../release/published-document.ts';
import type { DocumentRow, GoldRows } from '../warehouse/gold-rows.ts';

export type DraftCorpus = {
  readonly table: string;
  readonly path: string;
  readonly features: DeclaredFeatures;
  readonly documents: readonly DocumentRow[];
};

/** One corpus for each corpus View, with the documents that only a frozen answer still has. */
export function readCorpora(
  gold: GoldRows,
  subsets: Iterable<DeclaredSubset>,
  frozenDocuments: ReadonlyMap<View, readonly DocumentRow[]>,
): Map<View, DraftCorpus> {
  const corpora = new Map<View, DraftCorpus>();
  for (const { name, corpus } of subsets) {
    const { view, features } = corpus;
    corpora.getOrInsertComputed(view, () => {
      const documents = gold.documents(corpus);
      const present = new Set(documents.map(({ _id }) => _id));
      const removed = (frozenDocuments.get(view) ?? []).filter(
        ({ _id }) => !present.has(_id),
      );
      return {
        table: view.name,
        path: corpora.size === 0 ? 'corpus.parquet' : `corpus/${name}.parquet`,
        features,
        documents: [...documents, ...removed],
      };
    });
  }
  return corpora;
}

export function loadCorpus({
  documents,
}: DraftCorpus): MemoryCorpus<PublishedDocument> {
  return new MemoryCorpus(
    new Map(
      documents.map(({ _id, title, text, features }) => [
        _id,
        { title: title ?? undefined, text, features },
      ]),
    ),
  );
}
