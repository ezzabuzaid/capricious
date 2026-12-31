import assert from 'node:assert/strict';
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
import { open } from '@zukhruf/sqlite-open';

import {
  Corpus,
  DatasetBuilder,
  GroupRoles,
  Split,
  Subset,
} from '../../index.ts';
import {
  type Given,
  datasetsToRefresh,
} from '../../testing/datasets-to-refresh.ts';
import {
  type Draw,
  Sample,
  SampleRate,
  SampleSize,
  StratumSize,
} from './index.ts';

type Question = {
  readonly id: string;
  readonly text: string;
  readonly topic: string | null;
  readonly site: string | null;
};

const scratchFolder = () =>
  new TemporaryFiles().directory('sample-', {
    files: { 'card.md': '# Sampled\n', 'releases/.gitkeep': '' },
  });

function warehouseIn(path: string, file: string) {
  const into = new SQLiteDestination({ path: join(path, file) });
  using database = open(into.path);
  warehouse.apply(database, { rows: 'keep' });
  return into;
}

/** The candidates: each question, with a reason when it has no text. */
function questionsView(into: SQLiteDestination) {
  return new View({
    into,
    name: 'silver_questions',
    description: 'Each question that a customer asked.',
    columns: {
      _id: 'The id.',
      text: 'The text.',
      topic: 'The topic.',
      site: 'The site.',
      reason: 'Why not published.',
    },
    sql: `SELECT id AS _id, text, topic, site,
      CASE WHEN text = '' THEN 'empty' END AS reason FROM questions`,
  });
}

/** Questions of one topic and one site, whose ids begin with `prefix`. */
function makeQuestions(
  prefix: string,
  count: number,
  {
    topic,
    site,
  }: { readonly topic: string | null; readonly site: string | null },
): Question[] {
  return Array.from({ length: count }, (_, index) => {
    const id = `${prefix}${index}`;
    return { id, text: `words of ${id}`, topic, site };
  });
}

// A fix goes to each copy of these steps (docs/copied-code.md).
async function refresh(
  into: SQLiteDestination,
  questions: readonly Question[],
  derived: readonly Given[],
) {
  const text = { type: 'string', description: 'A text.' } as const;
  const known = { type: ['string', 'null'], description: 'A text.' } as const;
  const source = new IterableSource({
    identity: 'sample-test',
    streams: {
      questions: {
        description: 'The questions.',
        jsonSchema: {
          type: 'object',
          description: 'A question.',
          properties: { id: text, text, topic: known, site: known },
          required: ['id', 'text', 'topic', 'site'],
        },
        primaryKey: ['id'],
        snapshot: () => questions,
      },
    },
  });
  await new Pipeline({
    clock: globalThis,
    history: new SQLiteSyncHistory(),
    connections: [
      new Connection({
        name: 'sample-test',
        source,
        destination: into,
        steps: [
          new Copy(source.streams.questions, into.table('questions'), {
            id: 'questions',
            syncMode: 'incremental',
            destinationSyncMode: 'append_dedup',
          }),
        ],
      }),
    ],
    derived: datasetsToRefresh(derived),
    admission: new SemaphoreSlim(1),
  }).run();
}

function readRows({ rows: { into, name } }: Sample) {
  using database = open(into.path, { readOnly: true });
  return database.prepare(`SELECT * FROM "${name}"`).all();
}

function drawnIn(sample: Sample): Set<string> {
  return new Set(
    readRows(sample)
      .filter(({ reason }) => reason === null)
      .map(({ _id }) => String(_id)),
  );
}

const oneSite = { topic: 'login', site: 'desk.example' };

test('with a size, new rows let no old row in, and each row that left gave its place to a new one', async () => {
  await using scratch = await scratchFolder();
  const into = warehouseIn(scratch.path, 'warehouse.sqlite');
  const from = questionsView(into);
  const sample = new Sample({
    name: 'gold_sample',
    from,
    salt: 'help-desk-sample',
    draw: new SampleSize({ rows: 30 }),
  });
  const old = makeQuestions('old', 100, oneSite);
  await refresh(into, old, [from, sample]);
  const before = drawnIn(sample);

  await refresh(
    into,
    [...old, ...makeQuestions('new', 20, oneSite)],
    [from, sample],
  );

  const after = drawnIn(sample);
  const entered = after.difference(before);
  assert.equal(before.size, 30);
  assert.equal(after.size, 30);
  assert.ok(entered.size > 0);
  assert.deepEqual(
    [...entered].filter((id) => id.startsWith('old')),
    [],
  );
});

test('with a rate, the draw of old and new rows is the draw of each put together, so no drawn row leaves', async () => {
  await using scratch = await scratchFolder();
  const old = makeQuestions('old', 200, oneSite);
  const added = makeQuestions('new', 40, oneSite);
  const sampleIn = (file: string) => {
    const from = questionsView(warehouseIn(scratch.path, file));
    const sample = new Sample({
      name: 'gold_sample',
      from,
      salt: 'help-desk-sample',
      draw: new SampleRate({ share: 0.3 }),
    });
    return { from, sample };
  };
  const all = sampleIn('all.sqlite');
  const alone = sampleIn('alone.sqlite');
  await refresh(all.from.into, old, [all.from, all.sample]);
  const before = drawnIn(all.sample);

  await refresh(all.from.into, [...old, ...added], [all.from, all.sample]);
  await refresh(alone.from.into, added, [alone.from, alone.sample]);

  assert.ok(before.size > 40, `${before.size} drawn`);
  assert.ok(before.size < 80, `${before.size} drawn`);
  assert.deepEqual(drawnIn(all.sample), before.union(drawnIn(alone.sample)));
});

test('a row with an earlier reason keeps it and takes no place', async () => {
  await using scratch = await scratchFolder();
  const into = warehouseIn(scratch.path, 'warehouse.sqlite');
  const from = questionsView(into);
  const sample = new Sample({
    name: 'gold_sample',
    from,
    salt: 'help-desk-sample',
    draw: new SampleSize({ rows: 10 }),
  });
  const written = makeQuestions('written', 40, oneSite);
  await refresh(into, written, [from, sample]);
  const drawn = drawnIn(sample);

  await refresh(
    into,
    [
      ...written,
      ...makeQuestions('empty', 60, oneSite).map((row) => ({
        ...row,
        text: '',
      })),
    ],
    [from, sample],
  );

  const reasons = Map.groupBy(readRows(sample), ({ reason }) => reason);
  assert.deepEqual(drawnIn(sample), drawn);
  assert.equal(reasons.get('not_drawn')?.length, 30);
  assert.equal(reasons.get('empty')?.length, 60);
});

test('a stratum is the rows with the same values in every column of by, NULL is a value, and a short stratum is drawn whole, beside rows with an earlier reason', async () => {
  await using scratch = await scratchFolder();
  const into = warehouseIn(scratch.path, 'warehouse.sqlite');
  const from = questionsView(into);
  const sample = new Sample({
    name: 'gold_sample',
    from,
    salt: 'help-desk-sample',
    draw: new StratumSize({ rows: 3, by: ['topic', 'site'] }),
  });

  await refresh(
    into,
    [
      ...makeQuestions('login-a', 5, { topic: 'login', site: 'a' }),
      ...makeQuestions('login-b', 2, { topic: 'login', site: 'b' }),
      ...makeQuestions('empty-b', 20, { topic: 'login', site: 'b' }).map(
        (row) => ({ ...row, text: '' }),
      ),
      ...makeQuestions('plan-a', 5, { topic: 'plan', site: 'a' }),
      ...makeQuestions('null-a', 5, { topic: null, site: 'a' }),
      ...makeQuestions('null-null', 5, { topic: null, site: null }),
    ],
    [from, sample],
  );

  const strata = Map.groupBy(
    readRows(sample).filter(({ reason }) => reason === null),
    ({ topic, site }) => JSON.stringify([topic, site]),
  );
  assert.deepEqual(
    Object.fromEntries(
      Array.from(strata, ([stratum, rows]) => [stratum, rows.length]),
    ),
    {
      '["login","a"]': 3,
      '["login","b"]': 2,
      '["plan","a"]': 3,
      '[null,"a"]': 3,
      '[null,null]': 3,
    },
  );
});

test('a draw that a project wrote draws the rows for which its condition is true, and not one for which it is NULL', async () => {
  await using scratch = await scratchFolder();
  const into = warehouseIn(scratch.path, 'warehouse.sqlite');
  const from = questionsView(into);
  const sample = new Sample({
    name: 'gold_sample',
    from,
    salt: 'help-desk-sample',
    draw: {
      description: 'The questions on login are drawn.',
      reads: ['topic'],
      selectDrawn: ({ row }) => `${row}.topic = 'login'`,
    },
  });

  await refresh(
    into,
    [
      ...makeQuestions('login', 2, { topic: 'login', site: 'a' }),
      ...makeQuestions('plan', 2, { topic: 'plan', site: 'a' }),
      ...makeQuestions('null', 2, { topic: null, site: 'a' }),
    ],
    [from, sample],
  );

  assert.deepEqual(drawnIn(sample), new Set(['login0', 'login1']));
});

test('an edited text and another order of the source change no draw, and a row has its new text', async () => {
  await using scratch = await scratchFolder();
  const questions = makeQuestions('q', 50, oneSite);
  const edited = questions.map((row) => ({ ...row, text: `${row.text}!` }));
  const sampleIn = (file: string) => {
    const from = questionsView(warehouseIn(scratch.path, file));
    const sample = new Sample({
      name: 'gold_sample',
      from,
      salt: 'help-desk-sample',
      draw: new SampleSize({ rows: 10 }),
    });
    return { from, sample };
  };
  const one = sampleIn('one.sqlite');
  const other = sampleIn('other.sqlite');
  await refresh(one.from.into, questions, [one.from, one.sample]);
  const drawn = drawnIn(one.sample);

  await refresh(one.from.into, edited, [one.from, one.sample]);
  await refresh(other.from.into, questions.toReversed(), [
    other.from,
    other.sample,
  ]);

  assert.deepEqual(drawnIn(one.sample), drawn);
  assert.deepEqual(drawnIn(other.sample), drawn);
  assert.ok(
    readRows(one.sample).every(({ text }) => String(text).endsWith('!')),
  );
});

test('a sample of the rows that a cap for each site left does not favour the large sites', async () => {
  await using scratch = await scratchFolder();
  const into = warehouseIn(scratch.path, 'warehouse.sqlite');
  const from = questionsView(into);
  const cap = new Sample({
    name: 'gold_cap',
    from,
    salt: 'help-desk-cap',
    draw: new StratumSize({ rows: 2, by: ['site'] }),
  });
  const sample = new Sample({
    name: 'gold_sample',
    from: cap.rows,
    salt: 'help-desk-sample',
    draw: new SampleSize({ rows: 40 }),
  });
  const sites = (kind: string, count: number, rows: number) =>
    Array.from({ length: count }, (_, index) => `${kind}${index}`).flatMap(
      (site) => makeQuestions(`${site}-`, rows, { topic: null, site }),
    );

  await refresh(
    into,
    [...sites('large', 10, 100), ...sites('small', 90, 2)],
    [from, cap, sample],
  );

  // The cap leaves 20 rows of large sites among 200, so a fair fifth has about
  // 4. Each has the lowest 2 of 100 numbers, so one salt would draw nearly all.
  const large = [...drawnIn(sample)].filter((id) => id.startsWith('large'));
  assert.equal(drawnIn(cap).size, 200);
  assert.equal(drawnIn(sample).size, 40);
  assert.ok(large.length <= 8, `${large.length} rows of large sites`);
});

test('another salt draws other rows, and a larger size with the same salt holds the smaller one in any project', async () => {
  await using scratch = await scratchFolder();
  const draw = async (
    name: string,
    { salt, rows }: { readonly salt: string; readonly rows: number },
  ) => {
    const from = questionsView(warehouseIn(scratch.path, `${name}.sqlite`));
    const sample = new Sample({
      name,
      from,
      salt,
      draw: new SampleSize({ rows }),
    });
    await refresh(from.into, makeQuestions('q', 100, oneSite), [from, sample]);
    return drawnIn(sample);
  };
  const small = await draw('gold_small', { salt: 'the "asked" one', rows: 10 });

  const large = await draw('gold_large', { salt: 'the "asked" one', rows: 25 });
  const other = await draw('gold_other', { salt: 'another', rows: 10 });

  assert.equal(large.size, 25);
  assert.ok(small.isSubsetOf(large));
  assert.equal(other.size, 10);
  assert.ok(!other.isSubsetOf(large));
});

test('another size and another salt move the fingerprint of the queries in the lock, and a second build does not', async () => {
  await using scratch = await scratchFolder();
  const into = warehouseIn(scratch.path, 'warehouse.sqlite');
  const questions = makeQuestions('q', 100, oneSite);
  const build = async (salt: string, rows: number) => {
    const from = questionsView(into);
    const sample = new Sample({
      name: 'gold_sample',
      from,
      salt,
      draw: new SampleSize({ rows }),
    });
    const groups = new View({
      into,
      name: 'silver_groups',
      description: 'Each question as its own group.',
      columns: { query_id: 'The question.', group_key: 'The question.' },
      sql: 'SELECT _id AS query_id, _id AS group_key FROM silver_questions',
    });
    const builder = new DatasetBuilder({
      name: 'sampled',
      roles: new GroupRoles({ salt: 'sampled', devShare: 0.5, groups }),
      subsets: [
        new Subset({
          name: 'asked',
          corpus: new Corpus({
            view: new View({
              into,
              name: 'gold_corpus',
              description: 'The documents.',
              columns: {
                _id: 'The id.',
                title: 'The title.',
                text: 'The text.',
              },
              sql: "SELECT DISTINCT 'd1' AS _id, NULL AS title, 'The article' AS text FROM questions",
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
            sql: `SELECT _id, text, '2026-12-01T10:00:00.000Z' AS at, reason FROM "${sample.rows.name}"`,
          }),
          splits: [
            new Split({ name: 'dev', role: 'dev' }),
            new Split({ name: 'test', role: 'test' }),
          ],
        }),
      ],
      repo: 'example/sampled',
    });
    await refresh(into, questions, [from, sample, groups, builder]);
    const { lock } = await builder.build({
      output: join(scratch.path, 'output'),
      releases: join(scratch.path, 'releases'),
      card: { prose: join(scratch.path, 'card.md') },
    });
    return lock.toJSON().fingerprints['gold_queries'];
  };

  const first = await build('one', 40);
  const again = await build('one', 40);
  const resized = await build('one', 41);
  const resalted = await build('two', 40);

  assert.notEqual(first, undefined);
  assert.equal(again, first);
  assert.equal(new Set([first, resized, resalted]).size, 3);
});

test.each<{ readonly name: string; readonly share: number }>(
  [0, 1, -0.1, 20, Number.NaN].map((share) => ({ name: String(share), share })),
  ({ name, share }) =>
    test(`a rate with the share ${name} is refused`, () => {
      assert.throws(() => new SampleRate({ share }), {
        name: RangeError.name,
        message: `The share of a sample rate must be above 0 and below 1; got ${name}.`,
      });
    }),
);

test.each<{ readonly name: string; readonly rows: number }>(
  [0, -1, 2.5, Number.NaN, Infinity].map((rows) => ({
    name: String(rows),
    rows,
  })),
  ({ name, rows }) =>
    test(`a size of ${name} rows is refused, of all rows and of a stratum`, () => {
      assert.throws(() => new SampleSize({ rows }), {
        name: RangeError.name,
        message: `The rows of a sample size must be a whole number above 0; got ${name}.`,
      });
      assert.throws(() => new StratumSize({ rows, by: ['topic'] }), {
        name: RangeError.name,
        message: `The rows of a stratum size must be a whole number above 0; got ${name}.`,
      });
    }),
);

test('a stratum size with no column in by is refused', () => {
  assert.throws(
    // @ts-expect-error a stratum has at least one column
    () => new StratumSize({ rows: 1, by: [] }),
    {
      name: TypeError.name,
      message:
        'A stratum size needs at least one column in by: name the columns that make a stratum, or write new SampleSize({ rows }) to draw from all rows.',
    },
  );
});

test('a sample takes a view and nothing else', () => {
  assert.throws(
    () =>
      new Sample({
        name: 'gold_sample',
        // @ts-expect-error the name of a view is no view
        from: 'silver_questions',
        salt: 'help-desk-sample',
        draw: new SampleSize({ rows: 1 }),
      }),
    {
      name: TypeError.name,
      message:
        'The sample gold_sample has a from that is not a View: write new View({ into, name, description, columns, sql }), and give the view rows of another sample.',
    },
  );
});

test('a view that lacks columns that a sample reads is refused, with the name of each', async () => {
  await using scratch = await scratchFolder();
  const from = new View({
    into: warehouseIn(scratch.path, 'warehouse.sqlite'),
    name: 'silver_questions',
    description: 'The questions.',
    columns: { id: 'The id.', topic: 'The topic.' },
    sql: "SELECT 'q1' AS id, 'login' AS topic",
  });
  // A draw that a project wrote.
  const longest: Draw = {
    description: 'Each question of 100 letters or more is drawn.',
    reads: ['text'],
    selectDrawn: ({ row }) => `length(${row}.text) >= 100`,
  };
  const sampleBy = (draw: Draw) =>
    new Sample({ name: 'gold_sample', from, salt: 'help-desk-sample', draw });

  assert.throws(
    () => sampleBy(new StratumSize({ rows: 1, by: ['topic', 'topc'] })),
    {
      name: TypeError.name,
      message:
        'The sample gold_sample reads columns that the view silver_questions does not have: _id, reason, topc. Give the view each of them, or correct the name.',
    },
  );
  assert.throws(() => sampleBy(longest), {
    name: TypeError.name,
    message:
      'The sample gold_sample reads columns that the view silver_questions does not have: _id, reason, text. Give the view each of them, or correct the name.',
  });
});
