import type { Qrels } from '@zukhruf/evals/ranking';
import type { DirFileSystem } from '@zukhruf/fs';
import { DatasetCard } from '@zukhruf/hugging-face';

import { MtebLayout } from '@capricious/collections';

import type { Subset } from '../declaration/subset.ts';
import type { AnswerRow, DocumentRow } from '../warehouse/gold-rows.ts';
import { type PublishedCopy, card } from './published-copy.ts';
import {
  type PublishedQuery,
  PublishedQueryFormat,
} from './published-query.ts';

/** What the frozen releases hold of one subset. */
export type FrozenSubset = {
  // Each query as the first release that holds it has it.
  readonly queries: ReadonlyMap<string, PublishedQuery>;
  // Every reading of a query, since two releases can disagree on its role.
  readonly readings: readonly (readonly [id: string, query: PublishedQuery])[];
  readonly answers: readonly AnswerRow[];
  // The documents that an answer names, as the last release has them.
  readonly documents: ReadonlyMap<string, DocumentRow>;
};

async function readCard(files: DirFileSystem): Promise<DatasetCard> {
  await using handle = await files.open(card);
  return DatasetCard.parse(card, await handle.readFile('utf8'));
}

function listAnswers(qrels: Qrels): AnswerRow[] {
  return [...qrels.queries].flatMap((query) =>
    [...qrels.case(query).expected].map(([document, score]) => ({
      'query-id': query,
      'corpus-id': document,
      score,
    })),
  );
}

async function readSplits(
  { name, features, qrels: view }: Subset,
  { files }: PublishedCopy,
) {
  const published = await readCard(files);
  const splits = published.config(`${name}-queries`)?.patterns?.keys() ?? [];
  return await Promise.all(
    [...splits].map(async (split) => {
      const layout = new MtebLayout({
        subset: name,
        split,
        queries: new PublishedQueryFormat(features),
      });
      if (view === undefined) {
        const { queries } = await layout.readTopics(files);
        return { queries, answers: [], documents: [] };
      }
      const { queries, corpus, qrels } = await layout.read(files);
      const answers = listAnswers(qrels);
      const named = new Set(answers.map((row) => row['corpus-id']));
      const documents = await Promise.all(
        [...named].map(async (id) => {
          const document = await corpus.get(id);
          if (document === undefined)
            throw new Error(
              `The split ${split} of ${name} in ${files.root} has an answer ${id}, which its corpus does not have.`,
            );
          const { title, text } = document;
          return { _id: id, title: title ?? null, text };
        }),
      );
      return { queries, answers, documents };
    }),
  );
}

export async function readFrozenSubset(
  subset: Subset,
  copies: readonly PublishedCopy[],
): Promise<FrozenSubset> {
  const splits = (
    await Promise.all(copies.map((copy) => readSplits(subset, copy)))
  ).flat();
  const queries = new Map<string, PublishedQuery>();
  const answers = new Map<string, readonly AnswerRow[]>();
  for (const split of splits) {
    for (const [id, query] of split.queries) queries.getOrInsert(id, query);
    for (const [id, rows] of Map.groupBy(
      split.answers,
      (row) => row['query-id'],
    ))
      answers.getOrInsert(id, rows);
  }
  return {
    queries,
    readings: splits.flatMap((split) => [...split.queries]),
    answers: [...answers.values()].flat(),
    documents: new Map(
      splits.flatMap(({ documents }) =>
        documents.map((document) => [document._id, document] as const),
      ),
    ),
  };
}
