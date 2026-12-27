import type { View } from '@eltjs/elt-sqlite';

import { type Corpus, MtebLayout } from '@capricious/collections';

import type { DeclaredCorpus } from '../declaration/corpus.ts';
import type { DeclaredSubset } from '../declaration/subset.ts';
import type { DocumentRow } from '../warehouse/gold-rows.ts';
import type { FrozenSubset } from './frozen-subset.ts';
import { type PublishedCopy, readCard } from './published-copy.ts';
import {
  type PublishedDocument,
  PublishedDocumentFormat,
} from './published-document.ts';

/** One corpus, with the subsets that share it, as the frozen releases hold it. */
class FrozenCorpus {
  readonly #corpus: DeclaredCorpus;
  readonly #subsets: readonly (readonly [DeclaredSubset, FrozenSubset])[];

  constructor(
    corpus: DeclaredCorpus,
    subsets: readonly (readonly [DeclaredSubset, FrozenSubset])[],
  ) {
    this.#corpus = corpus;
    this.#subsets = subsets;
  }

  /** The documents that a frozen answer names, each as the newest release that holds it has it. */
  async readNewestRows(
    copies: readonly PublishedCopy[],
  ): Promise<readonly DocumentRow[]> {
    const sought = new Set(
      this.#subsets.flatMap(([, { answers }]) =>
        answers.map((row) => row['corpus-id']),
      ),
    );
    const rows: DocumentRow[] = [];
    for (const copy of copies.toReversed()) {
      if (sought.size === 0) break;
      for (const documents of await this.#readFiles(copy))
        for await (const [_id, document] of documents)
          if (sought.delete(_id))
            rows.push({ _id, ...document, title: document.title ?? null });
    }
    if (sought.size > 0)
      throw new Error(
        `The frozen answers of ${this.#listNames().join(', ')} name ${[...sought].join(', ')}, which no frozen corpus has.`,
      );
    return rows;
  }

  /**
   * The corpora that a release has of the subsets, one for each file. They are in
   * the order of the paths, which the order of the declaration does not change.
   */
  async #readFiles(copy: PublishedCopy): Promise<Corpus<PublishedDocument>[]> {
    const published = await readCard(copy);
    const readers = new Map<string, { subset: string; split: string }>();
    for (const subset of this.#listNames()) {
      const [path] =
        published.config(`${subset}-corpus`)?.patterns?.values() ?? [];
      const [split] =
        published.config(`${subset}-queries`)?.patterns?.keys() ?? [];
      // A subset that had no query in the release is not in its card.
      if (path === undefined || split === undefined) continue;
      readers.getOrInsert(path.join(' '), { subset, split });
    }
    return await Promise.all(
      [...readers]
        .sort(([one], [other]) => (one < other ? -1 : 1))
        .map(async ([, reader]) => {
          const layout = new MtebLayout({
            ...reader,
            documents: new PublishedDocumentFormat(this.#corpus.features),
          });
          return (await layout.readTopics(copy.files)).corpus;
        }),
    );
  }

  #listNames(): string[] {
    return this.#subsets.map(([{ name }]) => name);
  }
}

/**
 * The documents that a frozen answer names, by corpus View, each as the newest
 * release that holds it has it.
 */
export async function readFrozenDocuments(
  subsets: ReadonlyMap<DeclaredSubset, FrozenSubset>,
  copies: readonly PublishedCopy[],
): Promise<ReadonlyMap<View, readonly DocumentRow[]>> {
  const sharing = Map.groupBy(subsets, ([{ corpus }]) => corpus);
  return new Map(
    await Promise.all(
      [...sharing].map(async ([corpus, ofCorpus]) => {
        const frozen = new FrozenCorpus(corpus, ofCorpus);
        return [corpus.view, await frozen.readNewestRows(copies)] as const;
      }),
    ),
  );
}
