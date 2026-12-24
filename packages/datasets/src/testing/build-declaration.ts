// Builds the dataset of a declaration, given as JSON in the first argument, and
// prints the locks or the error. It is a program of its own because `hf` takes
// its cache and its offline mode from the environment.
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { Connection, Copy, IterableSource, Pipeline } from '@eltjs/elt';
import {
  SQLiteDestination,
  SQLiteSyncHistory,
  View,
  warehouse,
} from '@eltjs/elt-sqlite';
import { SemaphoreSlim } from '@zukhruf/async';
import { open } from '@zukhruf/sqlite-open';
import z from 'zod';

import { featureType } from '../declaration/query-features.ts';
import {
  DatasetBuilder,
  GroupRoles,
  type ReleaseLock,
  ReleaseRefused,
  Split,
  Subset,
} from '../index.ts';

const queryRow = z.strictObject({
  id: z.string(),
  group: z.string(),
  text: z.string(),
  at: z.string(),
  reason: z.string().nullable(),
  features: z
    .record(z.string(), z.union([z.string(), z.number(), z.null()]))
    .optional(),
});
const subsetRows = z.strictObject({
  queries: z.array(queryRow).readonly(),
  features: z.record(z.string(), featureType).optional(),
  answers: z
    .array(z.tuple([z.string(), z.string()]).readonly())
    .readonly()
    .optional(),
  splits: z
    .array(
      z.strictObject({
        name: z.string(),
        role: z.enum(['dev', 'test']),
        releases: z.union([
          z.literal(['all', 'closed', 'newest']),
          z.array(z.string()).readonly(),
        ]),
      }),
    )
    .readonly(),
});
const declarationFile = z.strictObject({
  salt: z.string(),
  documents: z.record(z.string(), z.string()),
  subsets: z.record(z.string(), subsetRows),
});
const request = z.strictObject({
  path: z.string(),
  outputs: z.array(z.string()),
  declaration: declarationFile,
});

export type QueryRow = z.infer<typeof queryRow>;
export type SubsetRows = z.infer<typeof subsetRows>;
export type Declaration = z.infer<typeof declarationFile>;
export type LockFile = ReturnType<ReleaseLock['toJSON']>;
export type Outcome =
  | { locks: LockFile[] }
  | {
      error: {
        name: string;
        message: string;
        failures: ReleaseRefused['failures'];
      };
    };

// Views over the rows of the declaration, in a warehouse of their own.
async function builderOver(
  path: string,
  { salt, documents, subsets }: Declaration,
): Promise<(output: string) => DatasetBuilder> {
  const into = new SQLiteDestination({
    path: join(path, `${crypto.randomUUID()}.sqlite`),
  });
  using database = open(into.path);
  warehouse.apply(database, { rows: 'keep' });
  const text = { type: 'string', description: 'A text.' } as const;
  const rows = {
    documents: Object.entries(documents).map(([id, content]) => ({
      id,
      content,
    })),
    groups: [
      ...new Map(
        Object.values(subsets)
          .flatMap(({ queries }) => queries)
          .map(({ id, group }) => [id, { id, group }]),
      ).values(),
    ],
    ...Object.fromEntries(
      Object.entries(subsets).flatMap(
        ([name, { queries, answers = [] }]): [string, readonly unknown[]][] => [
          [`${name}_queries`, queries],
          [
            `${name}_answers`,
            answers.map(([query, document]) => ({ query, document })),
          ],
        ],
      ),
    ),
  };
  const source = new IterableSource({
    identity: 'frozen-test',
    streams: {
      declared: {
        description: 'The rows of each View, as JSON.',
        jsonSchema: {
          type: 'object',
          description: 'The rows of a View.',
          properties: { view: text, rows: text },
          required: ['view', 'rows'],
        },
        primaryKey: ['view'],
        snapshot: () =>
          Object.entries(rows).map(([view, content]) => ({
            view,
            rows: JSON.stringify(content),
          })),
      },
    },
  });
  const declareView = (
    view: string,
    fields: Readonly<Record<string, string>>,
  ) =>
    new View({
      into,
      name: `gold_${view}`,
      description: 'The rows of the declaration.',
      columns: Object.fromEntries(
        Object.keys(fields).map((name) => [name, 'A field.']),
      ),
      sql: `SELECT ${Object.entries(fields)
        .map(([name, sql]) => `${sql} AS "${name}"`)
        .join(
          ', ',
        )} FROM declared, json_each(declared.rows) WHERE declared.view = '${view}'`,
    });
  const groups = declareView('groups', {
    query_id: "value ->> 'id'",
    group_key: "value ->> 'group'",
  });
  const corpus = declareView('documents', {
    _id: "value ->> 'id'",
    title: 'NULL',
    text: "value ->> 'content'",
  });
  const declared = Object.entries(subsets).map(
    ([name, { answers, features = {}, splits }]) => {
      const queries = declareView(`${name}_queries`, {
        _id: "value ->> 'id'",
        text: "value ->> 'text'",
        at: "value ->> 'at'",
        kept: "value ->> 'reason' IS NULL",
        reason: "value ->> 'reason'",
        ...Object.fromEntries(
          Object.keys(features).map((feature) => [
            feature,
            `value ->> '$.features.${feature}'`,
          ]),
        ),
      });
      const shared = {
        name,
        corpus,
        queries,
        features,
        splits: splits.map((split) => new Split(split)),
      };
      if (answers === undefined) return new Subset(shared);
      const qrels = declareView(`${name}_answers`, {
        'query-id': "value ->> 'query'",
        'corpus-id': "value ->> 'document'",
        score: '1',
      });
      return new Subset({ ...shared, qrels });
    },
  );
  const builderTo = (output: string) =>
    new DatasetBuilder({
      name: 'gold',
      roles: new GroupRoles({ salt, devShare: 0.5, groups }),
      subsets: declared,
      repo: 'owner/gold',
      releases: join(path, 'releases'),
      card: { prose: join(path, 'card.md') },
      output,
    });
  await new Pipeline({
    clock: globalThis,
    history: new SQLiteSyncHistory(),
    connections: [
      new Connection({
        name: 'frozen-test',
        source,
        destination: into,
        steps: [
          new Copy(source.streams.declared, into.table('declared'), {
            id: 'declared',
            syncMode: 'incremental',
            destinationSyncMode: 'append_dedup',
          }),
        ],
      }),
    ],
    derived: [groups, builderTo(join(path, 'none'))],
    admission: new SemaphoreSlim(1),
  }).run();
  return builderTo;
}

async function buildHere(
  path: string,
  outputs: readonly string[],
  declaration: Declaration,
): Promise<Outcome> {
  const builderTo = await builderOver(path, declaration);
  try {
    return {
      locks: await Array.fromAsync(outputs, async (output) =>
        (await builderTo(output).build()).toJSON(),
      ),
    };
  } catch (error) {
    if (!Error.isError(error)) throw error;
    const { name, message } = error;
    const failures = error instanceof ReleaseRefused ? error.failures : [];
    return { error: { name, message, failures } };
  }
}

const {
  positionals: [asked],
} = parseArgs({ allowPositionals: true });
if (asked === undefined)
  throw new Error('The declaration to build is missing.');
const { path, outputs, declaration } = request.parse(JSON.parse(asked));
process.stdout.write(
  JSON.stringify(await buildHere(path, outputs, declaration)),
);
