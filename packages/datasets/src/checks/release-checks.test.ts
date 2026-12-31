import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { Connection, Copy, IterableSource, Pipeline } from '@eltjs/elt';
import {
  SQLiteDestination,
  SQLiteSyncHistory,
  View,
  warehouse,
} from '@eltjs/elt-sqlite';
import { test } from '@testrig/parameterized';
import { SemaphoreSlim } from '@zukhruf/async';
import { TemporaryFiles } from '@zukhruf/fs';
import { DatasetCard } from '@zukhruf/hugging-face';
import { Command } from '@zukhruf/process';
import { open } from '@zukhruf/sqlite-open';
import z from 'zod';

import {
  Corpus,
  DatasetBuilder,
  GroupRoles,
  ReleaseRefused,
  Split,
  Subset,
} from '../index.ts';
import { lockFile } from '../release/release-lock.ts';
import type { Declaration, SubsetRows } from '../testing/build-declaration.ts';
import { datasetsToRefresh } from '../testing/datasets-to-refresh.ts';

const builtFile = z.strictObject({ locks: z.tuple([lockFile]) });

type QueryRow = { id: string; text: string; reason: string | null };
type AnswerRow = readonly [query: string, document: string];
type Rows = {
  documents: readonly string[];
  groups: readonly (readonly [query: string, group: string])[];
  subsets: Readonly<
    Record<
      string,
      {
        queries: readonly QueryRow[];
        answers?: readonly AnswerRow[];
        splits: readonly Split[];
      }
    >
  >;
};

const bothRoles = [
  new Split({ name: 'dev', role: 'dev' }),
  new Split({ name: 'test', role: 'test' }),
];

// The side of each group follows from the salt `checks-test`.
const devGroup = 'group-2';
const otherDevGroup = 'group-4';
const testGroup = 'group-0';

function query(id: string, text = `${id} alone`): QueryRow {
  return { id, text, reason: null };
}

const column = { type: 'string', description: 'A text.' } as const;
const nullable = {
  type: ['string', 'null'],
  description: 'A text.',
} as const;

function stream(
  fields: Readonly<Record<string, typeof column | typeof nullable>>,
  rows: readonly Readonly<Record<string, string | null>>[],
) {
  return {
    description: 'Rows, each with a number of its own, so an id can repeat.',
    jsonSchema: {
      type: 'object',
      description: 'A row.',
      properties: { row: column, ...fields },
      required: ['row', ...Object.keys(fields)],
    },
    primaryKey: ['row'],
    snapshot: () => rows.map((row, index) => ({ row: `${index}`, ...row })),
  } as const;
}

// Each call fills a new warehouse.
async function builderOver(
  path: string,
  { documents, groups, subsets }: Rows,
): Promise<DatasetBuilder> {
  const into = new SQLiteDestination({
    path: join(path, `${crypto.randomUUID()}.sqlite`),
  });
  using database = open(into.path);
  warehouse.apply(database, { rows: 'keep' });
  const source = new IterableSource({
    identity: 'checks-test',
    streams: {
      documents: stream(
        { id: column },
        documents.map((id) => ({ id })),
      ),
      groups: stream(
        { query_id: column, group_key: column },
        groups.map(([query_id, group_key]) => ({ query_id, group_key })),
      ),
      queries: stream(
        { subset: column, id: column, text: column, reason: nullable },
        Object.entries(subsets).flatMap(([subset, { queries }]) =>
          queries.map((row) => ({ subset, ...row })),
        ),
      ),
      answers: stream(
        { subset: column, query_id: column, corpus_id: column },
        Object.entries(subsets).flatMap(([subset, { answers = [] }]) =>
          answers.map(([query_id, corpus_id]) => ({
            subset,
            query_id,
            corpus_id,
          })),
        ),
      ),
    },
  });
  const silverGroups = new View({
    into,
    name: 'silver_groups',
    description: 'The groups.',
    columns: { query_id: 'The query.', group_key: 'Its group.' },
    sql: 'SELECT query_id, group_key FROM groups',
  });
  const corpus = new Corpus({
    view: new View({
      into,
      name: 'gold_corpus',
      description: 'The documents.',
      columns: { _id: 'The id.', title: 'The title.', text: 'The text.' },
      sql: "SELECT id AS _id, NULL AS title, 'The text of ' || id AS text FROM documents",
    }),
  });
  const builder = new DatasetBuilder({
    name: 'checked',
    roles: new GroupRoles({
      salt: 'checks-test',
      devShare: 0.5,
      groups: silverGroups,
    }),
    subsets: Object.entries(subsets).map(([name, { answers, splits }]) => {
      const queries = new View({
        into,
        name: `gold_${name}`,
        description: 'The queries.',
        columns: {
          _id: 'The id.',
          text: 'The text.',
          at: 'The time.',
          reason: 'Why not.',
        },
        sql: `SELECT id AS _id, text, '2026-12-01T10:00:00.000Z' AS at, reason FROM queries WHERE subset = '${name}'`,
      });
      if (answers === undefined)
        return new Subset({ name, corpus, queries, splits });
      const qrels = new View({
        into,
        name: `gold_${name}_qrels`,
        description: 'The answers.',
        columns: {
          'query-id': 'The query.',
          'corpus-id': 'The document.',
          score: 'The grade.',
        },
        sql: `SELECT query_id AS "query-id", corpus_id AS "corpus-id", 1 AS score FROM answers WHERE subset = '${name}'`,
      });
      return new Subset({ name, corpus, queries, qrels, splits });
    }),
    repo: 'owner/checked',
  });
  const mode = {
    syncMode: 'incremental',
    destinationSyncMode: 'append_dedup',
  } as const;
  await new Pipeline({
    clock: globalThis,
    history: new SQLiteSyncHistory(),
    connections: [
      new Connection({
        name: 'checks-test',
        source,
        destination: into,
        steps: [
          new Copy(source.streams.documents, into.table('documents'), {
            id: 'documents',
            ...mode,
          }),
          new Copy(source.streams.groups, into.table('groups'), {
            id: 'groups',
            ...mode,
          }),
          new Copy(source.streams.queries, into.table('queries'), {
            id: 'queries',
            ...mode,
          }),
          new Copy(source.streams.answers, into.table('answers'), {
            id: 'answers',
            ...mode,
          }),
        ],
      }),
    ],
    derived: datasetsToRefresh([silverGroups, builder]),
    admission: new SemaphoreSlim(1),
  }).run();
  return builder;
}

function pathsIn(path: string) {
  return {
    output: join(path, 'output', 'checked'),
    releases: join(path, 'releases'),
    card: { prose: join(path, 'card.md') },
  };
}

function scratchFolder() {
  return new TemporaryFiles().directory('release-checks-', {
    files: { 'card.md': '# Checked\n', 'releases/.gitkeep': '' },
  });
}

// Copied from dataset-builder.test.ts. A fix goes to both (docs/copied-code.md).
async function hashFiles(folder: string): Promise<Record<string, string>> {
  const entries = await readdir(folder, {
    recursive: true,
    withFileTypes: true,
  });
  const files = entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
  return Object.fromEntries(
    await Promise.all(
      files.map(
        async (file) =>
          [
            file.slice(folder.length + 1),
            hash('sha256', await readFile(file)),
          ] as const,
      ),
    ),
  );
}

async function expectRefusal(
  builder: DatasetBuilder,
  path: string,
): Promise<ReleaseRefused> {
  const [outcome] = await Promise.allSettled([builder.build(pathsIn(path))]);
  assert.equal(outcome.status, 'rejected', 'The build is not refused.');
  assert.ok(outcome.reason instanceof ReleaseRefused, String(outcome.reason));
  return outcome.reason;
}

async function countFailing(
  check: string,
  rows: Rows,
): Promise<number | undefined> {
  await using scratch = await scratchFolder();
  const builder = await builderOver(scratch.path, rows);
  const { lock } = await builder.build(pathsIn(scratch.path));
  const written = await readdir(join(scratch.path, 'output', 'checked'));
  assert.ok(written.includes('release.lock.json'));
  return lock.checks.find(({ name }) => name === check)?.failing;
}

const asked = {
  queries: [query('q1'), query('q2')],
  answers: [
    ['q1', 'd1'],
    ['q2', 'd2'],
  ],
  splits: bothRoles,
} as const satisfies Rows['subsets'][string];

const sound = {
  documents: ['d1', 'd2'],
  groups: [
    ['q1', devGroup],
    ['q2', testGroup],
  ],
  subsets: { asked },
} as const satisfies Rows;

async function assertRefused(
  rows: Rows,
  failures: Readonly<Record<string, readonly string[]>>,
) {
  await using scratch = await scratchFolder();
  const good = await builderOver(scratch.path, sound);
  const bad = await builderOver(scratch.path, rows);
  await good.build(pathsIn(scratch.path));
  const before = await hashFiles(join(scratch.path, 'output'));

  const refusal = await expectRefusal(bad, scratch.path);

  assert.deepEqual(
    Object.fromEntries(
      refusal.failures.map(({ check, rows: failing }) => [check, failing]),
    ),
    failures,
  );
  assert.deepEqual(await hashFiles(join(scratch.path, 'output')), before);
}

test('a query with a dev group and a test group is refused, and the last folder stays as it was', async () => {
  await assertRefused(
    { ...sound, groups: [...sound.groups, ['q1', testGroup]] },
    {
      'query-on-two-sides': [
        'The query q1 of gold_asked is in dev and in test: its group group-2 is in dev, and its group group-0 is in test.',
      ],
      'missing-or-doubled-row': ['silver_groups has 2 rows for the query q1.'],
    },
  );
});

test('a query with two groups of one side is refused, and the last folder stays as it was', async () => {
  await assertRefused(
    { ...sound, groups: [...sound.groups, ['q1', otherDevGroup]] },
    {
      'missing-or-doubled-row': ['silver_groups has 2 rows for the query q1.'],
    },
  );
});

test('a query that has one group twice is refused, and the last folder stays as it was', async () => {
  await assertRefused(
    { ...sound, groups: [...sound.groups, ['q1', devGroup]] },
    {
      'missing-or-doubled-row': ['silver_groups has 2 rows for the query q1.'],
    },
  );
});

test('a kept query with no group is refused, and the last folder stays as it was', async () => {
  await assertRefused(
    { ...sound, groups: [['q2', testGroup]] },
    {
      'missing-or-doubled-row': [
        'silver_groups has no group for the query q1 of gold_asked.',
      ],
    },
  );
});

test('a repeated document is refused, and the last folder stays as it was', async () => {
  await assertRefused(
    { ...sound, documents: ['d1', 'd2', 'd1'] },
    {
      'missing-or-doubled-row': ['gold_corpus has 2 rows for the document d1.'],
    },
  );
});

test('a repeated query is refused, and the last folder stays as it was', async () => {
  await assertRefused(
    {
      ...sound,
      subsets: {
        asked: { ...asked, queries: [...asked.queries, query('q1')] },
      },
    },
    {
      'missing-or-doubled-row': ['gold_asked has 2 rows for the query q1.'],
    },
  );
});

test('a query that is kept in one row and left out in another is refused, and the last folder stays as it was', async () => {
  await assertRefused(
    {
      ...sound,
      subsets: {
        asked: {
          ...asked,
          queries: [...asked.queries, { ...query('q1'), reason: 'too short' }],
        },
      },
    },
    {
      'missing-or-doubled-row': ['gold_asked has 2 rows for the query q1.'],
    },
  );
});

test('a repeated answer is refused, and the last folder stays as it was', async () => {
  await assertRefused(
    {
      ...sound,
      subsets: {
        asked: { ...asked, answers: [...asked.answers, ['q1', 'd1']] },
      },
    },
    {
      'missing-or-doubled-row': [
        'gold_asked_qrels has 2 rows for the pair q1 → d1.',
      ],
    },
  );
});

test('an answer of a query that the queries View does not have is refused, and the last folder stays as it was', async () => {
  await assertRefused(
    {
      ...sound,
      subsets: {
        asked: { ...asked, answers: [...asked.answers, ['q9', 'd1']] },
      },
    },
    {
      'missing-or-doubled-row': [
        'gold_asked_qrels answers the query q9, which gold_asked does not have.',
      ],
    },
  );
});

test('an answer with a document that the corpus does not have is refused, and the last folder stays as it was', async () => {
  await assertRefused(
    {
      ...sound,
      subsets: {
        asked: { ...asked, answers: [...asked.answers, ['q1', 'd9']] },
      },
    },
    {
      'missing-or-doubled-row': [
        'gold_asked_qrels answers the query q1 with d9, which gold_corpus does not have.',
      ],
    },
  );
});

test('a kept query with no answer in a subset with qrels is refused, and the last folder stays as it was', async () => {
  await assertRefused(
    {
      ...sound,
      subsets: { asked: { ...asked, answers: [['q1', 'd1']] } },
    },
    {
      'missing-or-doubled-row': [
        'gold_asked_qrels has no answer for the query q2 of gold_asked.',
      ],
    },
  );
});

test('a subset whose queries View has no row is refused beside a sound one, and the last folder stays as it was', async () => {
  await assertRefused(
    { ...sound, subsets: { asked, later: { queries: [], splits: bothRoles } } },
    {
      'subset-with-no-query': [
        'The subset later has no query: gold_later keeps no row and leaves out 0.',
      ],
    },
  );
});

test('a subset whose queries View has a reason for every row is refused beside a sound one, and the last folder stays as it was', async () => {
  const queries = ['q3', 'q4'].map((id) => ({
    ...query(id),
    reason: 'too short',
  }));
  await assertRefused(
    { ...sound, subsets: { asked, later: { queries, splits: bothRoles } } },
    {
      'subset-with-no-query': [
        'The subset later has no query: gold_later keeps no row and leaves out 2.',
      ],
    },
  );
});

test('a subset whose every query is in a frozen release and gone from the View is built', async () => {
  await using scratch = await scratchFolder();
  const { path } = scratch;
  const output = join(path, 'output');
  const cache = join(path, 'cache');
  // A process of its own, since `hf` takes its cache from the environment.
  const buildWith = async (queries: SubsetRows['queries']) => {
    const declaration: Declaration = {
      salt: 'checks-test',
      documents: { d1: 'The first' },
      subsets: {
        asked: {
          queries,
          splits: [
            { name: 'dev', role: 'dev', releases: 'all' },
            { name: 'test', role: 'test', releases: 'all' },
          ],
        },
      },
    };
    const run = await new Command(
      process.execPath,
      [
        '--conditions=@capricious/source',
        '--no-warnings',
        join(import.meta.dirname, '../testing/build-declaration.ts'),
        JSON.stringify({ path, outputs: [output], declaration }),
      ],
      {
        env: {
          ...process.env,
          NODE_TEST_CONTEXT: undefined,
          HF_HUB_OFFLINE: '1',
          HF_HUB_CACHE: cache,
        },
        clock: globalThis,
      },
    ).run();
    assert.equal(run.exitCode, 0, run.output);
    return builtFile.parse(JSON.parse(run.stdout)).locks[0];
  };
  const at = '2026-12-01T10:00:00.000Z';
  const lock = await buildWith([
    { ...query('q1'), group: devGroup, at },
    { ...query('q2'), group: testGroup, at },
  ]);
  const commit = hash('sha1', 'checked');
  const snapshots = join(cache, 'datasets--owner--gold/snapshots');
  await mkdir(snapshots, { recursive: true });
  await rename(output, join(snapshots, commit));
  await writeFile(
    join(path, 'releases', `${lock.release}.json`),
    JSON.stringify({ commit, lock }),
  );

  const { splits } = await buildWith([]);

  assert.deepEqual(splits, { asked: { dev: 1, test: 1 } });
});

test('a refused first build makes no output folder', async () => {
  await using scratch = await scratchFolder();
  const builder = await builderOver(scratch.path, { ...sound, groups: [] });

  await expectRefusal(builder, scratch.path);

  assert.ok(!(await readdir(scratch.path)).includes('output'));
});

test('a fault of a corpus that two subsets share is one row', async () => {
  await using scratch = await scratchFolder();
  const builder = await builderOver(scratch.path, {
    documents: ['d1', 'd1'],
    groups: sound.groups,
    subsets: {
      first: { queries: [query('q1')], splits: bothRoles },
      second: { queries: [query('q2')], splits: bothRoles },
    },
  });

  const { failures } = await expectRefusal(builder, scratch.path);

  assert.deepEqual(failures, [
    {
      check: 'missing-or-doubled-row',
      rows: ['gold_corpus has 2 rows for the document d1.'],
    },
  ]);
});

test('the message names the dataset, each failing check with its count, and the first rows of each', async () => {
  await using scratch = await scratchFolder();
  const ungrouped = Array.from({ length: 7 }, (_, index) => query(`n${index}`));
  const builder = await builderOver(scratch.path, {
    documents: sound.documents,
    groups: [...sound.groups, ['q1', testGroup]],
    subsets: {
      asked: { queries: [...asked.queries, ...ungrouped], splits: bothRoles },
    },
  });

  const { message } = await expectRefusal(builder, scratch.path);

  assert.match(message, /Dataset checked /);
  assert.match(message, /query-on-two-sides: 1\n.*query q1 of gold_asked/);
  assert.match(message, /missing-or-doubled-row: 8\n/);
  assert.match(message, /query n0 of gold_asked/);
  assert.match(message, /and 3 more/);
  assert.doesNotMatch(message, /query n6 of gold_asked/);
});

test('the answers of a query that is left out are no fault', async () => {
  await using scratch = await scratchFolder();
  const builder = await builderOver(scratch.path, {
    ...sound,
    subsets: {
      asked: {
        queries: [...asked.queries, { ...query('q3'), reason: 'too short' }],
        answers: [...asked.answers, ['q3', 'd1'], ['q3', 'd1'], ['q3', 'd9']],
        splits: bothRoles,
      },
    },
  });

  const { lock } = await builder.build(pathsIn(scratch.path));

  assert.deepEqual(lock.checks, [
    { name: 'query-on-two-sides', severity: 'error', failing: 0 },
    { name: 'missing-or-doubled-row', severity: 'error', failing: 0 },
    { name: 'subset-with-no-query', severity: 'error', failing: 0 },
    { name: 'published-copy-changed', severity: 'error', failing: 0 },
    { name: 'near-duplicates-on-two-sides', severity: 'warn', failing: 0 },
    { name: 'group-holds-most-queries', severity: 'warn', failing: 0 },
  ]);
  assert.equal(lock.tables['qrels/asked/dev.parquet']?.rows, 1);
  assert.equal(lock.tables['qrels/asked/test.parquet']?.rows, 1);
});

async function assertNearDuplicates({
  dev,
  held,
  pairs,
}: {
  dev: readonly string[];
  held: readonly string[];
  pairs: number;
}) {
  const devQueries = dev.map((text, index) => query(`a${index}`, text));
  const testQueries = held.map((text, index) => query(`b${index}`, text));
  const shared = {
    documents: ['d1'],
    groups: [
      ...devQueries.map(({ id }) => [id, devGroup] as const),
      ...testQueries.map(({ id }) => [id, testGroup] as const),
    ],
  };

  const inOne = await countFailing('near-duplicates-on-two-sides', {
    ...shared,
    subsets: {
      asked: { queries: [...devQueries, ...testQueries], splits: bothRoles },
    },
  });
  const testFirst = await countFailing('near-duplicates-on-two-sides', {
    ...shared,
    subsets: {
      first: { queries: testQueries, splits: bothRoles },
      second: { queries: devQueries, splits: bothRoles },
    },
  });

  assert.equal(inOne, pairs);
  assert.equal(testFirst, pairs);
}

test('two texts that share three words of five are a pair', async () => {
  await assertNearDuplicates({
    dev: ['fix the build today'],
    held: ['fix the build again'],
    pairs: 1,
  });
});

test('two texts that share five words of nine are no pair', async () => {
  await assertNearDuplicates({
    dev: ['a b c d e f g'],
    held: ['a b c d e x y'],
    pairs: 0,
  });
});

test('two near texts on one side are no pair', async () => {
  await assertNearDuplicates({
    dev: ['fix the build today', 'fix the build again'],
    held: ['nothing like it'],
    pairs: 0,
  });
});

test('one text on both sides is a pair with itself', async () => {
  await assertNearDuplicates({
    dev: ['slow query'],
    held: ['slow query'],
    pairs: 1,
  });
});

test('one text with no word in it is a pair with itself on both sides', async () => {
  await assertNearDuplicates({ dev: ['???'], held: ['???'], pairs: 1 });
});

test('a text that several queries of one side have counts once', async () => {
  await assertNearDuplicates({
    dev: ['fix the build today', 'fix the build today'],
    held: ['fix the build again'],
    pairs: 1,
  });
});

test('case, punctuation and the form of an accent make no difference', async () => {
  await assertNearDuplicates({
    dev: ['Caf\u00e9: OPEN now!'],
    held: ['cafe\u0301 open, now'],
    pairs: 1,
  });
});

test('one text that is near two texts of the other side is two pairs', async () => {
  await assertNearDuplicates({
    dev: ['nothing like it', 'one two three four'],
    held: ['one two three', 'two three four'],
    pairs: 2,
  });
});

test('a near text that no split of the folder takes is no pair', async () => {
  const count = await countFailing('near-duplicates-on-two-sides', {
    documents: ['d1'],
    groups: sound.groups,
    subsets: {
      asked: {
        queries: [query('q1', 'slow query'), query('q2', 'slow query')],
        splits: [new Split({ name: 'test', role: 'test' })],
      },
    },
  });

  assert.equal(count, 0);
});

const frozen = new Split({ name: 'frozen', role: 'test', releases: 'closed' });
const dev = new Split({ name: 'dev', role: 'dev' });

async function assertOnlyDev(
  subset: Rows['subsets'][string],
  tables: readonly string[],
) {
  await using scratch = await scratchFolder();
  const output = join(scratch.path, 'output', 'checked');
  const builder = await builderOver(scratch.path, {
    ...sound,
    subsets: { asked: subset },
  });

  const { lock } = await builder.build(pathsIn(scratch.path));

  const card = DatasetCard.parse(
    'README.md',
    await readFile(join(output, 'README.md'), 'utf8'),
  );
  assert.deepEqual(
    [...(card.config('asked-queries')?.patterns?.keys() ?? [])],
    ['dev'],
  );
  assert.deepEqual(lock.splits, { asked: { frozen: 0, dev: 1 } });
  assert.deepEqual(Object.keys(lock.tables).sort(), tables);
  assert.deepEqual(
    Object.keys(await hashFiles(output)).sort(),
    ['README.md', 'release.lock.json', ...tables].sort(),
  );
}

test('a split with no query in a subset with qrels has no file and no entry in the card, and the lock counts 0', async () => {
  await assertOnlyDev({ ...asked, splits: [frozen, dev] }, [
    'corpus.parquet',
    'qrels/asked/dev.parquet',
    'queries/asked/dev.parquet',
  ]);
});

test('a split with no query in a subset without qrels has no file and no entry in the card, and the lock counts 0', async () => {
  await assertOnlyDev({ queries: asked.queries, splits: [frozen, dev] }, [
    'corpus.parquet',
    'queries/asked/dev.parquet',
  ]);
});

test('the card is one YAML block with its configs sorted by name, then the prose', async () => {
  await using scratch = await scratchFolder();
  const builder = await builderOver(scratch.path, {
    ...sound,
    subsets: { asked: { queries: asked.queries, splits: [dev] } },
  });

  await builder.build(pathsIn(scratch.path));

  assert.equal(
    await readFile(join(scratch.path, 'output/checked/README.md'), 'utf8'),
    `---
configs:
- config_name: asked-corpus
  data_files:
  - split: corpus
    path: corpus.parquet
- config_name: asked-queries
  data_files:
  - split: dev
    path: queries/asked/dev.parquet
---
# Checked
`,
  );
});

test('a release with no query in any split is refused, since a folder with no data file is no Hugging Face dataset', async () => {
  await using scratch = await scratchFolder();
  const builder = await builderOver(scratch.path, {
    ...sound,
    subsets: { asked: { ...asked, splits: [frozen] } },
  });

  await assert.rejects(builder.build(pathsIn(scratch.path)), {
    name: 'Error',
    message:
      /^The release \S+ is not a Hugging Face dataset: README\.md: the config "default" names no data_files, and the search of datasets finds no data file$/,
  });

  assert.deepEqual(await readdir(join(scratch.path, 'output')), []);
});

test('a subset with no query in any split has no entry in the card', async () => {
  await using scratch = await scratchFolder();
  const builder = await builderOver(scratch.path, {
    ...sound,
    subsets: { later: { queries: [query('q2')], splits: [frozen] }, asked },
  });

  const { lock } = await builder.build(pathsIn(scratch.path));

  const card = DatasetCard.parse(
    'README.md',
    await readFile(join(scratch.path, 'output/checked/README.md'), 'utf8'),
  );
  assert.deepEqual(card.configs.map(({ name }) => name).sort(), [
    'asked-corpus',
    'asked-qrels',
    'asked-queries',
  ]);
  assert.deepEqual(lock.splits, {
    later: { frozen: 0 },
    asked: { dev: 1, test: 1 },
  });
});

test.each<{
  readonly name: string;
  readonly groups: readonly string[];
  readonly failing: number;
}>(
  [
    {
      name: 'a group with three of five queries is a warning',
      groups: ['a', 'a', 'a', 'b', 'c'],
      failing: 1,
    },
    {
      name: 'a group with half of the queries is no warning',
      groups: ['a', 'a', 'b', 'c'],
      failing: 0,
    },
    {
      name: 'a group with both of two queries is a warning',
      groups: ['a', 'a'],
      failing: 1,
    },
    {
      name: 'the one query of a subset is no warning',
      groups: ['a'],
      failing: 0,
    },
  ],
  ({ name, groups, failing }) =>
    test(name, async () => {
      const grouped = groups.map(
        (group, index) => [`q${index}`, group] as const,
      );

      const counted = await countFailing('group-holds-most-queries', {
        documents: ['d1'],
        groups: grouped,
        subsets: {
          asked: {
            queries: grouped.map(([id]) => query(id)),
            splits: bothRoles,
          },
        },
      });

      assert.equal(counted, failing);
    }),
);

test('a build returns the rows of each warning that has some, and the lock only their count', async () => {
  await using scratch = await scratchFolder();
  const builder = await builderOver(scratch.path, {
    documents: ['d1'],
    groups: [
      ['q1', 'a'],
      ['q2', 'a'],
      ['q3', 'b'],
    ],
    subsets: {
      asked: {
        queries: ['q1', 'q2', 'q3'].map((id) => query(id)),
        splits: bothRoles,
      },
    },
  });

  const { lock, warnings } = await builder.build(pathsIn(scratch.path));

  assert.deepEqual(
    warnings.map(({ check, rows }) => [check, rows.length]),
    [['group-holds-most-queries', 1]],
  );
  assert.match(warnings[0]?.rows[0] ?? '', /group a .* 2 of the 3 queries/);
  assert.ok(!JSON.stringify(lock).includes('2 of the 3'));
});

test('a group that holds most queries of one subset and not of another is one warning', async () => {
  const queries = ['q1', 'q2', 'q3', 'q4'].map((id) => query(id));

  const counted = await countFailing('group-holds-most-queries', {
    documents: ['d1'],
    groups: [
      ['q1', 'a'],
      ['q2', 'a'],
      ['q3', 'b'],
      ['q4', 'c'],
    ],
    subsets: {
      few: { queries: queries.slice(0, 3), splits: bothRoles },
      all: { queries, splits: bothRoles },
    },
  });

  assert.equal(counted, 1);
});
