import type { DatabaseSync, StatementSync } from 'node:sqlite';

import type { SQLiteTable, View } from '@eltjs/elt-sqlite';
import z from 'zod';

import { storedFeatures } from '../declaration/query-features.ts';
import type { Subset } from '../declaration/subset.ts';

const documentRow = z.object({
  _id: z.string().min(1),
  title: z.string().nullable(),
  text: z.string(),
});

const keptRow = z.object({
  _id: z.string().min(1),
  text: z.string(),
  at: z.iso.datetime({ offset: true }),
});

const leftOutRow = z.object({
  _id: z.string().min(1),
  reason: z.string().min(1),
});

const answerRow = z.object({
  'query-id': z.string().min(1),
  'corpus-id': z.string().min(1),
  score: z.int(),
});

const groupRow = z.object({
  query_id: z.string().min(1),
  group_key: z.string(),
});

export type DocumentRow = z.infer<typeof documentRow>;
export type LeftOutRow = z.infer<typeof leftOutRow>;
export type AnswerRow = z.infer<typeof answerRow>;
export type GroupRow = z.infer<typeof groupRow>;

function parse<Row>(
  { name }: View | SQLiteTable,
  rows: ReturnType<StatementSync['all']>,
  schema: z.ZodType<Row>,
): readonly Row[] {
  return rows.map((row) => {
    const result = schema.safeParse(row);
    if (!result.success)
      throw new TypeError(
        `${name} gives the row ${JSON.stringify(row)}, which is not what a build reads: ${z.prettifyError(result.error)}`,
        { cause: result.error },
      );
    return result.data;
  });
}

function read<Row>(
  sql: DatabaseSync,
  view: View | SQLiteTable,
  statement: string,
  schema: z.ZodType<Row>,
): readonly Row[] {
  return parse(view, sql.prepare(statement).all(), schema);
}

export function readDocuments(sql: DatabaseSync, view: View) {
  return read(
    sql,
    view,
    `SELECT _id, title, text FROM "${view.name}" ORDER BY _id`,
    documentRow,
  );
}

export function readQueries(sql: DatabaseSync, { queries, features }: Subset) {
  // Without AS, SQLite names a column as the View spells it.
  const columns = Object.keys(features).map(
    (name) => `, "${name}" AS "${name}"`,
  );
  const rows = sql
    .prepare(
      `SELECT _id, text, at, reason${columns.join('')} FROM "${queries.name}" ORDER BY _id`,
    )
    .all();
  return {
    kept: parse(
      queries,
      rows.filter(({ reason }) => reason === null),
      z.preprocess(
        (row: object) => ({ ...row, features: row }),
        keptRow.extend({ features: storedFeatures(features) }),
      ),
    ),
    leftOut: parse(
      queries,
      rows.filter(({ reason }) => reason !== null),
      leftOutRow,
    ),
  };
}

export function readAnswers(sql: DatabaseSync, view: View) {
  return read(
    sql,
    view,
    `SELECT "query-id", "corpus-id", score FROM "${view.name}" ORDER BY "query-id", "corpus-id"`,
    answerRow,
  );
}

export function readGroups(sql: DatabaseSync, table: View | SQLiteTable) {
  return read(
    sql,
    table,
    `SELECT query_id, group_key FROM "${table.name}" ORDER BY query_id, group_key`,
    groupRow,
  );
}
