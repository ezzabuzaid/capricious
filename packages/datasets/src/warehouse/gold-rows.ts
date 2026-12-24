import type { DatabaseSync } from 'node:sqlite';

import type { SQLiteTable, View } from '@eltjs/elt-sqlite';
import z from 'zod';

import {
  type Features,
  storedFeatures,
} from '../declaration/query-features.ts';
import type { Subset } from '../declaration/subset.ts';

const documentRow = z.object({
  _id: z.string(),
  title: z.string().nullable(),
  text: z.string(),
});

const keptRow = z.object({
  kept: z.literal(1),
  _id: z.string(),
  text: z.string(),
  at: z.iso.datetime({ offset: true }),
});

const leftOutRow = z.object({
  kept: z.literal(0),
  _id: z.string(),
  reason: z.string(),
});

function queryRow(features: Features) {
  return z.preprocess(
    (row: object) => ({ ...row, features: row }),
    z.discriminatedUnion('kept', [
      keptRow.extend({ features: storedFeatures(features) }),
      leftOutRow,
    ]),
  );
}

const answerRow = z.object({
  'query-id': z.string(),
  'corpus-id': z.string(),
  score: z.int(),
});

const groupRow = z.object({ query_id: z.string(), group_key: z.string() });

export type DocumentRow = z.infer<typeof documentRow>;
export type LeftOutRow = z.infer<typeof leftOutRow>;
export type AnswerRow = z.infer<typeof answerRow>;
export type GroupRow = z.infer<typeof groupRow>;

function read<Row>(
  sql: DatabaseSync,
  { name }: View | SQLiteTable,
  statement: string,
  schema: z.ZodType<Row>,
): readonly Row[] {
  return sql
    .prepare(statement)
    .all()
    .map((row) => {
      const result = schema.safeParse(row);
      if (!result.success)
        throw new TypeError(
          `${name} gives the row ${JSON.stringify(row)}, which is not what a build reads: ${z.prettifyError(result.error)}`,
          { cause: result.error },
        );
      return result.data;
    });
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
  return read(
    sql,
    queries,
    `SELECT _id, text, at, kept, reason${columns.join('')} FROM "${queries.name}" ORDER BY _id`,
    queryRow(features),
  );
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
