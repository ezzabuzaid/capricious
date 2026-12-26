import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { SQLiteDestination, View } from '@eltjs/elt-sqlite';
import { HfDatasetLayout, type QueryFormat } from '@zukhruf/evals/ranking';
import { DirFileSystem, TemporaryFiles } from '@zukhruf/fs';
import { Command } from '@zukhruf/process';
import z from 'zod';

import { GroupRoles, ReleaseLock } from './index.ts';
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

const everyField: QueryFormat<Readonly<Record<string, unknown>>> = {
  fields: [],
  parse: (fields) => ({ ...fields }),
  stringify: (query) => query,
};

async function readSplit(folder: string, subset: string, split: string) {
  const { queries } = await new HfDatasetLayout({
    subset,
    split,
    queries: everyField,
  }).readTopics(new DirFileSystem(folder));
  return Object.fromEntries(queries);
}

async function readAnswered(folder: string, subset: string, split: string) {
  const { qrels, corpus } = await new HfDatasetLayout({ subset, split }).read(
    new DirFileSystem(folder),
  );
  return {
    corpus,
    answers: Object.fromEntries(
      [...qrels.queries].map((id) => [id, [...qrels.case(id).expected.keys()]]),
    ),
  };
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
      rows: ['The query q3 of gold_keyword_queries is in dev and in test.'],
    },
  ]);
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

  assert.equal(name, 'InvalidDeclaration', message);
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
      rows: ['The query q1 of gold_keyword_queries is in dev and in test.'],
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
  // HfDatasetLayout gives a row without its null fields.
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
