import type { DraftRelease, DraftSubset } from '../draft/draft-release.ts';

function findRepeats(
  table: string,
  row: string,
  ids: readonly string[],
): string[] {
  return [...Map.groupBy(ids, (id) => id)].flatMap(([id, { length }]) =>
    length > 1 ? [`${table} has ${length} rows for the ${row} ${id}.`] : [],
  );
}

function findAnswerFaults({ corpus, queries, answers }: DraftSubset): string[] {
  if (answers === undefined) return [];
  const { table } = answers;
  const kept = new Set(queries.kept.map(({ id }) => id));
  const leftOut = new Set(queries.leftOut.map(({ _id }) => _id));
  const documents = new Set(corpus.documents.map(({ _id }) => _id));
  // A left-out query takes its answers with it.
  const rows = answers.rows.filter(
    (row) => kept.has(row['query-id']) || !leftOut.has(row['query-id']),
  );
  const answered = new Set(rows.map((row) => row['query-id']));
  return [
    ...findRepeats(
      table,
      'pair',
      rows.map((row) => `${row['query-id']} → ${row['corpus-id']}`),
    ),
    ...[...answered.difference(kept)].map(
      (query) =>
        `${table} answers the query ${query}, which ${queries.table} does not have.`,
    ),
    ...rows
      .filter((row) => !documents.has(row['corpus-id']))
      .map(
        (row) =>
          `${table} answers the query ${row['query-id']} with ${row['corpus-id']}, which ${corpus.table} does not have.`,
      ),
    ...[...kept.difference(answered)].map(
      (query) =>
        `${table} has no answer for the query ${query} of ${queries.table}.`,
    ),
  ];
}

function findSubsetFaults(groupsTable: string, subset: DraftSubset): string[] {
  const { corpus, queries } = subset;
  return [
    ...findRepeats(
      corpus.table,
      'document',
      corpus.documents.map(({ _id }) => _id),
    ),
    ...findRepeats(queries.table, 'query', [
      ...queries.kept.map(({ id }) => id),
      ...queries.leftOut.map(({ _id }) => _id),
    ]),
    ...queries.kept
      .filter((query) => query.groups.length === 0)
      .map(
        ({ id }) =>
          `${groupsTable} has no group for the query ${id} of ${queries.table}.`,
      ),
    ...findAnswerFaults(subset),
  ];
}

export function findMissingOrDoubledRows({
  groups,
  subsets,
}: DraftRelease): string[] {
  const repeatedGroups = findRepeats(
    groups.table,
    'query',
    groups.rows.map(({ query_id }) => query_id),
  );
  const subsetFaults = subsets.flatMap((subset) =>
    findSubsetFaults(groups.table, subset),
  );
  // Subsets can share a View, and its fault is one row.
  return [...new Set([...repeatedGroups, ...subsetFaults])];
}
