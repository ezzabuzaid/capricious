import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

import {
  Connection,
  Copy,
  type DeclaredDataset,
  IterableSource,
  Pipeline,
} from '@eltjs/elt';
import {
  SQLiteDestination,
  SQLiteSyncHistory,
  type SQLiteTable,
  View,
  warehouse,
} from '@eltjs/elt-sqlite';
import { test } from '@testrig/parameterized';
import { SemaphoreSlim } from '@zukhruf/async';
import { TemporaryFiles } from '@zukhruf/fs';
import { open } from '@zukhruf/sqlite-open';

import {
  Corpus,
  DatasetBuilder,
  GroupRoles,
  InvalidDeclaration,
  LinkedGroups,
  MissingPartError,
  ReleaseLock,
  Split,
  Subset,
} from '../index.ts';

type Link = readonly [query: unknown, key: unknown];

const scratchFolder = () =>
  new TemporaryFiles().directory('linked-groups-', {
    files: { 'card.md': '# Linked\n', 'releases/.gitkeep': '' },
  });

function warehouseIn(path: string, file = 'warehouse.sqlite') {
  const into = new SQLiteDestination({ path: join(path, file) });
  using database = open(into.path);
  warehouse.apply(database, { rows: 'keep' });
  return into;
}

/** The view of the links that `refresh` gives under its name. */
function linksView(into: SQLiteDestination, name: string) {
  return new View({
    into,
    name,
    description: 'The links of each question.',
    columns: { query_id: 'The question.', group_key: 'What it is from.' },
    sql: `SELECT value ->> 0 AS query_id, value ->> 1 AS group_key
      FROM given, json_each(given.links) WHERE given.view = '${name}'`,
  });
}

// One bronze row holds the links of a view, so a refresh can take one away.
// A fix goes to each copy of these steps (docs/copied-code.md).
async function refresh(
  into: SQLiteDestination,
  links: Readonly<Record<string, readonly Link[]>>,
  derived: readonly DeclaredDataset<SQLiteTable>[],
) {
  const text = { type: 'string', description: 'A text.' } as const;
  const source = new IterableSource({
    identity: 'linked-groups-test',
    streams: {
      given: {
        description: 'The links of each view, as JSON.',
        jsonSchema: {
          type: 'object',
          description: 'The links of a view.',
          properties: { view: text, links: text },
          required: ['view', 'links'],
        },
        primaryKey: ['view'],
        snapshot: () =>
          Object.entries(links).map(([view, rows]) => ({
            view,
            links: JSON.stringify(rows),
          })),
      },
    },
  });
  await new Pipeline({
    clock: globalThis,
    history: new SQLiteSyncHistory(),
    connections: [
      new Connection({
        name: 'linked-groups-test',
        source,
        destination: into,
        steps: [
          new Copy(source.streams.given, into.table('given'), {
            id: 'given',
            syncMode: 'incremental',
            destinationSyncMode: 'append_dedup',
          }),
        ],
      }),
    ],
    derived,
    admission: new SemaphoreSlim(1),
  }).run();
}

function readGroups({ into, name }: View): Record<string, unknown> {
  using database = open(into.path, { readOnly: true });
  return Object.fromEntries(
    database
      .prepare(`SELECT query_id, group_key FROM "${name}"`)
      .all()
      .map(({ query_id, group_key }) => [String(query_id), group_key] as const),
  );
}

/** The group of each question, from one refresh of the views of `links`. */
async function group(links: Readonly<Record<string, readonly Link[]>>) {
  await using scratch = await scratchFolder();
  const into = warehouseIn(scratch.path);
  const [first, ...rest] = Object.keys(links).map((name) =>
    linksView(into, name),
  );
  assert.ok(first);
  const linked = new LinkedGroups({
    name: 'silver_question',
    description: 'Questions that share an article.',
    from: [first, ...rest],
  });
  await refresh(into, links, [first, ...rest, linked]);
  return readGroups(linked.groups);
}

/** A dataset whose groups are the linked groups of `silver_articles`. */
async function linkedDataset(
  into: SQLiteDestination,
  links: readonly Link[],
): Promise<DatasetBuilder> {
  const articles = linksView(into, 'silver_articles');
  const linked = new LinkedGroups({
    name: 'silver_question',
    description: 'Questions that share an article.',
    from: [articles],
  });
  const builder = new DatasetBuilder({
    name: 'linked',
    roles: new GroupRoles({
      salt: 'linked',
      devShare: 0.5,
      groups: linked.groups,
    }),
    subsets: [
      new Subset({
        name: 'asked',
        corpus: new Corpus({
          view: new View({
            into,
            name: 'gold_corpus',
            description: 'The documents.',
            columns: { _id: 'The id.', title: 'The title.', text: 'The text.' },
            sql: "SELECT 'd1' AS _id, NULL AS title, 'The article' AS text FROM given",
          }),
        }),
        queries: new View({
          into,
          name: 'gold_queries',
          description: 'The questions.',
          columns: {
            _id: 'The id.',
            text: 'The text.',
            at: 'The time.',
            reason: 'Why not.',
          },
          sql: `SELECT DISTINCT query_id AS _id, 'words of ' || query_id AS text,
            '2026-12-01T10:00:00.000Z' AS at, NULL AS reason FROM silver_articles`,
        }),
        splits: [
          new Split({ name: 'dev', role: 'dev' }),
          new Split({ name: 'test', role: 'test' }),
        ],
      }),
    ],
    repo: 'example/linked',
  });
  await refresh(into, { silver_articles: links }, [articles, linked, builder]);
  return builder;
}

function buildIn(builder: DatasetBuilder, path: string, output = 'output') {
  return builder.build({
    output: join(path, output),
    releases: join(path, 'releases'),
    card: { prose: join(path, 'card.md') },
  });
}

test('questions in a chain of articles are one group, and a question apart is its own', async () => {
  assert.deepEqual(
    await group({
      silver_articles: [
        ['q1', 'a'],
        ['q2', 'a'],
        ['q2', 'b'],
        ['q3', 'b'],
        ['q3', 'b'],
        ['q4', 'c'],
      ],
    }),
    { q1: 'q1', q2: 'q1', q3: 'q1', q4: 'q4' },
  );
});

test('a question in two views joins the groups of both', async () => {
  assert.deepEqual(
    await group({
      silver_articles: [
        ['q1', 'a'],
        ['q2', 'a'],
      ],
      silver_customers: [
        ['q2', 'ann'],
        ['q3', 'ann'],
      ],
    }),
    { q1: 'q1', q2: 'q1', q3: 'q1' },
  );
});

test('one key in two views joins nothing', async () => {
  assert.deepEqual(
    await group({
      silver_articles: [['q1', '12']],
      silver_tickets: [['q2', '12']],
    }),
    { q1: 'q1', q2: 'q2' },
  );
});

test('a NULL key links nothing, and a question that has one beside a real key follows the key', async () => {
  assert.deepEqual(
    await group({
      silver_articles: [
        ['q1', null],
        ['q2', null],
        ['q3', null],
        ['q3', 'a'],
        ['q4', 'a'],
      ],
    }),
    { q1: 'q1', q2: 'q2', q3: 'q3', q4: 'q3' },
  );
});

test('views with no row give no group', async () => {
  assert.deepEqual(await group({ silver_articles: [] }), {});
});

test.each<{ readonly name: string; readonly row: Link; readonly says: string }>(
  [
    {
      name: 'an empty key',
      row: ['q2', ''],
      says: '{"query_id":"q2","group_key":""}',
    },
    {
      name: 'a number as a key',
      row: ['q2', 7],
      says: '{"query_id":"q2","group_key":7}',
    },
    {
      name: 'a NULL query id',
      row: [null, 'a'],
      says: '{"query_id":null,"group_key":"a"}',
    },
    {
      name: 'an empty query id',
      row: ['', 'a'],
      says: '{"query_id":"","group_key":"a"}',
    },
    {
      name: 'a number as a query id',
      row: [7, 'a'],
      says: '{"query_id":7,"group_key":"a"}',
    },
  ],
  ({ name, row, says }) =>
    test(`${name} stops the refresh, which names the view and the row`, async () => {
      await assert.rejects(
        group({ silver_articles: [['q1', 'a']], silver_tickets: [row] }),
        (error) => {
          assert.ok(Error.isError(error));
          assert.ok(
            error.message.includes(`silver_tickets gives the row ${says}`),
            error.message,
          );
          return true;
        },
      );
    }),
);

test('a blob as a key stops the refresh, also one that SQLite reads as a JSON null', async () => {
  await using scratch = await scratchFolder();
  const into = warehouseIn(scratch.path);
  const articles = new View({
    into,
    name: 'silver_articles',
    description: 'The links of each question.',
    columns: { query_id: 'The question.', group_key: 'What it is from.' },
    sql: "SELECT 'q1' AS query_id, x'00' AS group_key",
  });
  const linked = new LinkedGroups({
    name: 'silver_question',
    description: 'Questions that share an article.',
    from: [articles],
  });

  await assert.rejects(
    refresh(into, {}, [articles, linked]),
    /silver_articles gives the row \{"query_id":"q1","group_key":\{"blob":"00"\}\}/,
  );
});

test('the key of a group is its shortest and then smallest query id, and no file of the draft has a link key', async () => {
  await using scratch = await scratchFolder();
  const builder = await linkedDataset(warehouseIn(scratch.path), [
    ['10000', 'https://desk.example/reset'],
    ['9', 'https://desk.example/reset'],
    ['8', 'https://desk.example/plan'],
  ]);

  await buildIn(builder, scratch.path);

  assert.deepEqual(readGroups(builder.roles.groups), {
    '10000': '9',
    '9': '9',
    '8': '8',
  });
  const entries = await readdir(join(scratch.path, 'output'), {
    recursive: true,
    withFileTypes: true,
  });
  const files = await Promise.all(
    entries
      .filter((entry) => entry.isFile())
      .map((entry) => readFile(join(entry.parentPath, entry.name), 'latin1')),
  );
  assert.ok(files.some((file) => file.includes('words of 10000')));
  assert.ok(files.every((file) => !file.includes('desk.example')));
});

test('of two ids of one length, the key of a group is the smaller by code unit', async () => {
  assert.deepEqual(
    await group({
      silver_articles: [
        ['a', 'one'],
        ['B', 'one'],
      ],
    }),
    { a: 'B', B: 'B' },
  );
});

test('a chain and a hub of 20,000 questions are one group each', async () => {
  const chain = Array.from({ length: 20_000 }, (_, index): readonly Link[] => [
    [`c${index}`, `article ${index}`],
    [`c${index}`, `article ${index + 1}`],
  ]).flat();
  const hub = Array.from({ length: 20_000 }, (_, index): Link => [
    `h${index}`,
    'the home page',
  ]);

  const groups = await group({ silver_articles: chain, silver_pages: hub });

  assert.equal(Object.keys(groups).length, 40_000);
  assert.deepEqual(new Set(Object.values(groups)), new Set(['c0', 'h0']));
});

test('a removed link splits the group at the next refresh', async () => {
  await using scratch = await scratchFolder();
  const into = warehouseIn(scratch.path);
  const articles = linksView(into, 'silver_articles');
  const linked = new LinkedGroups({
    name: 'silver_question',
    description: 'Questions that share an article.',
    from: [articles],
  });
  const links: readonly Link[] = [
    ['q1', 'a'],
    ['q2', 'b'],
    ['q2', 'a'],
  ];
  await refresh(into, { silver_articles: links }, [articles, linked]);
  const before = readGroups(linked.groups);

  await refresh(into, { silver_articles: links.slice(0, 2) }, [
    articles,
    linked,
  ]);

  assert.deepEqual(before, { q1: 'q1', q2: 'q1' });
  assert.deepEqual(readGroups(linked.groups), { q1: 'q1', q2: 'q2' });
});

test('the rows of a view in another order give the same digest', async () => {
  await using scratch = await scratchFolder();
  const links: readonly Link[] = [
    ['q1', 'a'],
    ['q2', 'a'],
    ['q2', 'b'],
    ['q3', 'b'],
    ['q4', null],
    ['q5', 'c'],
  ];
  const sorted = await linkedDataset(
    warehouseIn(scratch.path, 'sorted.sqlite'),
    links,
  );
  const shuffled = await linkedDataset(
    warehouseIn(scratch.path, 'shuffled.sqlite'),
    [5, 2, 0, 4, 3, 1].flatMap((index) => links.slice(index, index + 1)),
  );

  const { lock: one } = await buildIn(sorted, scratch.path, 'sorted');
  const { lock: other } = await buildIn(shuffled, scratch.path, 'shuffled');

  // Each run moves asOf, which alone would move the digest.
  assert.equal(
    new ReleaseLock({ ...other.toJSON(), asOf: one.asOf }).digest,
    one.digest,
  );
});

test('linked groups can link the groups of other linked groups', async () => {
  await using scratch = await scratchFolder();
  const into = warehouseIn(scratch.path);
  const articles = linksView(into, 'silver_articles');
  const customers = linksView(into, 'silver_customers');
  const shared = { description: 'Questions that belong together.' };
  const byArticle = new LinkedGroups({
    ...shared,
    name: 'silver_article',
    from: [articles],
  });
  const both = new LinkedGroups({
    ...shared,
    name: 'silver_question',
    from: [byArticle.groups, customers],
  });

  await refresh(
    into,
    {
      silver_articles: [
        ['q2', 'a'],
        ['q3', 'a'],
      ],
      silver_customers: [
        ['q1', 'ann'],
        ['q3', 'ann'],
      ],
    },
    [both, byArticle, articles, customers],
  );

  assert.deepEqual(readGroups(both.groups), { q1: 'q1', q2: 'q1', q3: 'q1' });
});

test('linked groups take one view or more of one warehouse, and nothing else', async () => {
  await using scratch = await scratchFolder();
  const articles = linksView(warehouseIn(scratch.path), 'silver_articles');
  const elsewhere = linksView(
    warehouseIn(scratch.path, 'other.sqlite'),
    'silver_tickets',
  );
  const shared = {
    name: 'silver_question',
    description: 'Questions that share an article.',
  };
  const linked = new LinkedGroups({ ...shared, from: [articles] });

  assert.deepEqual(
    linked.members.map(({ name }) => name),
    [
      'silver_question_links',
      'silver_question_components',
      'silver_question_groups',
    ],
  );
  assert.throws(
    // @ts-expect-error linked groups have at least one view
    () => new LinkedGroups({ ...shared, from: [] }),
    {
      name: MissingPartError.name,
      message:
        'The linked groups silver_question need at least one view in from.',
    },
  );
  assert.throws(
    // @ts-expect-error the name of a view is no view
    () => new LinkedGroups({ ...shared, from: ['silver_articles'] }),
    InvalidDeclaration,
  );
  assert.throws(
    () => new LinkedGroups({ ...shared, from: [articles, elsewhere] }),
    /two warehouses: silver_articles is in .*, and silver_tickets is in /,
  );
});
