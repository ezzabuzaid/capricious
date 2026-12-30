import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { SQLiteDestination, View } from '@eltjs/elt-sqlite';
import { DirFileSystem, TemporaryFiles } from '@zukhruf/fs';
import { Command } from '@zukhruf/process';
import z from 'zod';

import {
  type Document,
  MtebLayout,
  type RowFormat,
} from '@capricious/collections';

import { FrozenDeclarationError, GroupRoles, ReleaseLock } from './index.ts';
import { lockFile } from './release/release-lock.ts';
import type {
  Declaration,
  LockFile,
  Outcome,
  QueryRow,
  SubsetRows,
} from './testing/build-declaration.ts';

const outcomeFile = z.union([
  z.strictObject({ locks: z.array(lockFile) }),
  z.strictObject({
    error: z.strictObject({
      name: z.string(),
      message: z.string(),
      failures: z.array(
        z.strictObject({ check: z.string(), rows: z.array(z.string()) }),
      ),
    }),
  }),
]);

async function run(
  path: string,
  declaration: Declaration,
  outputs: readonly string[] = [join(path, 'output')],
): Promise<Outcome> {
  const { exitCode, stdout, output } = await new Command(
    process.execPath,
    [
      '--conditions=@capricious/source',
      '--no-warnings',
      join(import.meta.dirname, 'testing/build-declaration.ts'),
      JSON.stringify({ path, outputs, declaration }),
    ],
    {
      env: {
        ...process.env,
        NODE_TEST_CONTEXT: undefined,
        HF_HUB_OFFLINE: '1',
        HF_HUB_CACHE: join(path, 'cache'),
      },
      clock: globalThis,
    },
  ).run();
  assert.equal(exitCode, 0, output);
  return outcomeFile.parse(JSON.parse(stdout));
}

async function build(path: string, declaration: Declaration) {
  const outcome = await run(path, declaration);
  assert.ok('locks' in outcome, JSON.stringify(outcome));
  const [lock] = outcome.locks;
  assert.ok(lock);
  return lock;
}

async function fail(path: string, declaration: Declaration) {
  const outcome = await run(path, declaration);
  assert.ok('error' in outcome, 'The build is not refused.');
  return outcome.error;
}

function scratchFolder() {
  return new TemporaryFiles().directory('frozen-releases-', {
    files: { 'card.md': '# Gold\n', 'releases/.gitkeep': '' },
  });
}

// What an upload leaves: the folder in the cache of `hf`, and the record.
async function freeze(path: string, lock: LockFile) {
  const commit = hash('sha1', JSON.stringify(lock));
  const folder = join(path, 'cache/datasets--owner--gold/snapshots', commit);
  await mkdir(dirname(folder), { recursive: true });
  await rename(join(path, 'output'), folder);
  const record = join(path, 'releases', `${lock.release}.json`);
  await writeFile(record, JSON.stringify({ commit, lock }));
  return { release: lock.release, commit, folder, record };
}

const everyField: RowFormat<Readonly<Record<string, unknown>>> = {
  fields: [],
  parse: (fields) => ({ ...fields }),
  stringify: (query) => query,
};

async function readSplit(folder: string, subset: string, split: string) {
  const { queries } = await new MtebLayout({
    subset,
    split,
    queries: everyField,
  }).readTopics(new DirFileSystem(folder));
  return Object.fromEntries(queries);
}

async function readAnswered(folder: string, subset: string, split: string) {
  const { qrels, corpus } = await new MtebLayout({ subset, split }).read(
    new DirFileSystem(folder),
  );
  return {
    corpus,
    answers: Object.fromEntries(
      [...qrels.queries].map((id) => [id, [...qrels.case(id).expected.keys()]]),
    ),
  };
}

type Row = Readonly<Record<string, unknown>>;
// Copied from dataset-builder.test.ts, with readDocuments. A fix goes to both (docs/copied-code.md).
const everyColumn: RowFormat<Document & { readonly row: Row }> = {
  fields: [],
  parse: (row) => ({ title: undefined, text: '', row }),
  stringify: ({ row }) => row,
};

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

function snapshot(folder: string): Promise<string> {
  return new DirFileSystem(folder).snapshot();
}

// The side of each group follows from the salt `checks-test`.
const salt = 'checks-test';
const devGroup = 'group-2';
const otherDevGroup = 'group-4';
const testGroup = 'group-0';

const bothRoles = [
  { name: 'dev', role: 'dev', releases: 'all' },
  { name: 'test', role: 'test', releases: 'all' },
] as const;

function query(id: string, group: string, changes: Partial<QueryRow> = {}) {
  return {
    id,
    group,
    text: `${id} alone`,
    at: '2026-12-01T10:00:00.000Z',
    reason: null,
    ...changes,
  };
}

const q1 = query('q1', devGroup);
const q2 = query('q2', testGroup);

function keyword(
  queries: readonly QueryRow[],
  splits: SubsetRows['splits'] = bothRoles,
): Declaration {
  return {
    salt,
    documents: { d1: 'The first' },
    subsets: { keyword: { queries, splits } },
  };
}

function answered(
  queries: readonly QueryRow[],
  answers: NonNullable<SubsetRows['answers']>,
  documents: Declaration['documents'],
): Declaration {
  return {
    salt,
    documents,
    subsets: { duplicates: { queries, answers, splits: bothRoles } },
  };
}

test('a frozen query keeps its text, time, release, side and group whatever the View says of it now, and a new query has the name of the draft', async () => {
  await using scratch = await scratchFolder();
  const q3 = query('q3', devGroup);
  const { release, folder } = await freeze(
    scratch.path,
    await build(scratch.path, keyword([q1, q2, q3])),
  );
  const frozenDev = await readSplit(folder, 'keyword', 'dev');
  const frozenTest = await readSplit(folder, 'keyword', 'test');

  const lock = await build(
    scratch.path,
    keyword([
      query('q1', 'group-9', { text: 'changed', at: '2026-12-09T00:00:00Z' }),
      query('q2', testGroup, { reason: 'too short' }),
      query('q4', otherDevGroup),
    ]),
  );

  const output = join(scratch.path, 'output');
  assert.notEqual(lock.release, release);
  assert.deepEqual(await readSplit(output, 'keyword', 'dev'), {
    ...frozenDev,
    q4: {
      text: 'q4 alone',
      at: '2026-12-01T10:00:00.000Z',
      release: lock.release,
      role: 'dev',
      group: otherDevGroup,
    },
  });
  assert.deepEqual(Object.keys(frozenDev), ['q1', 'q3']);
  assert.deepEqual(await readSplit(output, 'keyword', 'test'), frozenTest);
  assert.deepEqual(lock.funnel, { gold_keyword_queries: {} });
});

test('the drafts on the day of a frozen release are .2 and then .3, and a query keeps its first release', async () => {
  await using scratch = await scratchFolder();
  const first = await freeze(
    scratch.path,
    await build(scratch.path, keyword([q1, q2])),
  );
  const second = await freeze(
    scratch.path,
    await build(scratch.path, keyword([q1, q2, query('q3', devGroup)])),
  );

  const third = await build(
    scratch.path,
    keyword([query('q4', otherDevGroup)]),
  );

  assert.equal(second.release, `${first.release}.2`);
  assert.equal(third.release, `${first.release}.3`);
  const dev = await readSplit(join(scratch.path, 'output'), 'keyword', 'dev');
  assert.deepEqual(
    Object.entries(dev).map(([id, { release }]) => [id, release]),
    [
      ['q1', first.release],
      ['q3', second.release],
      ['q4', third.release],
    ],
  );
});

test('the lock of a first release follows none, and each later one follows the newest frozen release', async () => {
  await using scratch = await scratchFolder();
  const first = await build(scratch.path, keyword([q1, q2]));
  await freeze(scratch.path, first);
  const second = await build(scratch.path, keyword([q1, q2]));
  await freeze(scratch.path, second);

  const third = await build(scratch.path, keyword([q1, q2]));

  assert.deepEqual(
    [first.previous, second.previous, third.previous],
    [null, first.digest, second.digest],
  );
});

test('a new query takes the side of the frozen query of its group, although its salt hashes the group to the other side', async () => {
  await using scratch = await scratchFolder();
  await freeze(scratch.path, await build(scratch.path, keyword([q1, q2])));
  const groups = new View({
    into: new SQLiteDestination({ path: join(scratch.path, 'unused') }),
    name: 'unused',
    description: 'Not read.',
    columns: { query_id: 'A query.' },
    sql: 'SELECT 1 AS query_id',
  });
  const otherSalt = 'salt-0';
  const hashed = new GroupRoles({
    salt: otherSalt,
    devShare: 0.5,
    groups,
  }).assignRole(devGroup);
  assert.equal(hashed, 'test');

  await build(scratch.path, {
    ...keyword([query('q3', devGroup)]),
    salt: otherSalt,
  });

  const output = join(scratch.path, 'output');
  assert.deepEqual(Object.keys(await readSplit(output, 'keyword', 'dev')), [
    'q1',
    'q3',
  ]);
  assert.deepEqual(Object.keys(await readSplit(output, 'keyword', 'test')), [
    'q2',
  ]);
});

test('a new query takes the side of a frozen query that is in its group under a new key', async () => {
  await using scratch = await scratchFolder();
  await freeze(scratch.path, await build(scratch.path, keyword([q1, q2])));

  await build(
    scratch.path,
    keyword([query('q2', otherDevGroup), query('q3', otherDevGroup)]),
  );

  const held = await readSplit(join(scratch.path, 'output'), 'keyword', 'test');
  assert.deepEqual(Object.keys(held), ['q2', 'q3']);
  assert.equal(held['q2']?.['group'], testGroup);
  assert.equal(held['q3']?.['group'], otherDevGroup);
});

test('a frozen query that moved to another group gives no side to the group that has its old key', async () => {
  await using scratch = await scratchFolder();
  await freeze(scratch.path, await build(scratch.path, keyword([q1, q2])));

  await build(
    scratch.path,
    keyword([
      query('q1', testGroup),
      query('q2', otherDevGroup),
      query('q3', testGroup),
    ]),
  );

  const output = join(scratch.path, 'output');
  assert.deepEqual(Object.keys(await readSplit(output, 'keyword', 'dev')), [
    'q1',
    'q3',
  ]);
  assert.deepEqual(Object.keys(await readSplit(output, 'keyword', 'test')), [
    'q2',
  ]);
});

test('the frozen queries of one group that left the views still count as most of the subset', async () => {
  await using scratch = await scratchFolder();
  const frozen = ['q1', 'q3', 'q4'].map((id) => query(id, devGroup));
  await freeze(
    scratch.path,
    await build(scratch.path, keyword([...frozen, q2])),
  );

  const { checks } = await build(
    scratch.path,
    keyword([query('q5', otherDevGroup)]),
  );

  assert.deepEqual(
    checks.find(({ name }) => name === 'group-holds-most-queries'),
    { name: 'group-holds-most-queries', severity: 'warn', failing: 1 },
  );
});

test('a new query whose group holds a frozen dev query and a frozen test query is refused', async () => {
  await using scratch = await scratchFolder();
  await freeze(scratch.path, await build(scratch.path, keyword([q1, q2])));

  const { failures } = await fail(
    scratch.path,
    keyword([
      query('q1', 'joined'),
      query('q2', 'joined'),
      query('q3', 'joined'),
    ]),
  );

  assert.deepEqual(failures, [
    {
      check: 'query-on-two-sides',
      rows: [
        'The query q3 of gold_keyword_queries is in dev and in test: its group joined is in dev with the frozen query q1, and its group joined is in test with the frozen query q2.',
      ],
    },
  ]);
});

test('a new link between a frozen dev query and a frozen test query is refused, and the message names the group and both', async () => {
  await using scratch = await scratchFolder();
  // The salt puts the group q3 in dev and the group q4 in test.
  const frozen = [query('q3', 'unread'), query('q4', 'unread')];
  const apart = [
    ['q3', 'reset'],
    ['q4', 'plan'],
  ] as const;
  await freeze(
    scratch.path,
    await build(scratch.path, { ...keyword(frozen), links: apart }),
  );

  const { failures } = await fail(scratch.path, {
    ...keyword([...frozen, query('q5', 'unread')]),
    links: [...apart, ['q5', 'reset'], ['q5', 'plan']],
  });

  assert.deepEqual(failures, [
    {
      check: 'query-on-two-sides',
      rows: [
        'The query q5 of gold_keyword_queries is in dev and in test: its group q3 is in dev with the frozen query q3, and its group q3 is in test with the frozen query q4.',
      ],
    },
  ]);
});

test('a group that holds most queries under its new key is a warning, although its frozen queries have the old key', async () => {
  await using scratch = await scratchFolder();
  const countWarnings = ({ checks }: LockFile) =>
    checks.find(({ name }) => name === 'group-holds-most-queries')?.failing;
  const frozen = ['q5', 'q6', 'q7', 'q8'].map((id) => query(id, 'unread'));
  const links = [
    ['q5', 'reset'],
    ['q6', 'reset'],
    ['q7', null],
    ['q8', null],
  ] as const;
  const first = await build(scratch.path, { ...keyword(frozen), links });
  await freeze(scratch.path, first);

  const next = await build(scratch.path, {
    ...keyword([...frozen, query('q3', 'unread')]),
    links: [...links, ['q3', 'reset']],
  });

  assert.equal(countWarnings(first), 0);
  assert.equal(countWarnings(next), 1);
});

test('a frozen query that another subset takes keeps its side there', async () => {
  await using scratch = await scratchFolder();
  await freeze(scratch.path, await build(scratch.path, keyword([q1, q2])));
  const { subsets, ...rest } = keyword([q2]);

  const lock = await build(scratch.path, {
    ...rest,
    subsets: {
      ...subsets,
      similar: { queries: [query('q1', testGroup), q2], splits: bothRoles },
    },
  });

  const output = join(scratch.path, 'output');
  assert.deepEqual(Object.keys(await readSplit(output, 'similar', 'dev')), [
    'q1',
  ]);
  assert.deepEqual(lock.splits['similar'], { dev: 1, test: 1 });
});

test('closed, newest and the name of a frozen release each take their queries, and an unknown name is refused', async () => {
  await using scratch = await scratchFolder();
  const { release } = await freeze(
    scratch.path,
    await build(scratch.path, keyword([q1, q2])),
  );
  const queries = [q1, q2, query('q3', devGroup)];
  const splitsNaming = (name: string) =>
    [
      { name: 'every', role: 'dev', releases: 'all' },
      { name: 'frozen', role: 'dev', releases: 'closed' },
      { name: 'fresh', role: 'dev', releases: 'newest' },
      { name: 'named', role: 'dev', releases: [name] },
    ] as const;

  await build(scratch.path, keyword(queries, splitsNaming(release)));
  const unknown = await fail(
    scratch.path,
    keyword(queries, splitsNaming('2020-01-01')),
  );

  const output = join(scratch.path, 'output');
  const taken = async (split: string) =>
    Object.keys(await readSplit(output, 'keyword', split));
  assert.deepEqual(await taken('every'), ['q1', 'q3']);
  assert.deepEqual(await taken('frozen'), ['q1']);
  assert.deepEqual(await taken('fresh'), ['q3']);
  assert.deepEqual(await taken('named'), ['q1']);
  assert.match(
    unknown.message,
    /Split named names 2020-01-01, and the dataset has only /,
  );
});

test('the splits of a frozen release are those of its card', async () => {
  await using scratch = await scratchFolder();
  const splits = [
    { name: 'tune', role: 'dev', releases: 'all' },
    { name: 'confirm', role: 'test', releases: 'all' },
  ] as const;
  await freeze(
    scratch.path,
    await build(scratch.path, keyword([q1, q2], splits)),
  );

  const lock = await build(scratch.path, keyword([]));

  const output = join(scratch.path, 'output');
  assert.deepEqual(lock.splits, { keyword: { dev: 1, test: 1 } });
  assert.deepEqual(Object.keys(await readSplit(output, 'keyword', 'dev')), [
    'q1',
  ]);
});

// Freezes one declaration, and asserts that the build of the next one is
// refused for it and leaves the output as it was.
async function assertDeclarationRefused(
  frozen: Declaration,
  next: Declaration,
  words: readonly RegExp[],
) {
  await using scratch = await scratchFolder();
  const { release } = await freeze(
    scratch.path,
    await build(scratch.path, frozen),
  );
  await build(scratch.path, frozen);
  const output = join(scratch.path, 'output');
  const before = await snapshot(output);

  const { name, message } = await fail(scratch.path, next);

  assert.equal(name, FrozenDeclarationError.name, message);
  assert.ok(message.includes(release), message);
  for (const word of words) assert.match(message, word);
  assert.equal(await snapshot(output), before);
}

test('a frozen subset that is no longer declared is refused with InvalidDeclaration, and the old output stays', async () => {
  const { subsets, ...rest } = keyword([q1, q2]);

  await assertDeclarationRefused(
    {
      ...rest,
      subsets: {
        ...subsets,
        old: { queries: [query('q9', devGroup)], splits: bothRoles },
      },
    },
    { ...rest, subsets },
    [/subset old\b/],
  );
});

test('a frozen subset that has another name now is refused with InvalidDeclaration, and the old output stays', async () => {
  const rows = { queries: [q1, q2], splits: bothRoles };
  const documents = { d1: 'The first' };

  await assertDeclarationRefused(
    { salt, documents, subsets: { keyword: rows } },
    { salt, documents, subsets: { search: rows } },
    [/subset keyword\b/],
  );
});

test('answers for a subset that is frozen without them are refused with InvalidDeclaration, and the old output stays', async () => {
  const rows = { queries: [q1, q2], splits: bothRoles };
  const documents = { d1: 'The first' };

  await assertDeclarationRefused(
    { salt, documents, subsets: { keyword: rows } },
    {
      salt,
      documents,
      subsets: {
        keyword: {
          ...rows,
          answers: [
            ['q1', 'd1'],
            ['q2', 'd1'],
          ],
        },
      },
    },
    [/subset keyword\b/, /without answers/],
  );
});

test('a subset that is frozen with answers and has none now is refused with InvalidDeclaration, and the old output stays', async () => {
  const rows = { queries: [q1, q2], splits: bothRoles };
  const documents = { d1: 'The first' };

  await assertDeclarationRefused(
    {
      salt,
      documents,
      subsets: {
        keyword: {
          ...rows,
          answers: [
            ['q1', 'd1'],
            ['q2', 'd1'],
          ],
        },
      },
    },
    { salt, documents, subsets: { keyword: rows } },
    [/subset keyword\b/, /with answers/],
  );
});

function withProject(
  type: 'string' | 'bool',
  project: string | number | null,
): Declaration {
  const features = { project };
  return {
    salt,
    documents: { d1: 'The first' },
    subsets: {
      keyword: {
        queries: [
          query('q1', devGroup, { features }),
          query('q2', testGroup, { features }),
        ],
        features: { project: type },
        splits: bothRoles,
      },
    },
  };
}

test('a frozen feature with values that has another type now is refused with InvalidDeclaration, and the old output stays', async () => {
  await assertDeclarationRefused(
    withProject('string', 'zukhruf'),
    withProject('bool', 1),
    [/subset keyword\b/, /feature project\b/, /\bstring\b/, /\bbool\b/],
  );
});

test('a frozen feature with only nulls that has another type now is refused with InvalidDeclaration, and the old output stays', async () => {
  await assertDeclarationRefused(
    withProject('string', null),
    withProject('bool', 1),
    [/subset keyword\b/, /feature project\b/, /\bstring\b/, /\bbool\b/],
  );
});

test('a feature that is no longer declared is left out of the next release', async () => {
  await using scratch = await scratchFolder();
  await freeze(
    scratch.path,
    await build(scratch.path, withProject('string', 'zukhruf')),
  );

  await build(scratch.path, keyword([q1, q2]));

  const dev = await readSplit(join(scratch.path, 'output'), 'keyword', 'dev');
  assert.deepEqual(Object.keys(dev), ['q1']);
  assert.ok(dev['q1']);
  assert.ok(!('project' in dev['q1']));
});

test('a new subset beside a frozen one builds, and the frozen queries stay as they were', async () => {
  await using scratch = await scratchFolder();
  const { folder } = await freeze(
    scratch.path,
    await build(scratch.path, keyword([q1, q2])),
  );
  const { subsets, ...rest } = keyword([q1, q2]);

  const lock = await build(scratch.path, {
    ...rest,
    subsets: {
      ...subsets,
      similar: { queries: [query('q3', devGroup)], splits: bothRoles },
    },
  });

  assert.deepEqual(lock.splits, {
    keyword: { dev: 1, test: 1 },
    similar: { dev: 1, test: 0 },
  });
  assert.deepEqual(
    await readSplit(join(scratch.path, 'output'), 'keyword', 'dev'),
    await readSplit(folder, 'keyword', 'dev'),
  );
});

test('a frozen query keeps its answers, and a removed document that one names stays in the corpus', async () => {
  await using scratch = await scratchFolder();
  await freeze(
    scratch.path,
    await build(
      scratch.path,
      answered(
        [q1, q2],
        [
          ['q1', 'd1'],
          ['q1', 'd2'],
          ['q2', 'd2'],
        ],
        { d1: 'The first', d2: 'The second', d3: 'The third' },
      ),
    ),
  );

  await build(
    scratch.path,
    answered(
      [q1, query('q4', devGroup)],
      [
        ['q1', 'd4'],
        ['q4', 'd4'],
        ['q2', 'd4'],
      ],
      { d2: 'The second, changed', d4: 'The fourth' },
    ),
  );

  const output = join(scratch.path, 'output');
  const dev = await readAnswered(output, 'duplicates', 'dev');
  const held = await readAnswered(output, 'duplicates', 'test');
  assert.deepEqual(dev.answers, { q1: ['d1', 'd2'], q4: ['d4'] });
  assert.deepEqual(held.answers, { q2: ['d2'] });
  assert.equal(dev.corpus.size, 3);
  assert.deepEqual(await dev.corpus.get('d1'), {
    title: undefined,
    text: 'The first',
  });
  assert.equal((await dev.corpus.get('d2'))?.text, 'The second, changed');
});

// Each query of the tickets has the answer that the next release deletes or keeps.
function tickets(
  documents: Declaration['documents'],
  corpus?: Declaration['corpus'],
): Declaration {
  return {
    ...answered(
      [q1, q2],
      [
        ['q1', 'd1'],
        ['q2', 'd2'],
      ],
      documents,
    ),
    corpus,
  };
}

const ticketFeatures = { filed: 'string', proven: 'bool' } as const;

test('a document that was answered and is then deleted from the source stays in the next draft with every declared column', async () => {
  await using scratch = await scratchFolder();
  await freeze(
    scratch.path,
    await build(
      scratch.path,
      tickets(
        { d1: 'The first', d2: 'The second', d3: 'The third' },
        {
          features: ticketFeatures,
          values: {
            d1: { filed: 'The first, as filed', proven: 1 },
            d2: { filed: null, proven: 0 },
            d3: { filed: 'The third, as filed', proven: 1 },
          },
        },
      ),
    ),
  );

  await build(
    scratch.path,
    tickets(
      { d3: 'The third, changed' },
      {
        features: ticketFeatures,
        values: { d3: { filed: 'The third', proven: 0 } },
      },
    ),
  );

  // MtebLayout gives a row without its null fields.
  assert.deepEqual(
    await readDocuments(join(scratch.path, 'output'), 'duplicates'),
    {
      d1: { text: 'The first', filed: 'The first, as filed', proven: true },
      d2: { text: 'The second', proven: false },
      d3: { text: 'The third, changed', filed: 'The third', proven: false },
    },
  );
});

test('a deleted document of a release that lacks a new column has no value for it, and a document of the View has the value of the View', async () => {
  await using scratch = await scratchFolder();
  await freeze(
    scratch.path,
    await build(scratch.path, tickets({ d1: 'The first', d2: 'The second' })),
  );

  await build(
    scratch.path,
    tickets(
      { d2: 'The second' },
      {
        features: ticketFeatures,
        values: { d2: { filed: 'The second, as filed', proven: 1 } },
      },
    ),
  );

  assert.deepEqual(
    await readDocuments(join(scratch.path, 'output'), 'duplicates'),
    {
      d1: { text: 'The first' },
      d2: { text: 'The second', filed: 'The second, as filed', proven: true },
    },
  );
});

test('a corpus feature that is no longer declared is left out of the next release, also of a deleted document', async () => {
  await using scratch = await scratchFolder();
  const values = { d1: { filed: 'As filed' }, d2: { filed: 'As filed' } };
  await freeze(
    scratch.path,
    await build(
      scratch.path,
      tickets(
        { d1: 'The first', d2: 'The second' },
        { features: { filed: 'string' }, values },
      ),
    ),
  );

  await build(scratch.path, tickets({ d2: 'The second' }));

  assert.deepEqual(
    await readDocuments(join(scratch.path, 'output'), 'duplicates'),
    { d1: { text: 'The first' }, d2: { text: 'The second' } },
  );
});

test('a frozen corpus feature that has another type now is refused with InvalidDeclaration, and the old output stays', async () => {
  const documents = { d1: 'The first', d2: 'The second' };

  await assertDeclarationRefused(
    tickets(documents, {
      features: { proven: 'string' },
      values: { d1: { proven: 'yes' } },
    }),
    tickets(documents, {
      features: { proven: 'bool' },
      values: { d1: { proven: 1 } },
    }),
    [
      /corpus of its subset duplicates\b/,
      /feature proven\b/,
      /\bstring\b/,
      /\bbool\b/,
    ],
  );
});

const newestSplits = [
  { name: 'dev', role: 'dev', releases: 'newest' },
  { name: 'test', role: 'test', releases: 'newest' },
] as const;

const newestRow = {
  documents: { d1: 'The first, changed', d2: 'The second, changed' },
  values: {
    d1: { filed: 'The first, as filed', proven: 1 },
    d2: { filed: 'The second, as filed', proven: 0 },
  },
};
const newestRows = {
  d1: {
    text: 'The first, changed',
    filed: 'The first, as filed',
    proven: true,
  },
  d2: {
    text: 'The second, changed',
    filed: 'The second, as filed',
    proven: false,
  },
};

test('a deleted document has the row of the newest release that holds it, in the same bytes for each order of the subsets that share the corpus', async () => {
  const q3 = query('q3', devGroup);
  const q4 = query('q4', testGroup);
  const oldQueries = [q1, q2];
  const newQueries = [q1, q2, q3, q4];
  // The first release alone answers a query of `fresh` with d1 and d2.
  const fresh = (queries: readonly QueryRow[]): SubsetRows => ({
    queries,
    answers: [
      ['q1', 'd2'],
      ['q2', 'd1'],
      ['q3', 'd3'],
      ['q4', 'd3'],
    ].flatMap(([id = '', document = '']) =>
      queries.some((row) => row.id === id) ? [[id, document] as const] : [],
    ),
    splits: newestSplits,
  });
  const steady: SubsetRows = {
    queries: oldQueries,
    answers: [
      ['q1', 'd1'],
      ['q2', 'd2'],
    ],
    splits: bothRoles,
  };
  const draftCorpus = async (
    order: (queries: readonly QueryRow[]) => Declaration['subsets'],
  ) => {
    await using scratch = await scratchFolder();
    await freeze(
      scratch.path,
      await build(scratch.path, {
        salt,
        documents: { d1: 'The first', d2: 'The second' },
        subsets: order(oldQueries),
      }),
    );
    await freeze(
      scratch.path,
      await build(scratch.path, {
        salt,
        documents: { ...newestRow.documents, d3: 'The third' },
        corpus: { features: ticketFeatures, values: newestRow.values },
        subsets: order(newQueries),
      }),
    );

    await build(scratch.path, {
      salt,
      documents: { d3: 'The third' },
      corpus: { features: ticketFeatures, values: {} },
      subsets: order(newQueries),
    });

    const output = join(scratch.path, 'output');
    return {
      documents: await readDocuments(output, 'steady'),
      sha256: hash('sha256', await readFile(join(output, 'corpus.parquet'))),
    };
  };

  const steadyFirst = await draftCorpus((queries) => ({
    steady,
    fresh: fresh(queries),
  }));
  const freshFirst = await draftCorpus((queries) => ({
    fresh: fresh(queries),
    steady,
  }));

  const expected = { ...newestRows, d3: { text: 'The third' } };
  assert.deepEqual(steadyFirst.documents, expected);
  assert.deepEqual(freshFirst.documents, expected);
  assert.equal(steadyFirst.sha256, freshFirst.sha256);
});

test('a deleted document that only an older release answers with has the row of the newest release that holds it', async () => {
  await using scratch = await scratchFolder();
  const declare = (
    queries: readonly QueryRow[],
    answers: NonNullable<SubsetRows['answers']>,
    documents: Declaration['documents'],
    corpus?: Declaration['corpus'],
  ): Declaration => ({
    salt,
    documents,
    corpus,
    subsets: { duplicates: { queries, answers, splits: newestSplits } },
  });
  await freeze(
    scratch.path,
    await build(
      scratch.path,
      declare(
        [q1, q2],
        [
          ['q1', 'd1'],
          ['q2', 'd2'],
        ],
        { d1: 'The first', d2: 'The second' },
      ),
    ),
  );
  await freeze(
    scratch.path,
    await build(
      scratch.path,
      declare(
        [query('q3', devGroup), query('q4', testGroup)],
        [
          ['q3', 'd3'],
          ['q4', 'd3'],
        ],
        { ...newestRow.documents, d3: 'The third' },
        { features: ticketFeatures, values: newestRow.values },
      ),
    ),
  );

  await build(
    scratch.path,
    declare(
      [query('q5', devGroup), query('q6', testGroup)],
      [
        ['q5', 'd3'],
        ['q6', 'd3'],
      ],
      { d3: 'The third' },
      { features: ticketFeatures, values: {} },
    ),
  );

  assert.deepEqual(
    await readDocuments(join(scratch.path, 'output'), 'duplicates'),
    { ...newestRows, d3: { text: 'The third' } },
  );
});

test('a deleted document has the row of the release before the newest one when the newest has no corpus of its subset', async () => {
  await using scratch = await scratchFolder();
  const declare = (
    [dev, held]: readonly [string, string],
    answer: Readonly<Record<string, string>>,
    documents: Declaration['documents'],
    corpus?: Declaration['corpus'],
  ): Declaration => ({
    salt,
    documents,
    corpus,
    otherCorpora: { articles: { a1: 'An article' } },
    subsets: {
      duplicates: {
        queries: [query(dev, devGroup), query(held, testGroup)],
        answers: Object.entries(answer),
        splits: newestSplits,
      },
      steady: {
        corpus: 'articles',
        queries: [query('s1', devGroup), query('s2', testGroup)],
        answers: [
          ['s1', 'a1'],
          ['s2', 'a1'],
        ],
        splits: bothRoles,
      },
    },
  });
  await freeze(
    scratch.path,
    await build(
      scratch.path,
      declare(
        ['q1', 'q2'],
        { q1: 'd1', q2: 'd2' },
        { d1: 'The first', d2: 'The second' },
      ),
    ),
  );
  const second = declare(
    ['q3', 'q4'],
    { q3: 'd3', q4: 'd3' },
    { ...newestRow.documents, d3: 'The third' },
    { features: ticketFeatures, values: newestRow.values },
  );
  await freeze(scratch.path, await build(scratch.path, second));
  // No query is new, so the splits over `newest` are empty.
  const third = await freeze(scratch.path, await build(scratch.path, second));
  const card = await readFile(join(third.folder, 'README.md'), 'utf8');
  assert.doesNotMatch(card, /duplicates-corpus/);

  await build(
    scratch.path,
    declare(
      ['q5', 'q6'],
      { q5: 'd3', q6: 'd3' },
      { d3: 'The third' },
      { features: ticketFeatures, values: {} },
    ),
  );

  assert.deepEqual(
    await readDocuments(join(scratch.path, 'output'), 'duplicates'),
    { ...newestRows, d3: { text: 'The third' } },
  );
});

test('one document id that is deleted from two corpora has the row of its own corpus in each', async () => {
  await using scratch = await scratchFolder();
  const declare = (
    documents: Declaration['documents'],
    articles: Declaration['documents'],
  ): Declaration => {
    const rows: SubsetRows = {
      queries: [q1, q2],
      answers: [
        ['q1', 'd1'],
        ['q2', 'd1'],
      ],
      splits: bothRoles,
    };
    return {
      salt,
      documents,
      otherCorpora: { articles },
      subsets: { tickets: rows, articles: { ...rows, corpus: 'articles' } },
    };
  };
  await freeze(
    scratch.path,
    await build(
      scratch.path,
      declare(
        { d1: 'The first ticket', d2: 'The second ticket' },
        { d1: 'The first article', d2: 'The second article' },
      ),
    ),
  );

  await build(
    scratch.path,
    declare({ d2: 'The second ticket' }, { d2: 'The second article' }),
  );

  const output = join(scratch.path, 'output');
  assert.deepEqual(await readDocuments(output, 'tickets'), {
    d1: { text: 'The first ticket' },
    d2: { text: 'The second ticket' },
  });
  assert.deepEqual(await readDocuments(output, 'articles'), {
    d1: { text: 'The first article' },
    d2: { text: 'The second article' },
  });
});

test('a deleted document that one release holds in several corpora, whose subsets now share one, has the row of the corpus that the release declared first, and else of the one whose first subset comes first by name', async () => {
  const rows = (document: string): SubsetRows => ({
    queries: [q1, q2],
    answers: [
      ['q1', document],
      ['q2', document],
    ],
    splits: bothRoles,
  });
  // Each subset has a corpus of its own in the release, with d1 or without it.
  const readDrafts = async (release: Readonly<Record<string, boolean>>) => {
    await using scratch = await scratchFolder();
    const frozen = Object.entries(release);
    await freeze(
      scratch.path,
      await build(scratch.path, {
        salt,
        documents: {},
        otherCorpora: Object.fromEntries(
          frozen.map(([name, holds]): [string, Declaration['documents']] => [
            name,
            holds ? { d1: `Of ${name}`, d2: 'Kept' } : { d2: 'Kept' },
          ]),
        ),
        subsets: Object.fromEntries(
          frozen.map(([name, holds]) => [
            name,
            { ...rows(holds ? 'd1' : 'd2'), corpus: name },
          ]),
        ),
      }),
    );
    const names = Object.keys(release);
    return await Array.fromAsync([names, names.toReversed()], async (order) => {
      await build(scratch.path, {
        salt,
        documents: { d2: 'Kept' },
        subsets: Object.fromEntries(order.map((name) => [name, rows('d2')])),
      });
      const output = join(scratch.path, 'output');
      return (await readDocuments(output, 'x'))['d1'];
    });
  };

  const [ofX, ofZ, byName] = await Promise.all([
    readDrafts({ x: true, y: true, z: true }),
    readDrafts({ z: true, y: true, x: true }),
    readDrafts({ z: false, y: true, x: true }),
  ]);

  assert.deepEqual(ofX, [{ text: 'Of x' }, { text: 'Of x' }]);
  assert.deepEqual(ofZ, [{ text: 'Of z' }, { text: 'Of z' }]);
  assert.deepEqual(byName, [{ text: 'Of x' }, { text: 'Of x' }]);
});

test('a feature that a later release dropped does not come back to a deleted document, and a query keeps the value of its first release', async () => {
  await using scratch = await scratchFolder();
  const withFiled = (documents: Declaration['documents']): Declaration => {
    const features = { filed: 'As filed' };
    return {
      ...tickets(documents, {
        features: { filed: 'string' },
        values: { d1: features, d2: features },
      }),
      subsets: {
        duplicates: {
          queries: [
            { ...q1, features },
            { ...q2, features },
          ],
          features: { filed: 'string' },
          answers: [
            ['q1', 'd1'],
            ['q2', 'd2'],
          ],
          splits: bothRoles,
        },
      },
    };
  };
  const documents = { d1: 'The first', d2: 'The second' };
  await freeze(scratch.path, await build(scratch.path, withFiled(documents)));
  await freeze(scratch.path, await build(scratch.path, tickets(documents)));

  await build(scratch.path, withFiled({ d2: 'The second' }));

  const output = join(scratch.path, 'output');
  assert.deepEqual(await readDocuments(output, 'duplicates'), {
    d1: { text: 'The first' },
    d2: { text: 'The second', filed: 'As filed' },
  });
  const dev = await readSplit(output, 'duplicates', 'dev');
  assert.equal(dev['q1']?.['filed'], 'As filed');
});

test('another spelling of a frozen corpus feature is refused with InvalidDeclaration, and the old output stays', async () => {
  const documents = { d1: 'The first', d2: 'The second' };

  await assertDeclarationRefused(
    tickets(documents, {
      features: { filed: 'string' },
      values: { d1: { filed: 'As filed' } },
    }),
    tickets(documents, {
      features: { Filed: 'bool' },
      values: { d1: { Filed: 1 } },
    }),
    [
      /^ {2}- the corpus of its subset duplicates has the feature filed as string, and the declaration has it as bool, spelled Filed\.$/m,
    ],
  );
});

test('another spelling of a frozen query feature is refused with InvalidDeclaration, and the old output stays', async () => {
  const frozen = withProject('string', 'zukhruf');
  const features = { Project: 'zukhruf' };

  await assertDeclarationRefused(
    frozen,
    {
      ...frozen,
      subsets: {
        keyword: {
          queries: [
            { ...q1, features },
            { ...q2, features },
          ],
          features: { Project: 'string' },
          splits: bothRoles,
        },
      },
    },
    [
      /^ {2}- its subset keyword has the feature project as string, and the declaration has it as string, spelled Project\.$/m,
    ],
  );
});

async function assertCopyRefused(
  harm: (folder: string) => Promise<void>,
  row: RegExp,
) {
  await using scratch = await scratchFolder();
  const { folder } = await freeze(
    scratch.path,
    await build(scratch.path, keyword([q1, q2])),
  );
  await build(scratch.path, keyword([q1, q2]));
  const output = join(scratch.path, 'output');
  const before = await snapshot(output);
  await harm(folder);

  const { name, failures } = await fail(
    scratch.path,
    keyword([q1, q2], [{ name: 'dev', role: 'dev', releases: ['unknown'] }]),
  );

  assert.equal(name, 'ReleaseRefused');
  assert.deepEqual(
    failures.map(({ check, rows }) => [check, rows.length]),
    [['published-copy-changed', 1]],
  );
  assert.match(failures[0]?.rows[0] ?? '', row);
  assert.equal(await snapshot(output), before);
}

test('a changed byte in a frozen file refuses the build with published-copy-changed alone, and the old output stays', async () => {
  await assertCopyRefused(async (folder) => {
    const file = join(folder, 'queries/keyword/dev.parquet');
    const bytes = await readFile(file);
    bytes.writeUInt8(bytes.readUInt8(40) ^ 1, 40);
    await writeFile(file, bytes);
  }, /^The copy of \S+ in owner\/gold at [0-9a-f]{40} has another queries\/keyword\/dev\.parquet than its record: sha256 /);
});

test('a missing frozen file refuses the build with published-copy-changed alone, and the old output stays', async () => {
  await assertCopyRefused(
    (folder) => rm(join(folder, 'queries/keyword/dev.parquet')),
    /^The copy of \S+ in owner\/gold at [0-9a-f]{40} has no queries\/keyword\/dev\.parquet\.$/,
  );
});

test('a changed frozen card refuses the build with published-copy-changed alone, and the old output stays', async () => {
  await assertCopyRefused(async (folder) => {
    const file = join(folder, 'README.md');
    const text = await readFile(file, 'utf8');
    const changed = text.replace(
      /\n\s+- split: "?test"?\n\s+path:[^\n]*test\.parquet"?/,
      '',
    );
    assert.notEqual(changed, text);
    await writeFile(file, changed);
  }, /^The copy of \S+ in owner\/gold at [0-9a-f]{40} has another README\.md than its record: sha256 /);
});

test('a missing frozen card refuses the build with published-copy-changed alone, and the old output stays', async () => {
  await assertCopyRefused(
    (folder) => rm(join(folder, 'README.md')),
    /^The copy of \S+ in owner\/gold at [0-9a-f]{40} has no README\.md\.$/,
  );
});

test('two frozen releases that give one query two sides are refused', async () => {
  await using scratch = await scratchFolder();
  const one = await build(scratch.path, keyword([q1, q2]));
  const other = join(scratch.path, 'other');
  await rename(join(scratch.path, 'output'), other);
  const two = await build(scratch.path, keyword([query('q1', testGroup), q2]));
  await freeze(scratch.path, two);
  await rename(other, join(scratch.path, 'output'));
  await freeze(
    scratch.path,
    new ReleaseLock({ ...one, release: '2020-01-01' }).toJSON(),
  );

  const { failures } = await fail(scratch.path, keyword([q2]));

  assert.deepEqual(failures, [
    {
      check: 'query-on-two-sides',
      rows: [
        'The query q1 of gold_keyword_queries is in dev and in test: its group group-2 is in dev with the frozen query q1, and its group group-0 is in test with the frozen query q1.',
      ],
    },
  ]);
});

test('the tenth release of a day comes after the ninth, so a query of both has the text of the ninth, and a new lock follows the tenth', async () => {
  await using scratch = await scratchFolder();
  const nine = await build(scratch.path, keyword([q1, q2]));
  await rename(join(scratch.path, 'output'), join(scratch.path, 'nine'));
  const ten = await build(
    scratch.path,
    keyword([{ ...q1, text: 'the tenth' }, q2]),
  );
  const tenth = new ReleaseLock({ ...ten, release: '2020-01-01.10' }).toJSON();
  await freeze(scratch.path, tenth);
  await rename(join(scratch.path, 'nine'), join(scratch.path, 'output'));
  await freeze(
    scratch.path,
    new ReleaseLock({ ...nine, release: '2020-01-01.9' }).toJSON(),
  );

  const { previous } = await build(scratch.path, keyword([]));

  const dev = await readSplit(join(scratch.path, 'output'), 'keyword', 'dev');
  assert.equal(dev['q1']?.['text'], 'q1 alone');
  assert.equal(previous, tenth.digest);
});

test('a record with a wrong name, commit, digest or field, or that is not JSON, is refused and named', async () => {
  await using scratch = await scratchFolder();
  const lock = await build(scratch.path, keyword([q1, q2]));
  const { record, commit } = await freeze(scratch.path, lock);
  const refuseRecord = async (path: string, content: string) => {
    await rm(join(scratch.path, 'releases'), { recursive: true });
    await mkdir(join(scratch.path, 'releases'));
    await writeFile(path, content);
    return await fail(scratch.path, keyword([q1, q2]));
  };
  const renamed = join(scratch.path, 'releases', '2020-01-01.json');
  const withoutFunnel: unknown = Reflect.construct(ReleaseLock, [
    { ...lock, funnel: undefined },
  ]);
  const withMinimum: unknown = Reflect.construct(ReleaseLock, [
    { ...lock, splits: { keyword: { dev: { queries: 10, minimum: 5 } } } },
  ]);

  const refusals = [
    [renamed, await refuseRecord(renamed, JSON.stringify({ commit, lock }))],
    [
      record,
      await refuseRecord(record, JSON.stringify({ commit: 'main', lock })),
    ],
    [
      record,
      await refuseRecord(
        record,
        JSON.stringify({ commit: `${commit}0`, lock }),
      ),
    ],
    [
      record,
      await refuseRecord(
        record,
        JSON.stringify({ commit, lock: { ...lock, asOf: 'another' } }),
      ),
    ],
    [
      record,
      await refuseRecord(
        record,
        JSON.stringify({ commit, lock, note: 'more' }),
      ),
    ],
    [
      record,
      await refuseRecord(
        record,
        JSON.stringify({ commit, lock: { ...lock, digest: '0'.repeat(64) } }),
      ),
    ],
    [
      record,
      await refuseRecord(
        record,
        JSON.stringify({ commit, lock: withoutFunnel }),
      ),
    ],
    [
      record,
      await refuseRecord(record, JSON.stringify({ commit, lock: withMinimum })),
    ],
    [record, await refuseRecord(record, 'not JSON')],
  ] as const;

  assert.deepEqual(
    refusals.map(([path, { name, message }]) => [
      name,
      message.startsWith(`${path} `),
    ]),
    refusals.map(() => ['InvalidReleaseLock', true]),
  );
});

test('a release at a SHA-256 commit is read as one at a SHA-1 commit is', async () => {
  await using scratch = await scratchFolder();
  const lock = await build(scratch.path, keyword([q1, q2]));
  const { folder, record } = await freeze(scratch.path, lock);
  const commit = hash('sha256', JSON.stringify(lock));
  await rename(folder, join(dirname(folder), commit));
  await writeFile(record, JSON.stringify({ commit, lock }));
  // Offline, hf 2.7.0 takes only 40 characters for a commit, and looks up any
  // other revision in the refs of its cache.
  const refs = join(scratch.path, 'cache/datasets--owner--gold/refs');
  await mkdir(refs);
  await writeFile(join(refs, commit), commit);

  await build(scratch.path, keyword([]));

  const dev = await readSplit(join(scratch.path, 'output'), 'keyword', 'dev');
  assert.deepEqual(Object.keys(dev), ['q1']);
});

test('a release that Hugging Face does not have stops the build with the words of hf', async () => {
  await using scratch = await scratchFolder();
  const { folder } = await freeze(
    scratch.path,
    await build(scratch.path, keyword([q1, q2])),
  );
  await rm(folder, { recursive: true });

  const { message } = await fail(scratch.path, keyword([q1, q2]));

  assert.match(message, /Local entry not found/);
});

test('two builds of one point over a frozen release give the same digest and the same bytes', async () => {
  await using scratch = await scratchFolder();
  const documents = { d1: 'The first', d2: 'The second' };
  await freeze(
    scratch.path,
    await build(
      scratch.path,
      answered(
        [q1, q2],
        [
          ['q1', 'd1'],
          ['q2', 'd2'],
        ],
        documents,
      ),
    ),
  );
  const one = join(scratch.path, 'one');
  const other = join(scratch.path, 'another');

  const outcome = await run(
    scratch.path,
    answered([query('q3', devGroup)], [['q3', 'd3']], { d3: 'The third' }),
    [one, other],
  );

  assert.ok('locks' in outcome, JSON.stringify(outcome));
  const [first, second] = outcome.locks;
  assert.equal(first?.digest, second?.digest);
  assert.equal(first?.tables['corpus.parquet']?.rows, 3);
  assert.equal(await snapshot(one), await snapshot(other));
});

test('a query of a frozen release that lacks a feature has no value for it, and a new query has the value of the View', async () => {
  await using scratch = await scratchFolder();
  await freeze(scratch.path, await build(scratch.path, keyword([q1, q2])));
  const features = { project: 'zukhruf', automated: 1 };

  await build(scratch.path, {
    salt,
    documents: { d1: 'The first' },
    subsets: {
      keyword: {
        queries: [
          query('q1', devGroup, { features }),
          query('q3', devGroup, { features }),
        ],
        features: { project: 'string', automated: 'bool' },
        splits: bothRoles,
      },
    },
  });

  const dev = await readSplit(join(scratch.path, 'output'), 'keyword', 'dev');
  // MtebLayout gives a row without its null fields.
  assert.deepEqual(
    Object.entries(dev).map(([id, { project, automated }]) => [
      id,
      project,
      automated,
    ]),
    [
      ['q1', undefined, undefined],
      ['q3', 'zukhruf', true],
    ],
  );
});

test('a frozen query keeps its features, null included, whatever the View says of them now', async () => {
  await using scratch = await scratchFolder();
  const declare = (
    first: NonNullable<QueryRow['features']>,
    second: NonNullable<QueryRow['features']>,
  ): Declaration => ({
    salt,
    documents: { d1: 'The first' },
    subsets: {
      keyword: {
        queries: [
          query('q1', devGroup, { features: first }),
          query('q3', devGroup, { features: second }),
          q2,
        ],
        features: { project: 'string', automated: 'bool' },
        splits: bothRoles,
      },
    },
  });
  const { folder } = await freeze(
    scratch.path,
    await build(
      scratch.path,
      declare(
        { project: 'zukhruf', automated: 0 },
        { project: null, automated: null },
      ),
    ),
  );

  await build(
    scratch.path,
    declare({ project: 'elt', automated: 1 }, { project: 'elt', automated: 1 }),
  );

  const dev = await readSplit(join(scratch.path, 'output'), 'keyword', 'dev');
  assert.deepEqual(dev, await readSplit(folder, 'keyword', 'dev'));
  assert.equal(dev['q1']?.['project'], 'zukhruf');
  assert.equal(dev['q1']['automated'], false);
  assert.ok(dev['q3']);
  assert.ok(!('project' in dev['q3']));
});
