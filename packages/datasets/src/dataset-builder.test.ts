import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { inspect } from 'node:util';

import {
  Connection,
  Copy,
  IterableSource,
  type LoadedRow,
  Pipeline,
  type RuleResult,
  UniformRule,
} from '@eltjs/elt';
import {
  ComputedDataset,
  SQLiteDestination,
  SQLiteSyncHistory,
  View,
  warehouse,
} from '@eltjs/elt-sqlite';
import { test } from '@testrig/parameterized';
import { SemaphoreSlim } from '@zukhruf/async';
import { DirFileSystem, TemporaryFiles } from '@zukhruf/fs';
import { open } from '@zukhruf/sqlite-open';

import {
  type Document,
  MtebLayout,
  type RowFormat,
} from '@capricious/collections';

import {
  Corpus,
  DatasetBuilder,
  DeclaredNameError,
  type Features,
  GroupRoles,
  InvalidDeclaration,
  MissingColumnsError,
  MissingPartError,
  OutputFolderError,
  Split,
  Subset,
  TwoCorporaError,
  TwoWarehousesError,
  UnknownReleaseError,
} from './index.ts';
import { ReleaseLock, lockFile } from './release/release-lock.ts';
import {
  type Given,
  datasetsToRefresh,
} from './testing/datasets-to-refresh.ts';

type DocumentRow = { _id: string; title: string | null; text: string };
type QueryRow = {
  _id: string;
  text: string;
  at: string;
  reason: string | null;
  group_key: string;
};
type AnswerRow = { query_id: string; corpus_id: string; score: number };
type Rows = {
  documents: DocumentRow[];
  queries: QueryRow[];
  answers: AnswerRow[];
};

type Published = Readonly<Record<string, unknown>>;
const everyField: RowFormat<Published> = {
  fields: [],
  parse: (fields) => ({ ...fields }),
  stringify: (query) => query,
};
// Copied to frozen-releases.test.ts, with readDocuments. A fix goes to both (docs/copied-code.md).
const everyColumn: RowFormat<Document & { readonly row: Published }> = {
  fields: [],
  parse: (row) => ({ title: undefined, text: '', row }),
  stringify: ({ row }) => row,
};

const bothRoles = [
  new Split({ name: 'dev', role: 'dev' }),
  new Split({ name: 'test', role: 'test' }),
];

function document(id: string): DocumentRow {
  return { _id: id, title: `Title ${id}`, text: `The text of ${id}` };
}

function query(id: string, changes: Partial<QueryRow> = {}): QueryRow {
  return {
    _id: id,
    text: `words of ${id}`,
    at: '2026-12-01T10:00:00.000Z',
    reason: null,
    group_key: `group-${id}`,
    ...changes,
  };
}

function manyQueries(prefix: string, count = 12): QueryRow[] {
  return Array.from({ length: count }, (_, index) =>
    query(`${prefix}${index}`),
  );
}

const text = { type: 'string', description: 'A text.' } as const;
const nullableText = {
  type: ['string', 'null'],
  description: 'A text.',
} as const;
const integer = { type: 'integer', description: 'A number.' } as const;

function datasetIn(path: string) {
  const destination = new SQLiteDestination({
    path: join(path, 'warehouse.sqlite'),
  });
  using database = open(destination.path);
  warehouse.apply(database, { rows: 'keep' });
  return declareIn(path, destination);
}

function declareIn(path: string, destination: SQLiteDestination) {
  const groups = new View({
    into: destination,
    name: 'silver_groups',
    description: 'The group of each query.',
    columns: { query_id: 'The query.', group_key: 'Its group.' },
    sql: 'SELECT _id AS query_id, group_key FROM queries',
  });
  const corpusView = (name: string) =>
    new View({
      into: destination,
      name,
      description: 'The documents.',
      columns: { _id: 'The id.', title: 'The title.', text: 'The text.' },
      sql: 'SELECT _id, title, text FROM documents',
    });
  const queriesView = (name: string, prefix: string) =>
    new View({
      into: destination,
      name,
      description: 'The queries.',
      columns: {
        _id: 'The id.',
        text: 'The text.',
        at: 'The time.',
        reason: 'Why not.',
      },
      sql: `SELECT _id, text, at, reason FROM queries WHERE _id LIKE '${prefix}%'`,
    });
  const qrels = new View({
    into: destination,
    name: 'gold_qrels',
    description: 'The answers.',
    columns: {
      'query-id': 'The query.',
      'corpus-id': 'The document.',
      score: 'The grade.',
    },
    sql: 'SELECT query_id AS "query-id", corpus_id AS "corpus-id", score FROM answers',
  });
  const roles = new GroupRoles({
    salt: 'builder-test',
    devShare: 0.5,
    groups,
  });
  return {
    destination,
    groups,
    corpus: new Corpus({ view: corpusView('gold_corpus') }),
    corpusView,
    queriesView,
    qrels,
    roles,
    options: {
      name: 'gold',
      roles,
      repo: 'owner/gold',
    },
    paths: {
      output: join(path, 'output', 'gold'),
      releases: join(path, 'releases'),
      card: { prose: join(path, 'card.md') },
    },
  };
}

function ticketsView(destination: SQLiteDestination) {
  return new View({
    into: destination,
    name: 'gold_tickets',
    description: 'The tickets.',
    columns: {
      _id: 'The id.',
      proven: 'Whether the filed text is proven.',
      filed: 'The text on the day of the filing.',
      title: 'The title.',
      text: 'The text.',
    },
    sql: `
      SELECT _id, title, text,
        CASE _id WHEN 'd1' THEN 0 WHEN 'd2' THEN 1 END AS proven,
        CASE _id WHEN 'd2' THEN NULL ELSE 'filed text of ' || _id END AS filed
      FROM documents`,
  });
}

async function load(
  destination: SQLiteDestination,
  { documents, queries, answers }: Rows,
  derived: readonly Given[],
) {
  const source = new IterableSource({
    identity: 'gold-test',
    streams: {
      documents: {
        description: 'The documents.',
        jsonSchema: {
          type: 'object',
          description: 'A document.',
          properties: { _id: text, title: nullableText, text },
          required: ['_id', 'title', 'text'],
        },
        primaryKey: ['_id'],
        snapshot: () => documents,
      },
      queries: {
        description: 'The queries.',
        jsonSchema: {
          type: 'object',
          description: 'A query.',
          properties: {
            _id: text,
            text,
            at: text,
            reason: nullableText,
            group_key: text,
          },
          required: ['_id', 'text', 'at', 'reason', 'group_key'],
        },
        primaryKey: ['_id'],
        snapshot: () => queries,
      },
      answers: {
        description: 'The answers.',
        jsonSchema: {
          type: 'object',
          description: 'An answer.',
          properties: { query_id: text, corpus_id: text, score: integer },
          required: ['query_id', 'corpus_id', 'score'],
        },
        primaryKey: ['query_id', 'corpus_id'],
        snapshot: () => answers,
      },
    },
  });
  const mode = {
    syncMode: 'incremental',
    destinationSyncMode: 'append_dedup',
  } as const;
  const { streams } = source;
  await new Pipeline({
    clock: globalThis,
    history: new SQLiteSyncHistory(),
    connections: [
      new Connection({
        name: 'gold-test',
        source,
        destination,
        steps: [
          new Copy(streams.documents, destination.table('documents'), {
            id: 'documents',
            ...mode,
          }),
          new Copy(streams.queries, destination.table('queries'), {
            id: 'queries',
            ...mode,
          }),
          new Copy(streams.answers, destination.table('answers'), {
            id: 'answers',
            ...mode,
          }),
        ],
      }),
    ],
    derived: datasetsToRefresh(derived),
    admission: new SemaphoreSlim(1),
  }).run();
}

function scratchFolder() {
  return new TemporaryFiles().directory('dataset-builder-', {
    files: {
      'card.md': '# Gold\n\nWhat the dataset is.\n',
      'releases/.gitkeep': '',
    },
  });
}

async function readQueries(folder: string, subset: string, split: string) {
  const { queries } = await new MtebLayout<Published>({
    subset,
    split,
    queries: everyField,
  }).readTopics(new DirFileSystem(folder));
  return queries;
}

async function readDocuments(folder: string, subset: string) {
  const { corpus } = await new MtebLayout({
    subset,
    split: 'dev',
    documents: everyColumn,
  }).readTopics(new DirFileSystem(folder));
  return Object.fromEntries(
    await Array.fromAsync(corpus, ([id, { row }]) => [id, row] as const),
  );
}

// Each query of the subset, with the split it was read from as its role.
async function readSides(folder: string, subset: string) {
  const dev = await readQueries(folder, subset, 'dev');
  const held = await readQueries(folder, subset, 'test');
  assert.ok(dev.size > 0);
  assert.ok(held.size > 0);
  assert.ok(dev.values().every(({ role }) => role === 'dev'));
  assert.ok(held.values().every(({ role }) => role === 'test'));
  return {
    published: Object.fromEntries(
      [...dev, ...held].map(([id, { role: _role, ...fields }]) => [id, fields]),
    ),
    sizes: { dev: dev.size, test: held.size },
  };
}

function publishedRows(prefix: string, release: string) {
  return Object.fromEntries(
    manyQueries(prefix).map(({ _id, text, at, group_key }) => [
      _id,
      { text, at, release, group: group_key },
    ]),
  );
}

async function writeOldOutput(folder: string) {
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'README.md'), 'The last good draft.');
  return await hashFiles(folder);
}

// Copied to checks/release-checks.test.ts. A fix goes to both (docs/copied-code.md).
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

test('two subsets that share a corpus and have no qrels give one corpus file, a queries file for each split, and the prose', async () => {
  await using scratch = await scratchFolder();
  const { destination, groups, corpus, queriesView, options, paths } =
    datasetIn(scratch.path);
  const builder = new DatasetBuilder({
    ...options,
    subsets: [
      new Subset({
        name: 'keyword',
        corpus,
        queries: queriesView('gold_keyword', 'k'),
        splits: bothRoles,
      }),
      new Subset({
        name: 'similar',
        corpus,
        queries: queriesView('gold_similar', 's'),
        splits: bothRoles,
      }),
    ],
  });
  await load(
    destination,
    {
      documents: [document('d1'), { ...document('d2'), title: null }],
      queries: [...manyQueries('k'), ...manyQueries('s')],
      answers: [],
    },
    [groups, builder],
  );

  const { lock } = await builder.build(paths);

  const files = Object.keys(await hashFiles(paths.output));
  assert.deepEqual(files, [
    'README.md',
    'corpus.parquet',
    'queries/keyword/dev.parquet',
    'queries/keyword/test.parquet',
    'queries/similar/dev.parquet',
    'queries/similar/test.parquet',
    'release.lock.json',
  ]);
  assert.match(
    await readFile(join(paths.output, 'README.md'), 'utf8'),
    /---\n# Gold\n\nWhat the dataset is\.\n$/,
  );
  const keyword = await readSides(paths.output, 'keyword');
  const similar = await readSides(paths.output, 'similar');
  assert.deepEqual(keyword.published, publishedRows('k', lock.release));
  assert.deepEqual(similar.published, publishedRows('s', lock.release));
  assert.deepEqual(lock.splits, {
    keyword: keyword.sizes,
    similar: similar.sizes,
  });
  const topics = await new MtebLayout({
    subset: 'similar',
    split: 'dev',
  }).readTopics(new DirFileSystem(paths.output));
  assert.equal(topics.corpus.size, 2);
  assert.deepEqual(await topics.corpus.get('d1'), {
    title: 'Title d1',
    text: 'The text of d1',
  });
  assert.deepEqual(await topics.corpus.get('d2'), {
    title: undefined,
    text: 'The text of d2',
  });
});

test('a second corpus goes to a file with the name of its subset', async () => {
  await using scratch = await scratchFolder();
  const {
    destination,
    groups,
    corpus,
    corpusView,
    queriesView,
    options,
    paths,
  } = datasetIn(scratch.path);
  const builder = new DatasetBuilder({
    ...options,
    subsets: [
      new Subset({
        name: 'keyword',
        corpus,
        queries: queriesView('gold_keyword', 'k'),
        splits: bothRoles,
      }),
      new Subset({
        name: 'similar',
        corpus: new Corpus({ view: corpusView('gold_other_corpus') }),
        queries: queriesView('gold_similar', 's'),
        splits: bothRoles,
      }),
    ],
  });
  await load(
    destination,
    {
      documents: [document('d1')],
      queries: [...manyQueries('k'), ...manyQueries('s')],
      answers: [],
    },
    [groups, builder],
  );

  const { lock } = await builder.build(paths);

  assert.deepEqual(
    Object.keys(lock.tables).filter((path) => path.startsWith('corpus')),
    ['corpus.parquet', 'corpus/similar.parquet'],
  );
  const { corpus: read } = await new MtebLayout({
    subset: 'similar',
    split: 'dev',
  }).readTopics(new DirFileSystem(paths.output));
  assert.equal(read.size, 1);
});

test('a dataset with qrels keeps both answers of one query and drops the answers of a query that is left out', async () => {
  await using scratch = await scratchFolder();
  const { destination, groups, corpus, queriesView, qrels, options, paths } =
    datasetIn(scratch.path);
  const queries = manyQueries('q');
  const builder = new DatasetBuilder({
    ...options,
    subsets: [
      new Subset({
        name: 'duplicates',
        corpus,
        queries: queriesView('gold_queries', 'q'),
        qrels,
        splits: bothRoles,
      }),
    ],
  });
  await load(
    destination,
    {
      documents: [document('d1'), document('d2')],
      queries: [...queries, query('q-out', { reason: 'empty' })],
      answers: [
        ...queries.map(({ _id }) => ({
          query_id: _id,
          corpus_id: 'd1',
          score: 1,
        })),
        { query_id: 'q0', corpus_id: 'd2', score: 2 },
        { query_id: 'q-out', corpus_id: 'd2', score: 1 },
      ],
    },
    [groups, builder],
  );

  const { lock } = await builder.build(paths);

  const answers = new Map<string, Record<string, number>>();
  for (const split of ['dev', 'test']) {
    const { qrels: grades } = await new MtebLayout({
      subset: 'duplicates',
      split,
    }).read(new DirFileSystem(paths.output));
    for (const id of grades.queries)
      answers.set(id, Object.fromEntries(grades.case(id).expected));
  }
  assert.equal(answers.size, queries.length);
  assert.deepEqual(answers.get('q0'), { d1: 1, d2: 2 });
  assert.deepEqual(answers.get('q1'), { d1: 1 });
  const rows = ['dev', 'test'].map(
    (split) => lock.tables[`qrels/duplicates/${split}.parquet`]?.rows ?? 0,
  );
  assert.equal(
    rows.reduce((sum, count) => sum + count, 0),
    queries.length + 1,
  );
});

test('the queries of one group are on one side', async () => {
  await using scratch = await scratchFolder();
  const { destination, groups, corpus, queriesView, options, paths } =
    datasetIn(scratch.path);
  const builder = new DatasetBuilder({
    ...options,
    subsets: [
      new Subset({
        name: 'keyword',
        corpus,
        queries: queriesView('gold_keyword', 'k'),
        splits: bothRoles,
      }),
    ],
  });
  await load(
    destination,
    {
      documents: [document('d1')],
      queries: Array.from({ length: 40 }, (_, index) =>
        query(`k${index}`, { group_key: `session-${index % 8}` }),
      ),
      answers: [],
    },
    [groups, builder],
  );

  await builder.build(paths);

  const readGroups = async (split: string) =>
    new Set(
      (await readQueries(paths.output, 'keyword', split))
        .values()
        .map(({ group }) => group),
    );
  const dev = await readGroups('dev');
  const held = await readGroups('test');
  assert.ok(dev.size > 0);
  assert.ok(held.size > 0);
  assert.equal(dev.size + held.size, 8);
  assert.ok(dev.isDisjointFrom(held));
});

test('a query with a reason is left out and counted by its reason', async () => {
  await using scratch = await scratchFolder();
  const { destination, groups, corpus, queriesView, options, paths } =
    datasetIn(scratch.path);
  const builder = new DatasetBuilder({
    ...options,
    subsets: [
      new Subset({
        name: 'keyword',
        corpus,
        queries: queriesView('gold_keyword', 'k'),
        splits: bothRoles,
      }),
    ],
  });
  await load(
    destination,
    {
      documents: [document('d1')],
      queries: [
        ...manyQueries('k'),
        query('k-out-1', { reason: 'too short' }),
        query('k-out-2', { reason: 'a ticket number' }),
        query('k-out-3', { reason: 'too short' }),
      ],
      answers: [],
    },
    [groups, builder],
  );

  const { lock } = await builder.build(paths);

  const published = [
    ...(await readQueries(paths.output, 'keyword', 'dev')).keys(),
    ...(await readQueries(paths.output, 'keyword', 'test')).keys(),
  ];
  assert.deepEqual(
    published.sort(),
    manyQueries('k')
      .map(({ _id }) => _id)
      .sort(),
  );
  assert.deepEqual(lock.funnel, {
    gold_keyword: { 'a ticket number': 1, 'too short': 2 },
  });
});

test('a query with a reason is left out whatever the reason says, and its text and time are not read', async () => {
  await using scratch = await scratchFolder();
  const { destination, groups, corpus, queriesView, options, paths } =
    datasetIn(scratch.path);
  const builder = new DatasetBuilder({
    ...options,
    subsets: [
      new Subset({
        name: 'keyword',
        corpus,
        queries: queriesView('gold_keyword', 'k'),
        splits: bothRoles,
      }),
    ],
  });
  await load(
    destination,
    {
      documents: [document('d1')],
      queries: [
        ...manyQueries('k'),
        query('k-out-1', { reason: '0', text: '', at: 'never' }),
        query('k-out-2', { reason: 'NULL', text: '', at: 'never' }),
        query('k-out-3', { reason: 'kept', text: '', at: 'never' }),
      ],
      answers: [],
    },
    [groups, builder],
  );

  const { lock } = await builder.build(paths);

  const { published } = await readSides(paths.output, 'keyword');
  assert.deepEqual(published, publishedRows('k', lock.release));
  assert.deepEqual(lock.funnel, {
    gold_keyword: { '0': 1, NULL: 1, kept: 1 },
  });
});

test('a query with an empty reason is refused, and the error names the View and the column', async () => {
  await using scratch = await scratchFolder();
  const { destination, groups, corpus, queriesView, options, paths } =
    datasetIn(scratch.path);
  const builder = new DatasetBuilder({
    ...options,
    subsets: [
      new Subset({
        name: 'keyword',
        corpus,
        queries: queriesView('gold_keyword', 'k'),
        splits: bothRoles,
      }),
    ],
  });
  await load(
    destination,
    {
      documents: [document('d1')],
      queries: [...manyQueries('k'), query('k-out', { reason: '' })],
      answers: [],
    },
    [groups, builder],
  );

  await assert.rejects(builder.build(paths), {
    name: 'TypeError',
    message: /^gold_keyword gives the row .*"k-out".*at reason/s,
  });
});

test.each<{
  readonly name: string;
  readonly rows: Partial<Rows>;
  readonly message: RegExp;
}>(
  [
    {
      name: 'a document',
      rows: { documents: [document('d1'), document('')] },
      message: /^gold_corpus gives the row \{"_id":"",.*at _id$/s,
    },
    {
      name: 'the query of an answer',
      rows: { answers: [{ query_id: '', corpus_id: 'd1', score: 1 }] },
      message:
        /^gold_qrels gives the row \{"query-id":"","corpus-id":"d1",.*at \["query-id"\]$/s,
    },
    {
      name: 'the document of an answer',
      rows: { answers: [{ query_id: 'k0', corpus_id: '', score: 1 }] },
      message:
        /^gold_qrels gives the row \{"query-id":"k0","corpus-id":"",.*at \["corpus-id"\]$/s,
    },
    {
      name: 'the query of a group',
      rows: { queries: [...manyQueries('k'), query('')] },
      message: /^silver_groups gives the row \{"query_id":"",.*at query_id$/s,
    },
  ],
  ({ name, rows, message }) =>
    test(`${name} with an empty id is refused, and the error names the View, the row and the column`, async () => {
      await using scratch = await scratchFolder();
      const {
        destination,
        groups,
        corpus,
        queriesView,
        qrels,
        options,
        paths,
      } = datasetIn(scratch.path);
      const builder = new DatasetBuilder({
        ...options,
        subsets: [
          new Subset({
            name: 'keyword',
            corpus,
            queries: queriesView('gold_keyword', 'k'),
            qrels,
            splits: bothRoles,
          }),
        ],
      });
      await load(
        destination,
        {
          documents: [document('d1')],
          queries: manyQueries('k'),
          answers: [],
          ...rows,
        },
        [groups, builder],
      );

      await assert.rejects(builder.build(paths), {
        name: 'TypeError',
        message,
      });
    }),
);

test.each(
  [
    { name: 'a kept query', reason: null },
    { name: 'a query left out', reason: 'spam' },
  ],
  ({ name, reason }) =>
    test(`${name} with an empty id is refused, and the error names the View, the row and the column`, async () => {
      await using scratch = await scratchFolder();
      const { destination, groups, corpus, options, paths } = datasetIn(
        scratch.path,
      );
      const queries = new View({
        into: destination,
        name: 'gold_keyword',
        description: 'The queries.',
        columns: {
          _id: 'The id.',
          text: 'The text.',
          at: 'The time.',
          reason: 'Why not.',
        },
        sql: "SELECT iif(_id = 'k-lost', '', _id) AS _id, text, at, reason FROM queries",
      });
      const builder = new DatasetBuilder({
        ...options,
        subsets: [
          new Subset({ name: 'keyword', corpus, queries, splits: bothRoles }),
        ],
      });
      await load(
        destination,
        {
          documents: [document('d1')],
          queries: [...manyQueries('k'), query('k-lost', { reason })],
          answers: [],
        },
        [groups, builder],
      );

      await assert.rejects(builder.build(paths), {
        name: 'TypeError',
        message: /^gold_keyword gives the row \{"_id":"",.*at _id$/s,
      });
    }),
);

test('a kept query that no split takes is counted as no_split', async () => {
  await using scratch = await scratchFolder();
  const { destination, groups, corpus, queriesView, options, paths } =
    datasetIn(scratch.path);
  const builder = new DatasetBuilder({
    ...options,
    subsets: [
      new Subset({
        name: 'keyword',
        corpus,
        queries: queriesView('gold_keyword', 'k'),
        splits: [new Split({ name: 'test', role: 'test' })],
      }),
    ],
  });
  await load(
    destination,
    {
      documents: [document('d1')],
      queries: [...manyQueries('k'), query('k-out', { reason: 'too short' })],
      answers: [],
    },
    [groups, builder],
  );

  const { lock } = await builder.build(paths);

  const held = lock.splits['keyword']?.['test'] ?? 0;
  assert.ok(held > 0);
  assert.ok(held < 12);
  assert.deepEqual(lock.funnel, {
    gold_keyword: { no_split: 12 - held, 'too short': 1 },
  });
});

test('a query that one of two subsets of a View takes is not counted as no_split', async () => {
  await using scratch = await scratchFolder();
  const { destination, groups, corpus, queriesView, options, paths } =
    datasetIn(scratch.path);
  const queries = queriesView('gold_keyword', 'k');
  const builder = new DatasetBuilder({
    ...options,
    subsets: [
      new Subset({
        name: 'tune',
        corpus,
        queries,
        splits: [new Split({ name: 'dev', role: 'dev' })],
      }),
      new Subset({
        name: 'confirm',
        corpus,
        queries,
        splits: [new Split({ name: 'test', role: 'test' })],
      }),
    ],
  });
  await load(
    destination,
    { documents: [document('d1')], queries: manyQueries('k'), answers: [] },
    [groups, builder],
  );

  const { lock } = await builder.build(paths);

  assert.deepEqual(lock.funnel, { gold_keyword: {} });
});

test('all and newest take the queries of the draft, a list takes them by its name, and closed takes none', async () => {
  await using scratch = await scratchFolder();
  const { destination, groups, corpus, queriesView, options, paths } =
    datasetIn(scratch.path);
  await load(
    destination,
    { documents: [document('d1')], queries: manyQueries('k'), answers: [] },
    [groups],
  );
  const answer = destination.reading();
  assert.ok(!('expired' in answer));
  using reading = answer;
  const today = reading.at.toString().slice(0, 10);
  const queries = queriesView('gold_keyword', 'k');
  const builder = new DatasetBuilder({
    ...options,
    subsets: [
      new Subset({
        name: 'keyword',
        corpus,
        queries,
        splits: [
          new Split({ name: 'every', role: 'test' }),
          new Split({ name: 'fresh', role: 'test', releases: 'newest' }),
          new Split({ name: 'named', role: 'test', releases: [today] }),
          new Split({ name: 'frozen', role: 'test', releases: 'closed' }),
        ],
      }),
    ],
  });
  await load(
    destination,
    { documents: [document('d1')], queries: manyQueries('k'), answers: [] },
    [groups, builder],
  );

  const { lock } = await builder.build(paths);

  const every = await readQueries(paths.output, 'keyword', 'every');
  assert.equal(lock.release, today);
  assert.ok(every.size > 0);
  assert.deepEqual(await readQueries(paths.output, 'keyword', 'fresh'), every);
  assert.deepEqual(await readQueries(paths.output, 'keyword', 'named'), every);
  assert.equal(lock.splits['keyword']?.['frozen'], 0);
});

test('a split that names a release the dataset does not have stops the build with InvalidDeclaration', async () => {
  await using scratch = await scratchFolder();
  const { destination, groups, corpus, queriesView, options, paths } =
    datasetIn(scratch.path);
  const builder = new DatasetBuilder({
    ...options,
    subsets: [
      new Subset({
        name: 'keyword',
        corpus,
        queries: queriesView('gold_keyword', 'k'),
        splits: [
          new Split({ name: 'test', role: 'test', releases: ['2020-01-01'] }),
        ],
      }),
    ],
  });
  await load(
    destination,
    { documents: [document('d1')], queries: manyQueries('k'), answers: [] },
    [groups, builder],
  );

  await assert.rejects(builder.build(paths), UnknownReleaseError);
});

test('the lock on the disk names the point, the views, and the rows and sha256 of each parquet file', async () => {
  await using scratch = await scratchFolder();
  const { destination, groups, corpus, queriesView, roles, options, paths } =
    datasetIn(scratch.path);
  const builder = new DatasetBuilder({
    ...options,
    subsets: [
      new Subset({
        name: 'keyword',
        corpus,
        queries: queriesView('gold_keyword', 'k'),
        splits: bothRoles,
      }),
    ],
  });
  const computed = new ComputedDataset({
    into: destination,
    name: 'silver_clean',
    description: 'A computed dataset of the warehouse.',
    from: [groups],
    compute: new CleanTexts((text) => ({ value: { clean: text } })),
  });
  await load(
    destination,
    {
      documents: [document('d1'), document('d2')],
      queries: manyQueries('k'),
      answers: [],
    },
    [groups, computed, builder],
  );

  const { lock } = await builder.build(paths);

  const stored = lockFile.parse(
    JSON.parse(await readFile(join(paths.output, 'release.lock.json'), 'utf8')),
  );
  assert.deepEqual(stored, Object.fromEntries(Object.entries(lock)));
  const answer = destination.reading();
  assert.ok(!('expired' in answer));
  using reading = answer;
  assert.equal(stored.asOf, reading.position);
  assert.deepEqual(Object.keys(stored.fingerprints).sort(), [
    'gold_corpus',
    'gold_keyword',
    'silver_groups',
  ]);
  assert.equal(stored.roles, roles.rule);
  assert.deepEqual(stored.checks, [
    { name: 'query-on-two-sides', severity: 'error', failing: 0 },
    { name: 'missing-or-doubled-row', severity: 'error', failing: 0 },
    { name: 'subset-with-no-query', severity: 'error', failing: 0 },
    { name: 'published-copy-changed', severity: 'error', failing: 0 },
    { name: 'near-duplicates-on-two-sides', severity: 'warn', failing: 0 },
    { name: 'group-holds-most-queries', severity: 'warn', failing: 0 },
  ]);
  const files = await hashFiles(paths.output);
  assert.deepEqual(
    Object.keys(stored.tables).sort(),
    Object.keys(files).filter((path) => path.endsWith('.parquet')),
  );
  assert.deepEqual(
    Object.entries(stored.tables).map(([path, { sha256 }]) => [path, sha256]),
    Object.keys(stored.tables).map((path) => [path, files[path]]),
  );
  assert.equal(stored.tables['corpus.parquet']?.rows, 2);
  assert.equal(
    stored.tables['queries/keyword/dev.parquet']?.rows,
    stored.splits['keyword']?.['dev'],
  );
});

test('two builds from one point give the same digest and the same bytes', async () => {
  await using scratch = await scratchFolder();
  const { destination, groups, corpus, queriesView, options, paths } =
    datasetIn(scratch.path);
  const subsets = [
    new Subset({
      name: 'keyword',
      corpus,
      queries: queriesView('gold_keyword', 'k'),
      splits: bothRoles,
    }),
  ];
  const builder = new DatasetBuilder({ ...options, subsets });
  await load(
    destination,
    {
      documents: [document('d2'), document('d1')],
      queries: manyQueries('k'),
      answers: [],
    },
    [groups, builder],
  );

  const { lock: one } = await builder.build(paths);
  const { lock: other } = await builder.build({
    ...paths,
    output: join(scratch.path, 'again'),
  });

  assert.equal(other.digest, one.digest);
  assert.deepEqual(
    await hashFiles(join(scratch.path, 'again')),
    await hashFiles(paths.output),
  );
});

test('a build after new rows replaces the folder and keeps the side of each old query', async () => {
  await using scratch = await scratchFolder();
  const { destination, groups, corpus, queriesView, options, paths } =
    datasetIn(scratch.path);
  const builder = new DatasetBuilder({
    ...options,
    subsets: [
      new Subset({
        name: 'keyword',
        corpus,
        queries: queriesView('gold_keyword', 'k'),
        splits: bothRoles,
      }),
    ],
  });
  const documents = [document('d1')];
  await load(
    destination,
    { documents, queries: manyQueries('k'), answers: [] },
    [groups, builder],
  );
  const { lock: before } = await builder.build(paths);
  const oldDev = await readQueries(paths.output, 'keyword', 'dev');
  const oldTest = await readQueries(paths.output, 'keyword', 'test');
  await writeFile(join(paths.output, 'stray.txt'), 'of the old folder');
  await load(
    destination,
    { documents, queries: manyQueries('k', 24), answers: [] },
    [groups, builder],
  );

  const { lock: after } = await builder.build(paths);

  const dev = await readQueries(paths.output, 'keyword', 'dev');
  const held = await readQueries(paths.output, 'keyword', 'test');
  assert.notEqual(after.digest, before.digest);
  assert.equal(dev.size + held.size, 24);
  assert.ok(new Set(oldDev.keys()).isSubsetOf(new Set(dev.keys())));
  assert.ok(new Set(oldTest.keys()).isSubsetOf(new Set(held.keys())));
  assert.ok(!(await readdir(paths.output)).includes('stray.txt'));
  assert.deepEqual(await readdir(join(scratch.path, 'output')), ['gold']);
});

test('a failure while writing leaves the old folder as it was and no draft beside it', async () => {
  await using scratch = await scratchFolder();
  const { destination, groups, corpus, queriesView, options, paths } =
    datasetIn(scratch.path);
  const queries = queriesView('gold_keyword', 'k');
  const good = new Subset({
    name: 'keyword',
    corpus,
    queries,
    splits: bothRoles,
  });
  // Longer than the 255 bytes that a file name may have, so the write of the
  // split after `dev` fails.
  const bad = new Subset({
    name: 'keyword',
    corpus,
    queries,
    splits: [
      new Split({ name: 'dev', role: 'dev' }),
      new Split({ name: 'x'.repeat(300), role: 'test' }),
    ],
  });
  const builder = new DatasetBuilder({ ...options, subsets: [good] });
  await load(
    destination,
    { documents: [document('d1')], queries: manyQueries('k'), answers: [] },
    [groups, builder],
  );
  await builder.build(paths);
  const before = await hashFiles(paths.output);

  await assert.rejects(
    new DatasetBuilder({ ...options, subsets: [bad] }).build(paths),
    (error) => inspect(error).includes('ENAMETOOLONG'),
  );

  assert.deepEqual(await hashFiles(paths.output), before);
  assert.deepEqual(await readdir(join(scratch.path, 'output')), ['gold']);
});

test('a missing releases folder and a record that is not one each stop the build', async () => {
  await using scratch = await scratchFolder();
  const { destination, groups, corpus, queriesView, options, paths } =
    datasetIn(scratch.path);
  const subsets = [
    new Subset({
      name: 'keyword',
      corpus,
      queries: queriesView('gold_keyword', 'k'),
      splits: bothRoles,
    }),
  ];
  const withRecord = join(scratch.path, 'uploaded');
  await mkdir(withRecord);
  await writeFile(join(withRecord, '2026-12-01.json'), '{}');
  const builder = new DatasetBuilder({ ...options, subsets });
  await load(
    destination,
    { documents: [document('d1')], queries: manyQueries('k'), answers: [] },
    [groups, builder],
  );

  await assert.rejects(
    builder.build({ ...paths, releases: join(scratch.path, 'nowhere') }),
    { code: 'ENOENT' },
  );
  await assert.rejects(builder.build({ ...paths, releases: withRecord }), {
    name: 'InvalidReleaseLock',
    message: /2026-12-01\.json is not the record of a release/,
  });
});

const cleanText = { clean: { type: 'text', description: 'A text.' } } as const;

class CleanTexts extends UniformRule<
  string,
  typeof cleanText,
  readonly ['query_id', 'group_key']
> {
  readonly key = { name: 'query_id', description: 'The query.' };
  readonly output = cleanText;
  readonly batch = 1;
  readonly concurrency = 1;
  readonly reads = ['query_id', 'group_key'] as const;
  readonly #clean: (text: string) => RuleResult<{ readonly clean: string }>;

  constructor(clean: (text: string) => RuleResult<{ readonly clean: string }>) {
    super();
    this.#clean = clean;
  }

  read(row: LoadedRow<'query_id' | 'group_key'>) {
    return { key: String(row.query_id), input: String(row.group_key) };
  }

  async madeBy() {
    return 'clean';
  }

  async compute(texts: readonly string[]) {
    return texts.map(this.#clean);
  }
}

class LoudTexts extends CleanTexts {
  override async madeBy() {
    return 'loud';
  }
}

function cleanQueriesView(destination: SQLiteDestination, name: string) {
  return new View({
    into: destination,
    name,
    description: 'The queries.',
    columns: {
      _id: 'The id.',
      text: 'The text.',
      at: 'The time.',
      reason: 'Why not.',
    },
    sql: `
      SELECT queries._id, silver_clean.clean AS text, at, reason
      FROM queries JOIN silver_clean ON silver_clean.query_id = queries._id
      WHERE silver_clean.status = 'computed'`,
  });
}

// A dataset whose queries are only those that the rule has computed.
function cleanedDatasetIn(
  path: string,
  clean: (text: string) => RuleResult<{ readonly clean: string }>,
) {
  const { destination, groups, corpus, options, paths } = datasetIn(path);
  const cleaned = new ComputedDataset({
    into: destination,
    name: 'silver_clean',
    description: 'The clean text of each query.',
    from: [groups],
    compute: new CleanTexts(clean),
  });
  const queries = cleanQueriesView(destination, 'gold_keyword');
  const builder = new DatasetBuilder({
    ...options,
    subsets: [
      new Subset({ name: 'keyword', corpus, queries, splits: bothRoles }),
    ],
  });
  return { destination, builder, derived: [groups, cleaned, builder], paths };
}

// Two datasets of one warehouse that share a corpus and the groups. Only the
// second reads what the rule makes.
function neighborsIn(path: string, rule: CleanTexts) {
  const {
    destination,
    groups,
    corpus,
    queriesView,
    qrels,
    roles,
    options,
    paths,
  } = datasetIn(path);
  const cleaned = new ComputedDataset({
    into: destination,
    name: 'silver_clean',
    description: 'The clean text of each query.',
    from: [groups],
    compute: rule,
  });
  const first = new DatasetBuilder({
    ...options,
    subsets: [
      new Subset({
        name: 'keyword',
        corpus,
        queries: queriesView('gold_keyword', 'k'),
        splits: bothRoles,
      }),
    ],
  });
  const second = new DatasetBuilder({
    name: 'neighbor',
    roles,
    repo: 'owner/neighbor',
    subsets: [
      new Subset({
        name: 'clean',
        corpus,
        queries: cleanQueriesView(destination, 'gold_clean'),
        qrels,
        splits: bothRoles,
      }),
    ],
  });
  return {
    destination,
    first,
    second,
    derived: [groups, cleaned, first, second],
    paths,
    neighborPaths: { ...paths, output: join(path, 'output', 'neighbor') },
  };
}

test('a View named roles keeps its fingerprint in the lock, beside the text of the roles', async () => {
  await using scratch = await scratchFolder();
  const { destination, groups, corpus, queriesView, roles, options, paths } =
    datasetIn(scratch.path);
  const builder = new DatasetBuilder({
    ...options,
    subsets: [
      new Subset({
        name: 'keyword',
        corpus,
        queries: queriesView('roles', 'k'),
        splits: bothRoles,
      }),
    ],
  });
  await load(
    destination,
    { documents: [document('d1')], queries: manyQueries('k'), answers: [] },
    [groups, builder],
  );

  const { lock } = await builder.build(paths);

  assert.match(String(lock.fingerprints['roles']), /^[0-9a-f]{64}$/);
  assert.equal(lock.roles, roles.rule);
});

const twelve: Rows = {
  documents: [document('d1')],
  queries: manyQueries('k'),
  answers: [],
};

const answered: Rows = {
  ...twelve,
  answers: twelve.queries.map(({ _id }) => ({
    query_id: _id,
    corpus_id: 'd1',
    score: 1,
  })),
};

test('a changed rule of a computed dataset that only a second dataset reads moves the fingerprints and the tables of the second, and not those of the first', async () => {
  await using scratch = await scratchFolder();
  const before = neighborsIn(
    scratch.path,
    new CleanTexts((text) => ({ value: { clean: text } })),
  );
  await load(before.destination, answered, before.derived);
  const { lock: first } = await before.first.build(before.paths);
  const { lock: second } = await before.second.build(before.neighborPaths);
  const after = neighborsIn(
    scratch.path,
    new LoudTexts((text) => ({ value: { clean: `${text}!` } })),
  );
  await load(after.destination, answered, after.derived);

  const { lock: firstAgain } = await after.first.build(after.paths);
  const { lock: secondAgain } = await after.second.build(after.neighborPaths);

  assert.deepEqual(firstAgain.fingerprints, first.fingerprints);
  assert.deepEqual(firstAgain.tables, first.tables);
  assert.notEqual(
    secondAgain.fingerprints['gold_clean'],
    second.fingerprints['gold_clean'],
  );
  assert.notDeepEqual(secondAgain.tables, second.tables);
});

test('a rule that failed on one input stops the build of the dataset that reads it, and not of its neighbor', async () => {
  await using scratch = await scratchFolder();
  const { destination, first, second, derived, paths, neighborPaths } =
    neighborsIn(
      scratch.path,
      new CleanTexts((text) =>
        text === 'group-k3'
          ? { error: 'The answer is not JSON.' }
          : { value: { clean: text } },
      ),
    );
  await load(destination, answered, derived);

  const { lock } = await first.build(paths);

  assert.equal(lock.tables['corpus.parquet']?.rows, 1);
  await assert.rejects(
    second.build(neighborPaths),
    /silver_clean is current, with 1 failed and 0 pending of 12 inputs/,
  );
});

test('the lock has a fingerprint of each corpus, queries, qrels and groups View, and of nothing that they read', async () => {
  await using scratch = await scratchFolder();
  const { destination, second, derived, neighborPaths } = neighborsIn(
    scratch.path,
    new CleanTexts((text) => ({ value: { clean: text } })),
  );
  await load(destination, answered, derived);

  const { lock } = await second.build(neighborPaths);

  assert.deepEqual(Object.keys(lock.fingerprints).sort(), [
    'gold_clean',
    'gold_corpus',
    'gold_qrels',
    'silver_groups',
  ]);
});

test('a changed SQL of a View moves its own fingerprint and the digest, also when it gives the same rows', async () => {
  await using scratch = await scratchFolder();
  const buildWith = async (prefix: string) => {
    const { destination, groups, corpus, queriesView, options, paths } =
      datasetIn(scratch.path);
    const builder = new DatasetBuilder({
      ...options,
      subsets: [
        new Subset({
          name: 'keyword',
          corpus,
          queries: queriesView('gold_keyword', prefix),
          splits: bothRoles,
        }),
      ],
    });
    await load(destination, twelve, [groups, builder]);
    const { lock } = await builder.build(paths);
    return lock;
  };
  const before = await buildWith('k');

  const after = await buildWith('k%');

  assert.deepEqual(after.tables, before.tables);
  const { gold_keyword: moved, ...others } = after.fingerprints;
  const { gold_keyword: old, ...othersBefore } = before.fingerprints;
  assert.notEqual(moved, old);
  assert.deepEqual(others, othersBefore);
  // Each run moves asOf, which alone would move the digest.
  assert.notEqual(
    new ReleaseLock({ ...after.toJSON(), asOf: before.asOf }).digest,
    before.digest,
  );
});

test('a build after a later run failed half-way is refused, and names the dataset below the View, its state and its counts', async () => {
  await using scratch = await scratchFolder();
  const { destination, builder, derived, paths } = cleanedDatasetIn(
    scratch.path,
    (text) => {
      if (text === 'group-l0') throw new Error('The model is down.');
      return { value: { clean: text } };
    },
  );
  await load(destination, twelve, derived);
  await assert.rejects(
    load(
      destination,
      { ...twelve, queries: [...twelve.queries, ...manyQueries('l', 1)] },
      derived,
    ),
    /The model is down/,
  );

  await assert.rejects(
    builder.build(paths),
    /silver_clean is failed, with 0 failed and 1 pending of 13 inputs.*run the pipeline to the end first/,
  );
});

test('a build after a first run that failed half-way is refused, and names the View that was skipped and the dataset that failed', async () => {
  await using scratch = await scratchFolder();
  let calls = 0;
  const { destination, builder, derived, paths } = cleanedDatasetIn(
    scratch.path,
    (text) => {
      calls += 1;
      if (calls > 5) throw new Error('The model is down.');
      return { value: { clean: text } };
    },
  );
  await assert.rejects(
    load(destination, twelve, derived),
    /^DerivedDatasetError: Derived dataset silver_clean failed: The model is down\.$/,
  );

  await assert.rejects(
    builder.build(paths),
    /gold_keyword is skipped, since silver_clean failed.*run the pipeline to the end first/,
  );

  assert.ok(!(await readdir(scratch.path)).includes('output'));
});

test('a build after a rule failed on one input is refused, and names the dataset, its state and its counts', async () => {
  await using scratch = await scratchFolder();
  const { destination, builder, derived, paths } = cleanedDatasetIn(
    scratch.path,
    (text) =>
      text === 'group-k3'
        ? { error: 'The answer is not JSON.' }
        : { value: { clean: text } },
  );
  await load(destination, twelve, derived);

  await assert.rejects(
    builder.build(paths),
    /silver_clean is current, with 1 failed and 0 pending of 12 inputs.*run the pipeline to the end first/s,
  );

  assert.ok(!(await readdir(scratch.path)).includes('output'));
});

test('a failed dataset whose relation is gone does not stop the build', async () => {
  await using scratch = await scratchFolder();
  const { destination, groups, corpus, queriesView, options, paths } =
    datasetIn(scratch.path);
  const builder = new DatasetBuilder({
    ...options,
    subsets: [
      new Subset({
        name: 'keyword',
        corpus,
        queries: queriesView('gold_keyword', 'k'),
        splits: bothRoles,
      }),
    ],
  });
  const dropped = new ComputedDataset({
    into: destination,
    name: 'silver_dropped',
    description: 'No longer declared.',
    from: [groups],
    compute: new CleanTexts(() => ({ error: 'Always.' })),
  });
  await load(destination, twelve, [groups, dropped, builder]);
  {
    using database = open(destination.path);
    database.exec('DROP VIEW silver_dropped');
  }

  const { lock } = await builder.build(paths);

  assert.equal(lock.tables['corpus.parquet']?.rows, 1);
});

test('a build from a warehouse with loaded tables whose derived datasets never ran is refused, and says so', async () => {
  await using scratch = await scratchFolder();
  const { destination, builder, paths } = cleanedDatasetIn(
    scratch.path,
    (text) => ({
      value: { clean: text },
    }),
  );
  await load(destination, twelve, []);

  await assert.rejects(
    builder.build(paths),
    /not complete: gold_corpus is missing; gold_keyword is missing; silver_groups is missing: run the pipeline to the end first/,
  );

  assert.ok(!(await readdir(scratch.path)).includes('output'));
});

test('a build from a complete View with no fingerprint is refused, and says to run the pipeline again', async () => {
  await using scratch = await scratchFolder();
  const { destination, builder, derived, paths } = cleanedDatasetIn(
    scratch.path,
    (text) => ({ value: { clean: text } }),
  );
  await load(destination, twelve, derived);
  {
    using database = open(destination.path);
    // A run leaves it out when the View gives no answer in time, or when an
    // older elt ran, and no run in this test can do either.
    database.exec(
      "UPDATE _elt_derived_lineage SET reads = NULL, fingerprint = NULL WHERE dataset = 'gold_keyword'",
    );
  }

  await assert.rejects(
    builder.build(paths),
    /^WarehouseNotReady: The warehouse has no fingerprint of gold_keyword: run the pipeline again\. If the same names come back, elt cannot trace them: /,
  );

  assert.ok(!(await readdir(scratch.path)).includes('output'));
});

test('a build over a dataset that elt could not trace names that dataset, and not the View above it', async () => {
  await using scratch = await scratchFolder();
  const { destination, builder, derived, paths } = cleanedDatasetIn(
    scratch.path,
    (text) => ({ value: { clean: text } }),
  );
  await load(destination, twelve, derived);
  {
    using database = open(destination.path);
    // An older elt leaves this state of a dataset that no pipeline declares
    // any more.
    database.exec(
      `UPDATE _elt_derived_lineage SET fingerprint = NULL;
       UPDATE _elt_derived_lineage SET reads = NULL WHERE dataset = 'silver_clean'`,
    );
  }

  await assert.rejects(
    builder.build(paths),
    /^WarehouseNotReady: The warehouse has no fingerprint of silver_clean: run the pipeline again\. If the same names come back, elt cannot trace them: .*, and for a computed dataset that keeps a row of an older rule since its input is gone: bring the input back or remove its row\.$/,
  );
});

test('a build over datasets that elt traced and gave no fingerprint, as in a circle, names each of them', async () => {
  await using scratch = await scratchFolder();
  const { destination, builder, derived, paths } = cleanedDatasetIn(
    scratch.path,
    (text) => ({ value: { clean: text } }),
  );
  await load(destination, twelve, derived);
  {
    using database = open(destination.path);
    database.exec(
      "UPDATE _elt_derived_lineage SET fingerprint = NULL WHERE dataset IN ('silver_clean', 'gold_keyword')",
    );
  }

  await assert.rejects(
    builder.build(paths),
    /^WarehouseNotReady: The warehouse has no fingerprint of gold_keyword, silver_clean: run the pipeline again\. /,
  );
});

test('a warehouse that no load has filled stops the build', async () => {
  await using scratch = await scratchFolder();
  const { corpus, queriesView, options, paths } = declareIn(
    scratch.path,
    new SQLiteDestination({ path: join(scratch.path, 'none') }),
  );
  const builder = new DatasetBuilder({
    ...options,
    subsets: [
      new Subset({
        name: 'keyword',
        corpus,
        queries: queriesView('gold_keyword', 'k'),
        splits: bothRoles,
      }),
    ],
  });

  await assert.rejects(builder.build(paths), /No load has committed/);
});

test('gold views of two warehouses are refused with InvalidDeclaration, which names two views and their files', async () => {
  await using scratch = await scratchFolder();
  const { destination, corpus, options } = datasetIn(scratch.path);
  const other = new SQLiteDestination({
    path: join(scratch.path, 'other.sqlite'),
  });
  const subset = new Subset({
    name: 'keyword',
    corpus,
    queries: declareIn(scratch.path, other).queriesView('gold_keyword', 'k'),
    splits: bothRoles,
  });

  assert.throws(
    () => new DatasetBuilder({ ...options, subsets: [subset] }),
    (error) => {
      assert.ok(error instanceof InvalidDeclaration);
      const { message } = error;
      assert.deepEqual(
        ['gold_corpus', destination.path, 'gold_keyword', other.path].filter(
          (words) => !message.includes(words),
        ),
        [],
      );
      return true;
    },
  );
});

test('groups that are a View of another warehouse are refused with InvalidDeclaration', async () => {
  await using scratch = await scratchFolder();
  const { corpus, queriesView, options } = datasetIn(scratch.path);
  const other = new SQLiteDestination({
    path: join(scratch.path, 'other.sqlite'),
  });
  const { groups } = declareIn(scratch.path, other);
  const subset = new Subset({
    name: 'keyword',
    corpus,
    queries: queriesView('gold_keyword', 'k'),
    splits: bothRoles,
  });

  assert.throws(
    () =>
      new DatasetBuilder({
        ...options,
        roles: new GroupRoles({ salt: 'other', devShare: 0.5, groups }),
        subsets: [subset],
      }),
    { name: TwoWarehousesError.name, message: /silver_groups/ },
  );
});

test('the views are each distinct View once, in the order of the subsets', async () => {
  await using scratch = await scratchFolder();
  const { corpus, queriesView, qrels, options } = datasetIn(scratch.path);
  const keyword = queriesView('gold_keyword', 'k');
  const similar = queriesView('gold_similar', 's');

  const builder = new DatasetBuilder({
    ...options,
    subsets: [
      new Subset({
        name: 'keyword',
        corpus,
        queries: keyword,
        splits: bothRoles,
      }),
      new Subset({
        name: 'similar',
        corpus,
        queries: similar,
        qrels,
        splits: bothRoles,
      }),
    ],
  });

  assert.deepEqual(
    builder.views.map(({ name }) => name),
    [
      'gold_corpus',
      'gold_keyword',
      'gold_similar',
      'gold_qrels',
      'silver_groups',
    ],
  );
});

test('an empty name is refused with InvalidDeclaration', async () => {
  await using scratch = await scratchFolder();
  const { corpus, queriesView, options } = datasetIn(scratch.path);
  const subset = new Subset({
    name: 'keyword',
    corpus,
    queries: queriesView('gold_keyword', 'k'),
    splits: bothRoles,
  });

  assert.throws(
    () => new DatasetBuilder({ ...options, subsets: [subset], name: ' ' }),
    InvalidDeclaration,
  );
});

test.each(
  ['a/b', '../a', '/a', 'a\\b', 'a b', '.', '..'].map((name) => ({ name })),
  ({ name }) =>
    test(`the name ${JSON.stringify(name)}, which is no folder of its own, is refused with InvalidDeclaration`, async () => {
      await using scratch = await scratchFolder();
      const { corpus, queriesView, options } = datasetIn(scratch.path);
      const subset = new Subset({
        name: 'keyword',
        corpus,
        queries: queriesView('gold_keyword', 'k'),
        splits: bothRoles,
      });

      assert.throws(
        () => new DatasetBuilder({ ...options, subsets: [subset], name }),
        InvalidDeclaration,
      );
    }),
);

test('no subset is refused with InvalidDeclaration', async () => {
  await using scratch = await scratchFolder();
  const { options } = datasetIn(scratch.path);

  assert.throws(
    () => new DatasetBuilder({ ...options, subsets: [] }),
    InvalidDeclaration,
  );
});

test('a repo with no owner is refused with InvalidDeclaration', async () => {
  await using scratch = await scratchFolder();
  const { corpus, queriesView, options } = datasetIn(scratch.path);
  const subset = new Subset({
    name: 'keyword',
    corpus,
    queries: queriesView('gold_keyword', 'k'),
    splits: bothRoles,
  });

  assert.throws(
    () => new DatasetBuilder({ ...options, subsets: [subset], repo: 'gold' }),
    InvalidDeclaration,
  );
});

test('a repo with two slashes is refused with InvalidDeclaration', async () => {
  await using scratch = await scratchFolder();
  const { corpus, queriesView, options } = datasetIn(scratch.path);
  const subset = new Subset({
    name: 'keyword',
    corpus,
    queries: queriesView('gold_keyword', 'k'),
    splits: bothRoles,
  });

  assert.throws(
    () =>
      new DatasetBuilder({
        ...options,
        subsets: [subset],
        repo: 'owner/gold/more',
      }),
    InvalidDeclaration,
  );
});

async function assertOutputRefused(
  outputIn: (paths: {
    warehouse: string;
    releases: string;
    prose: string;
  }) => string,
  refusal: typeof MissingPartError | typeof OutputFolderError,
  words: RegExp,
) {
  await using scratch = await scratchFolder();
  const { destination, corpus, queriesView, options } = datasetIn(scratch.path);
  const subset = new Subset({
    name: 'keyword',
    corpus,
    queries: queriesView('gold_keyword', 'k'),
    splits: bothRoles,
  });
  const builder = new DatasetBuilder({ ...options, subsets: [subset] });
  // Neither is there, so a build that reads before it refuses fails with ENOENT.
  const releases = join(scratch.path, 'records', 'releases');
  const prose = join(scratch.path, 'cards', 'card.md');

  await assert.rejects(
    builder.build({
      output: outputIn({ warehouse: destination.path, releases, prose }),
      releases,
      card: { prose },
    }),
    { name: refusal.name, message: words },
  );
}

test('an empty output is refused with InvalidDeclaration', async () => {
  await assertOutputRefused(
    () => '',
    MissingPartError,
    /needs an output folder/,
  );
});

test('a blank output is refused with InvalidDeclaration', async () => {
  await assertOutputRefused(
    () => '  ',
    MissingPartError,
    /needs an output folder/,
  );
});

test('an output that is the working directory is refused with InvalidDeclaration', async () => {
  await assertOutputRefused(
    () => '.',
    OutputFolderError,
    /is or holds the working directory/,
  );
});

test('an output that holds the working directory is refused with InvalidDeclaration', async () => {
  await assertOutputRefused(
    () => '..',
    OutputFolderError,
    /is or holds the working directory/,
  );
});

test('an output that holds the warehouse is refused with InvalidDeclaration', async () => {
  await assertOutputRefused(
    ({ warehouse }) => dirname(warehouse),
    OutputFolderError,
    /is or holds its warehouse/,
  );
});

test('an output that is the releases folder is refused with InvalidDeclaration', async () => {
  await assertOutputRefused(
    ({ releases }) => `${releases}/`,
    OutputFolderError,
    /is or holds its releases folder/,
  );
});

test('an output that holds the releases folder is refused with InvalidDeclaration', async () => {
  await assertOutputRefused(
    ({ releases }) => dirname(releases),
    OutputFolderError,
    /is or holds its releases folder/,
  );
});

test('an output that is the prose file is refused with InvalidDeclaration', async () => {
  await assertOutputRefused(
    ({ prose }) => prose,
    OutputFolderError,
    /is or holds its prose file/,
  );
});

test('an output that holds the prose file is refused with InvalidDeclaration', async () => {
  await assertOutputRefused(
    ({ prose }) => dirname(prose),
    OutputFolderError,
    /is or holds its prose file/,
  );
});

test('an output beside the releases folder whose name starts with the same letters is accepted', async () => {
  await using scratch = await scratchFolder();
  const { destination, groups, corpus, queriesView, options, paths } =
    datasetIn(scratch.path);
  const output = join(scratch.path, 'rel');
  const builder = new DatasetBuilder({
    ...options,
    subsets: [
      new Subset({
        name: 'keyword',
        corpus,
        queries: queriesView('gold_keyword', 'k'),
        splits: bothRoles,
      }),
    ],
  });
  await load(destination, twelve, [groups, builder]);

  await builder.build({ ...paths, output });

  assert.ok((await readdir(output)).includes('release.lock.json'));
});

test('two subsets of one name are refused with InvalidDeclaration', async () => {
  await using scratch = await scratchFolder();
  const { corpus, queriesView, options } = datasetIn(scratch.path);
  const subset = new Subset({
    name: 'keyword',
    corpus,
    queries: queriesView('gold_keyword', 'k'),
    splits: bothRoles,
  });

  assert.throws(
    () => new DatasetBuilder({ ...options, subsets: [subset, subset] }),
    InvalidDeclaration,
  );
});

test('a subset publishes a column for each of its features, and a subset without features publishes only the fields of a query', async () => {
  await using scratch = await scratchFolder();
  const { destination, groups, corpus, queriesView, options, paths } =
    datasetIn(scratch.path);
  const withFeatures = new View({
    into: destination,
    name: 'gold_keyword',
    description: 'The queries.',
    columns: {
      _id: 'The id.',
      text: 'The text.',
      at: 'The time.',
      reason: 'Why not.',
      automated: 'Whether no person asked.',
      project: 'The project.',
    },
    sql: `
      SELECT _id, text, at, reason,
        CASE _id WHEN 'k0' THEN NULL WHEN 'k1' THEN 0 ELSE 1 END AS automated,
        CASE _id WHEN 'k1' THEN NULL ELSE 'project of ' || _id END AS project
      FROM queries WHERE _id LIKE 'k%'`,
  });
  const builder = new DatasetBuilder({
    ...options,
    subsets: [
      new Subset({
        name: 'keyword',
        corpus,
        queries: withFeatures,
        features: { project: 'string', automated: 'bool' },
        splits: bothRoles,
      }),
      new Subset({
        name: 'similar',
        corpus,
        queries: queriesView('gold_similar', 's'),
        splits: bothRoles,
      }),
    ],
  });
  await load(
    destination,
    {
      documents: [document('d1')],
      queries: [...manyQueries('k'), ...manyQueries('s')],
      answers: [],
    },
    [groups, builder],
  );

  const { lock } = await builder.build(paths);

  const keyword = await readSides(paths.output, 'keyword');
  const similar = await readSides(paths.output, 'similar');
  const fields = publishedRows('k', lock.release);
  assert.deepEqual(Object.keys(keyword.published['k2'] ?? {}), [
    'text',
    'at',
    'release',
    'group',
    'project',
    'automated',
  ]);
  // MtebLayout gives a row without its null fields.
  assert.deepEqual(keyword.published, {
    ...Object.fromEntries(
      Object.entries(fields).map(([id, row]) => [
        id,
        { ...row, project: `project of ${id}`, automated: true },
      ]),
    ),
    k0: { ...fields['k0'], project: 'project of k0' },
    k1: { ...fields['k1'], automated: false },
  });
  assert.deepEqual(similar.published, publishedRows('s', lock.release));
});

test('a feature can be named kept, and the build publishes it and leaves out no query for it', async () => {
  await using scratch = await scratchFolder();
  const { destination, groups, corpus, options, paths } = datasetIn(
    scratch.path,
  );
  const queries = new View({
    into: destination,
    name: 'gold_keyword',
    description: 'The queries.',
    columns: {
      _id: 'The id.',
      text: 'The text.',
      at: 'The time.',
      reason: 'Why not.',
      kept: 'Whether the customer kept the answer.',
    },
    sql: "SELECT _id, text, at, reason, _id <> 'k0' AS kept FROM queries",
  });
  const builder = new DatasetBuilder({
    ...options,
    subsets: [
      new Subset({
        name: 'keyword',
        corpus,
        queries,
        features: { kept: 'bool' },
        splits: bothRoles,
      }),
    ],
  });
  await load(
    destination,
    { documents: [document('d1')], queries: manyQueries('k'), answers: [] },
    [groups, builder],
  );

  const { lock } = await builder.build(paths);

  const { published } = await readSides(paths.output, 'keyword');
  assert.deepEqual(
    published,
    Object.fromEntries(
      Object.entries(publishedRows('k', lock.release)).map(([id, row]) => [
        id,
        { ...row, kept: id !== 'k0' },
      ]),
    ),
  );
});

test('two subsets that share a corpus publish its features once, as typed columns of one file that the lock names with them', async () => {
  await using scratch = await scratchFolder();
  const { destination, groups, queriesView, options, paths } = datasetIn(
    scratch.path,
  );
  const tickets = new Corpus({
    view: ticketsView(destination),
    features: { filed: 'string', proven: 'bool' },
  });
  const builder = new DatasetBuilder({
    ...options,
    subsets: [
      new Subset({
        name: 'keyword',
        corpus: tickets,
        queries: queriesView('gold_keyword', 'k'),
        splits: bothRoles,
      }),
      new Subset({
        name: 'similar',
        corpus: tickets,
        queries: queriesView('gold_similar', 's'),
        splits: bothRoles,
      }),
    ],
  });
  await load(
    destination,
    {
      documents: [document('d1'), document('d2'), document('d3')],
      queries: [...manyQueries('k'), ...manyQueries('s')],
      answers: [],
    },
    [groups, builder],
  );

  const { lock } = await builder.build(paths);

  const keyword = await readDocuments(paths.output, 'keyword');
  assert.deepEqual(Object.keys(keyword['d1'] ?? {}), [
    'title',
    'text',
    'filed',
    'proven',
  ]);
  // MtebLayout gives a row without its null fields.
  assert.deepEqual(keyword, {
    d1: {
      title: 'Title d1',
      text: 'The text of d1',
      filed: 'filed text of d1',
      proven: false,
    },
    d2: { title: 'Title d2', text: 'The text of d2', proven: true },
    d3: {
      title: 'Title d3',
      text: 'The text of d3',
      filed: 'filed text of d3',
    },
  });
  assert.deepEqual(await readDocuments(paths.output, 'similar'), keyword);
  const declared = {
    features: {},
    documentFeatures: { filed: 'string', proven: 'bool' },
    answers: false,
  };
  assert.deepEqual(lock.subsets, { keyword: declared, similar: declared });
  assert.deepEqual(
    Object.keys(await hashFiles(paths.output)),
    ['README.md', 'release.lock.json', ...Object.keys(lock.tables)].sort(),
  );
  assert.deepEqual(
    Object.keys(lock.tables).filter((path) => path.startsWith('corpus')),
    ['corpus.parquet'],
  );
});

test('a corpus without features publishes the title and the text alone, whatever else its View gives', async () => {
  await using scratch = await scratchFolder();
  const { destination, groups, queriesView, options, paths } = datasetIn(
    scratch.path,
  );
  const builder = new DatasetBuilder({
    ...options,
    subsets: [
      new Subset({
        name: 'keyword',
        corpus: new Corpus({ view: ticketsView(destination) }),
        queries: queriesView('gold_keyword', 'k'),
        splits: bothRoles,
      }),
    ],
  });
  await load(
    destination,
    { documents: [document('d1')], queries: manyQueries('k'), answers: [] },
    [groups, builder],
  );

  await builder.build(paths);

  assert.deepEqual(await readDocuments(paths.output, 'keyword'), {
    d1: { title: 'Title d1', text: 'The text of d1' },
  });
});

test('a corpus feature that its View has no column for is refused with one line that names the dataset, the View and the column, and nothing is written', async () => {
  await using scratch = await scratchFolder();
  const { destination, groups, queriesView, options, paths } = datasetIn(
    scratch.path,
  );
  const builder = new DatasetBuilder({
    ...options,
    subsets: [
      new Subset({
        name: 'keyword',
        corpus: new Corpus({
          view: ticketsView(destination),
          features: { filed: 'string', closed: 'bool' },
        }),
        queries: queriesView('gold_keyword', 'k'),
        splits: bothRoles,
      }),
    ],
  });
  await load(
    destination,
    { documents: [document('d1')], queries: manyQueries('k'), answers: [] },
    [groups, builder],
  );

  await assert.rejects(builder.build(paths), {
    name: MissingColumnsError.name,
    message:
      'Dataset gold declares features that the view gold_tickets has no column for: closed.',
  });

  await assert.rejects(readdir(paths.output), { code: 'ENOENT' });
});

test('a query feature that its View has no column for is refused with one line that names the dataset, the View and the column, and the old output stays', async () => {
  await using scratch = await scratchFolder();
  const { destination, groups, corpus, queriesView, options, paths } =
    datasetIn(scratch.path);
  const builder = new DatasetBuilder({
    ...options,
    subsets: [
      new Subset({
        name: 'keyword',
        corpus,
        queries: queriesView('gold_keyword', 'k'),
        features: { project: 'string' },
        splits: bothRoles,
      }),
    ],
  });
  await load(
    destination,
    { documents: [document('d1')], queries: manyQueries('k'), answers: [] },
    [groups, builder],
  );
  const before = await writeOldOutput(paths.output);

  await assert.rejects(builder.build(paths), {
    name: MissingColumnsError.name,
    message:
      'Dataset gold declares features that the view gold_keyword has no column for: project.',
  });

  assert.deepEqual(await hashFiles(paths.output), before);
});

test.each(
  [
    {
      view: 'corpus',
      columns: ['_id', 'text'],
      sql: 'SELECT _id, text FROM documents',
      missing: 'title',
    },
    {
      view: 'queries',
      columns: ['_id', 'text'],
      sql: 'SELECT _id, text FROM queries',
      missing: 'at, reason',
    },
    {
      view: 'qrels',
      columns: ['query-id', 'corpus-id'],
      sql: 'SELECT query_id AS "query-id", corpus_id AS "corpus-id" FROM answers',
      missing: 'score',
    },
    {
      view: 'groups',
      columns: ['query_id'],
      sql: 'SELECT _id AS query_id FROM queries',
      missing: 'group_key',
    },
  ],
  ({ view, columns, sql, missing }) =>
    test(`a ${view} View without a column that a build reads is refused with one line that names the dataset, the View and the column, and the old output stays`, async () => {
      await using scratch = await scratchFolder();
      const {
        destination,
        groups,
        corpus,
        queriesView,
        qrels,
        options,
        paths,
      } = datasetIn(scratch.path);
      const narrow = new View({
        into: destination,
        name: 'gold_narrow',
        description: 'A View that lacks a column.',
        columns: Object.fromEntries(columns.map((name) => [name, 'A column.'])),
        sql,
      });
      const builder = new DatasetBuilder({
        ...options,
        roles: new GroupRoles({
          salt: 'builder-test',
          devShare: 0.5,
          groups: view === 'groups' ? narrow : groups,
        }),
        subsets: [
          new Subset({
            name: 'keyword',
            corpus: view === 'corpus' ? new Corpus({ view: narrow }) : corpus,
            queries:
              view === 'queries' ? narrow : queriesView('gold_keyword', 'k'),
            qrels: view === 'qrels' ? narrow : qrels,
            splits: bothRoles,
          }),
        ],
      });
      await load(
        destination,
        { documents: [document('d1')], queries: manyQueries('k'), answers: [] },
        view === 'groups' ? [narrow, builder] : [groups, builder],
      );
      const before = await writeOldOutput(paths.output);

      await assert.rejects(builder.build(paths), {
        name: MissingColumnsError.name,
        message: `Dataset gold reads columns that the view gold_narrow does not have: ${missing}.`,
      });

      assert.deepEqual(await hashFiles(paths.output), before);
    }),
);

test('a corpus View that spells its columns in another case than a build does is read, and each feature is published as it is declared', async () => {
  await using scratch = await scratchFolder();
  const { destination, groups, queriesView, options, paths } = datasetIn(
    scratch.path,
  );
  const upper = new View({
    into: destination,
    name: 'gold_upper',
    description: 'The documents.',
    columns: {
      _ID: 'The id.',
      TITLE: 'The title.',
      TEXT: 'The text.',
      Filed: 'The text on the day of the filing.',
      author: 'Who filed it.',
    },
    sql: "SELECT _id AS _ID, title AS TITLE, text AS TEXT, 'filed ' || _id AS Filed, 'ann' AS author FROM documents",
  });
  const builder = new DatasetBuilder({
    ...options,
    subsets: [
      new Subset({
        name: 'keyword',
        corpus: new Corpus({
          view: upper,
          features: { filed: 'string', Author: 'string' },
        }),
        queries: queriesView('gold_keyword', 'k'),
        splits: bothRoles,
      }),
    ],
  });
  await load(
    destination,
    { documents: [document('d1')], queries: manyQueries('k'), answers: [] },
    [groups, builder],
  );

  await builder.build(paths);

  assert.deepEqual(await readDocuments(paths.output, 'keyword'), {
    d1: {
      title: 'Title d1',
      text: 'The text of d1',
      filed: 'filed d1',
      Author: 'ann',
    },
  });
});

test('a corpus feature named __proto__ is refused with one line that names the dataset, the View and the column', async () => {
  await using scratch = await scratchFolder();
  const { destination, queriesView, options } = datasetIn(scratch.path);
  const subset = new Subset({
    name: 'keyword',
    corpus: new Corpus({
      view: ticketsView(destination),
      features: { ['__proto__']: 'string' },
    }),
    queries: queriesView('gold_keyword', 'k'),
    splits: bothRoles,
  });

  assert.throws(() => new DatasetBuilder({ ...options, subsets: [subset] }), {
    name: DeclaredNameError.name,
    message:
      'Dataset gold: the corpus gold_tickets has the feature __proto__, a name that the object of a row cannot hold.',
  });
});

test.each(
  ['_id', 'id', 'title', 'text', 'Title'].map((name) => ({ name })),
  ({ name }) =>
    test(`a corpus feature named ${name} is refused with one line that names the dataset, the View and the column`, async () => {
      await using scratch = await scratchFolder();
      const { destination, queriesView, options } = datasetIn(scratch.path);
      const subset = new Subset({
        name: 'keyword',
        corpus: new Corpus({
          view: ticketsView(destination),
          features: { [name]: 'string' },
        }),
        queries: queriesView('gold_keyword', 'k'),
        splits: bothRoles,
      });

      assert.throws(
        () => new DatasetBuilder({ ...options, subsets: [subset] }),
        {
          name: DeclaredNameError.name,
          message: `Dataset gold: the corpus gold_tickets has the feature ${name}, but a build gives the column ${name.toLowerCase()} its own meaning.`,
        },
      );
    }),
);

test.each<{ how: string; other: Features; column: string }>(
  [
    { how: 'none', other: {}, column: 'proven' },
    {
      how: 'one more',
      other: { filed: 'string', proven: 'bool' },
      column: 'filed',
    },
    { how: 'another type', other: { proven: 'string' }, column: 'proven' },
  ],
  ({ how, other, column }) =>
    test(`two corpora over one View, of which the second has ${how} of the features, are refused with one line that names the dataset, the View and the column`, async () => {
      await using scratch = await scratchFolder();
      const { destination, queriesView, options } = datasetIn(scratch.path);
      const view = ticketsView(destination);
      const keyword = new Subset({
        name: 'keyword',
        corpus: new Corpus({ view, features: { proven: 'bool' } }),
        queries: queriesView('gold_keyword', 'k'),
        splits: bothRoles,
      });
      const similar = new Subset({
        name: 'similar',
        corpus: new Corpus({ view, features: other }),
        queries: queriesView('gold_similar', 's'),
        splits: bothRoles,
      });

      assert.throws(
        () => new DatasetBuilder({ ...options, subsets: [keyword, similar] }),
        {
          name: TwoCorporaError.name,
          message: `Dataset gold has two corpora over the view gold_tickets that differ on the feature ${column}: declare one Corpus, and give it to each subset.`,
        },
      );
    }),
);

test('two corpora over one View that give the same features in another order are refused with one line that names the dataset, the View and the first column that moved', async () => {
  await using scratch = await scratchFolder();
  const { destination, queriesView, options } = datasetIn(scratch.path);
  const view = ticketsView(destination);
  const keyword = new Subset({
    name: 'keyword',
    corpus: new Corpus({ view, features: { filed: 'string', proven: 'bool' } }),
    queries: queriesView('gold_keyword', 'k'),
    splits: bothRoles,
  });
  const similar = new Subset({
    name: 'similar',
    corpus: new Corpus({ view, features: { proven: 'bool', filed: 'string' } }),
    queries: queriesView('gold_similar', 's'),
    splits: bothRoles,
  });

  assert.throws(
    () => new DatasetBuilder({ ...options, subsets: [keyword, similar] }),
    {
      name: TwoCorporaError.name,
      message:
        'Dataset gold has two corpora over the view gold_tickets that differ on the feature proven: declare one Corpus, and give it to each subset.',
    },
  );
});

test('a bool feature with a value other than 0, 1 or NULL is refused, and the error names the View', async () => {
  await using scratch = await scratchFolder();
  const { destination, groups, corpus, options, paths } = datasetIn(
    scratch.path,
  );
  const queries = new View({
    into: destination,
    name: 'gold_keyword',
    description: 'The queries.',
    columns: {
      _id: 'The id.',
      text: 'The text.',
      at: 'The time.',
      reason: 'Why not.',
      automated: 'Whether no person asked.',
    },
    sql: 'SELECT _id, text, at, reason, 2 AS automated FROM queries',
  });
  const builder = new DatasetBuilder({
    ...options,
    subsets: [
      new Subset({
        name: 'keyword',
        corpus,
        queries,
        features: { automated: 'bool' },
        splits: bothRoles,
      }),
    ],
  });
  await load(
    destination,
    { documents: [document('d1')], queries: manyQueries('k'), answers: [] },
    [groups, builder],
  );

  await assert.rejects(builder.build(paths), {
    name: 'TypeError',
    message: /^gold_keyword gives the row .*features\.automated/s,
  });
});
