import type { AnswerRow } from '../warehouse/gold-rows.ts';

/** The grade of each document that answers a query of the split, by query. */
export function gradeAnswers(
  answers: readonly AnswerRow[],
  queries: ReadonlyMap<string, unknown>,
) {
  const answersOf = Map.groupBy(
    answers.filter((row) => queries.has(row['query-id'])),
    (row) => row['query-id'],
  );
  return new Map(
    [...answersOf].map(([query, rows]) => [
      query,
      new Map(rows.map((row) => [row['corpus-id'], row.score])),
    ]),
  );
}
