import type { DatabaseSync, StatementSync } from 'node:sqlite';

import { type SQLiteTable, View } from '@eltjs/elt-sqlite';
import z from 'zod';

import type { DeclaredCorpus } from '../declaration/corpus.ts';
import {
  DeclaredFeatures,
  type FeatureValues,
} from '../declaration/features.ts';
import { InvalidDeclaration } from '../declaration/invalid-declaration.ts';
import type { DeclaredSubset } from '../declaration/subset.ts';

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

export type DocumentRow = z.infer<typeof documentRow> & {
  readonly features: FeatureValues;
};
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

/** The rows of the Views of a dataset, and of its table of groups. */
export class GoldRows {
  readonly #dataset: string;
  readonly #sql: DatabaseSync;

  constructor(dataset: string, sql: DatabaseSync) {
    this.#dataset = dataset;
    this.#sql = sql;
  }

  documents({ view, features }: DeclaredCorpus): readonly DocumentRow[] {
    return parse(
      view,
      this.#select(view, documentRow.shape, { features, order: ['_id'] }),
      features.extend(documentRow),
    );
  }

  queries({ queries, features }: DeclaredSubset) {
    const rows = this.#select(
      queries,
      { ...keptRow.shape, ...leftOutRow.shape },
      { features, order: ['_id'] },
    );
    return {
      kept: parse(
        queries,
        rows.filter(({ reason }) => reason === null),
        features.extend(keptRow),
      ),
      leftOut: parse(
        queries,
        rows.filter(({ reason }) => reason !== null),
        leftOutRow,
      ),
    };
  }

  answers(view: View): readonly AnswerRow[] {
    return parse(
      view,
      this.#select(view, answerRow.shape, { order: ['query-id', 'corpus-id'] }),
      answerRow,
    );
  }

  groups(table: View | SQLiteTable): readonly GroupRow[] {
    return parse(
      table,
      this.#select(table, groupRow.shape, { order: ['query_id', 'group_key'] }),
      groupRow,
    );
  }

  #select(
    from: View | SQLiteTable,
    shape: z.ZodRawShape,
    {
      features = new DeclaredFeatures(),
      order,
    }: { features?: DeclaredFeatures; order: readonly string[] },
  ) {
    const own = Object.keys(shape);
    const present = this.#listColumns(from);
    const missing = own.filter((name) => !present.has(name));
    if (missing.length > 0)
      throw new InvalidDeclaration(
        `Dataset ${this.#dataset} reads columns that the ${from instanceof View ? 'view' : 'table'} ${from.name} does not have: ${missing.join(', ')}.`,
      );
    features.checkColumns(this.#dataset, from.name, present);
    // Without AS, SQLite names a column as the View spells it.
    const columns = [...own, ...features.names].map(
      (name) => `"${name}" AS "${name}"`,
    );
    const keys = order.map((name) => `"${name}"`);
    return this.#sql
      .prepare(
        `SELECT ${columns.join(', ')} FROM "${from.name}" ORDER BY ${keys.join(', ')}`,
      )
      .all();
  }

  // SQLite would refuse a missing column with a code that many faults share,
  // and without the name of the View. It ignores the case of a column name.
  #listColumns({ name: from }: View | SQLiteTable): ReadonlySet<string> {
    return new Set(
      this.#sql
        .prepare(`SELECT * FROM "${from}"`)
        .columns()
        .map(({ name }) => name.toLowerCase()),
    );
  }
}
