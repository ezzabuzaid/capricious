import type { Qrels } from '@zukhruf/evals/ranking';

import { MtebLayout } from '@capricious/collections';

import type { DeclaredSubset } from '../declaration/subset.ts';
import type { AnswerRow } from '../warehouse/gold-rows.ts';
import { type PublishedCopy, readCard } from './published-copy.ts';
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
};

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
  { name, features, qrels: view }: DeclaredSubset,
  copy: PublishedCopy,
) {
  const { files } = copy;
  const published = await readCard(copy);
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
        return { queries, answers: [] };
      }
      const { queries, qrels } = await layout.read(files);
      return { queries, answers: listAnswers(qrels) };
    }),
  );
}

export async function readFrozenSubset(
  subset: DeclaredSubset,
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
  };
}
