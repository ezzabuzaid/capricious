import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { DirFileSystem } from '@zukhruf/fs';
import { test } from '@zukhruf/parameterized-test';

import { UmbrelaJudge } from '@capricious/assessor';

import { capricious } from './testing/capricious.ts';
import { DecisionRecords } from './testing/decision-records.ts';
import { git } from './testing/git.ts';
import { fakeJudge, judgedRoot } from './testing/judged-root.ts';
import { lockedStages } from './testing/lock.ts';

const plain = '';
const filedQueries = "queries: new TextQuery({ text: 'filed' })";
const filedDocuments = "documents: new TextDocument({ text: 'filed' })";

// A collection of the folder data/, whose rows hold two texts, that reads the
// columns of the formats given.
const collection = (formats: string, judgeFormats?: string) =>
  `import { fileURLToPath } from 'node:url';
import { BeirLayout, TextDocument, TextQuery } from '@capricious/collections';
import { DirFileSystem } from '@zukhruf/fs';
import { CollectionLoader, HumanGrades } from '@capricious/cli/collection';

export default new CollectionLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  (split) => new BeirLayout({ split, ${formats} }),
  new HumanGrades({ relevance: 'binary', relevanceLevel: 2 }),
  {
    ignoreIdenticalIds: false,
    splits: ['dev', 'test'],
    ${
      judgeFormats === undefined
        ? ''
        : `judgeLayout: (split) => new BeirLayout({ split, ${judgeFormats} }),`
    }
  },
);
`;

const finds = (document: string) => `export default async function finds() {
  return {
    retrieve: async () => ({
      passages: [{ passage: { id: '${document}', source: '${document}', content: '' } }],
      failures: new Map(),
    }),
  };
}
`;

const evaluation = (
  name: string,
) => `import { NormalizedDcg } from '@zukhruf/evals/ranking';
import collection from '../collections/${name}.ts';
import first from '../systems/first.ts';
import second from '../systems/second.ts';

export default {
  collection,
  systems: { first, second },
  depth: 2,
  measures: [new NormalizedDcg({ k: 10 })],
};
`;

const decision = (
  name: string,
) => `import evaluation from '../evaluations/${name}-eval.ts';

export default {
  evaluation,
  selection: 'dev',
  confirm: {
    splits: ['test'],
    baseline: 'first',
    change: 'second',
    rule: { success: ['nDCG@10'], guardrails: [], secondaries: [] },
  },
  test: { resamples: 200, seed: 1 },
};
`;

const rows = (...ids: readonly string[]) =>
  ids
    .map(
      (id) =>
        `${JSON.stringify({ _id: id, text: `${id} now`, filed: `${id} as filed` })}\n`,
    )
    .join('');

// The decision pick holds out the split test of the collection tiny, which
// reads the default columns. People graded each pair that the systems find.
async function root(files: Readonly<Record<string, string>> = {}) {
  await using resources = new AsyncDisposableStack();
  const folder = resources.use(
    await judgedRoot({
      'data/corpus.jsonl': rows('d1', 'd2'),
      'data/queries.jsonl': rows('q1', 'q2'),
      'data/qrels/dev.tsv':
        'query-id\tcorpus-id\tscore\nq1\td1\t0\nq1\td2\t1\n',
      'data/qrels/test.tsv':
        'query-id\tcorpus-id\tscore\nq2\td1\t0\nq2\td2\t1\n',
      'src/collections/tiny.ts': collection(plain),
      'src/systems/first.ts': finds('d1'),
      'src/systems/second.ts': finds('d2'),
      'src/evaluations/tiny-eval.ts': evaluation('tiny'),
      'src/decisions/pick.ts': decision('tiny'),
      ...files,
    }),
  );
  // confirm asks git for the commit.
  await git(folder.path, 'init', '--quiet');
  resources.move();
  return folder;
}

// Another collection file over data/, with an evaluation of its own.
const another = (formats: string) => ({
  'src/collections/other.ts': collection(formats),
  'src/evaluations/other-eval.ts': evaluation('other'),
});

async function outputs(path: string): Promise<string[]> {
  return readdir(join(path, 'output'), { recursive: true });
}

async function ofTest(path: string): Promise<string[]> {
  return (await outputs(path))
    .filter((each) => /(?:^|\/)test(?:\/|\.|$)/.test(each))
    .toSorted();
}

void test('a confirmed held-out split stays confirmed when its collection reads its queries from another column: confirm runs nothing and keeps the one record', async (t) => {
  // Arrange
  await using folder = await root();
  const records = new DecisionRecords(folder.path);
  const record = await records.confirm('pick', t.signal);
  const before = await readFile(join(folder.path, record), 'utf8');
  await writeFile(
    join(folder.path, 'src/collections/tiny.ts'),
    collection(filedQueries),
  );

  // Act
  const again = await capricious('confirm', 'pick', '--root', folder.path);

  // Assert
  assert.equal(again.exitCode, 3, again.stderr);
  assert.match(again.stdout, /confirmed in \S*output\/decisions\/pick\//);
  assert.doesNotMatch(again.stdout, /running/);
  assert.equal(await records.only('pick'), record);
  assert.equal(await readFile(join(folder.path, record), 'utf8'), before);
});

void test.each(
  [
    { column: 'its queries', formats: filedQueries },
    { column: 'its documents', formats: filedDocuments },
  ],
  ({ column, formats }) =>
    test(`run and score of an evaluation whose collection file reads ${column} from another column of the same files write nothing of a split that a decision over the first file holds out`, async () => {
      // Arrange
      await using folder = await root(another(formats));

      // Act
      const ran = await capricious('run', 'other-eval', '--root', folder.path);
      const scored = await capricious(
        'score',
        'other-eval',
        '--root',
        folder.path,
      );

      // Assert
      assert.equal(ran.exitCode, 0, ran.stderr);
      assert.equal(scored.exitCode, 0, scored.stderr);
      const written = await outputs(folder.path);
      assert.ok(written.includes('runs/other/dev'), written.join(' '));
      assert.deepEqual(
        written.filter((path) => path.split('/').includes('test')),
        [],
      );
    }),
);

void test('a second decision whose collection file reads its queries from another column of the same files is refused on a held-out split that the first one confirmed, and writes no record', async (t) => {
  // Arrange
  await using folder = await root({
    ...another(filedQueries),
    'src/decisions/twin.ts': decision('other'),
  });
  const record = await new DecisionRecords(folder.path).confirm(
    'pick',
    t.signal,
  );

  // Act
  const twin = await capricious('confirm', 'twin', '--root', folder.path);

  // Assert
  assert.equal(twin.exitCode, 1, twin.stdout);
  assert.ok(
    twin.stderr.endsWith(
      `split 'test' of other is spent: decision pick confirmed tiny@test in ${record}; replace it in confirm.splits with a new held-out split\n`,
    ),
    twin.stderr,
  );
  await assert.rejects(readdir(join(folder.path, 'output/decisions/twin')), {
    code: 'ENOENT',
  });
});

// The decision twin over a second collection file, whose evaluation has a judge
// that would send the pair with no grade.
const twin = (formats: string) => ({
  ...another(formats),
  'src/judges/judge.ts': fakeJudge({ batches: [[2], [2]] }),
  'src/evaluations/other-eval.ts': evaluation('other')
    .replace(
      'export default {',
      "import judge from '../judges/judge.ts';\n\n$&",
    )
    .replace('depth: 2,', '$& pool: { depth: 2 }, judge,'),
  'src/decisions/twin.ts': decision('other'),
  'data/qrels/test.tsv': 'query-id\tcorpus-id\tscore\nq2\td2\t1\n',
});

void test.each(
  [
    { column: 'the same column', formats: plain },
    { column: 'another column', formats: filedQueries },
  ].flatMap((each) =>
    [['judge', 'other-eval'], ['repro'], ['confirm', 'twin']].map(
      (command) => ({ ...each, command }),
    ),
  ),
  ({ column, formats, command }) =>
    test(`${command.join(' ')} runs no system, sends nothing and writes nothing of a held-out split that another decision confirmed, when the twin's collection file reads its queries from ${column}, and plan names the block`, async (t) => {
      // Arrange
      await using folder = await root(twin(formats));
      const record = await new DecisionRecords(folder.path).confirm(
        'pick',
        t.signal,
      );
      const before = await ofTest(folder.path);
      const line = `confirm:twin@test: blocked (manual): split 'test' of other is spent: decision pick confirmed tiny@test in ${record}; replace it in confirm.splits with a new held-out split`;

      // Act
      const ran = await capricious(...command, '--root', folder.path);
      const planned = await capricious('plan', '--root', folder.path);
      const checked = await capricious(
        'plan',
        '--check',
        '--root',
        folder.path,
      );

      // Assert
      if (command[0] === 'confirm') {
        assert.equal(ran.exitCode, 1, ran.stdout);
        assert.equal(ran.stderr, `capricious: ${line}\n`);
      } else assert.equal(ran.exitCode, 0, ran.stderr);
      assert.doesNotMatch(ran.stdout, /other@test/);
      assert.deepEqual(await ofTest(folder.path), before);
      for (const { lines, stdout } of [planned, checked]) {
        assert.ok(lines.includes(line), stdout);
        assert.doesNotMatch(stdout, /other@test/);
      }
    }),
);

void test('judge runs no system on a held-out split whose queries another decision confirmed before a document was added, and sends nothing for it, and plan names the block, which plan --check leaves unchecked', async (t) => {
  // Arrange
  await using folder = await root(twin(plain));
  const record = await new DecisionRecords(folder.path).confirm(
    'pick',
    t.signal,
  );
  await writeFile(
    join(folder.path, 'data/corpus.jsonl'),
    rows('d1', 'd2', 'd3'),
  );
  const before = await ofTest(folder.path);

  // Act
  const judged = await capricious('judge', 'other-eval', '--root', folder.path);
  const planned = await capricious('plan', '--root', folder.path);
  const checked = await capricious('plan', '--check', '--root', folder.path);

  // Assert
  assert.equal(judged.exitCode, 0, judged.stderr);
  assert.deepEqual(await ofTest(folder.path), before);
  assert.ok(
    planned.lines.includes(
      `confirm:twin@test: blocked (manual): split 'test' of other is spent: decision pick confirmed tiny@test in ${record}; replace it in confirm.splits with a new held-out split`,
    ),
    planned.stdout,
  );
  assert.match(
    checked.stdout,
    /^manual stages not checked: .*confirm:twin@test/m,
  );
  for (const { stdout } of [judged, planned, checked])
    assert.doesNotMatch(stdout, /other@test/);
});

void test('a confirmed held-out split stays confirmed when its data and the column of its queries change together: confirm runs nothing and keeps the one record', async (t) => {
  // Arrange
  await using folder = await root();
  const records = new DecisionRecords(folder.path);
  const record = await records.confirm('pick', t.signal);
  const before = await ofTest(folder.path);
  await writeFile(
    join(folder.path, 'src/collections/tiny.ts'),
    collection(filedQueries),
  );
  await writeFile(
    join(folder.path, 'data/corpus.jsonl'),
    rows('d1', 'd2', 'd3'),
  );

  // Act
  const again = await capricious('confirm', 'pick', '--root', folder.path);

  // Assert
  assert.equal(again.exitCode, 3, again.stderr);
  assert.ok(
    again.lines.includes(`confirm:pick@test: confirmed in ${record}`),
    again.stdout,
  );
  assert.doesNotMatch(again.stdout, /running/);
  assert.equal(await records.only('pick'), record);
  assert.deepEqual(await ofTest(folder.path), before);
});

// The decision third, over data of its own whose queries have the ids of data/
// and the text given.
const third = (textOf: (id: string) => string) => ({
  'data2/corpus.jsonl': rows('d1', 'd2'),
  'data2/queries.jsonl': ['q1', 'q2']
    .map((id) => `${JSON.stringify({ _id: id, text: textOf(id) })}\n`)
    .join(''),
  'data2/qrels/dev.tsv': 'query-id\tcorpus-id\tscore\nq1\td1\t0\nq1\td2\t1\n',
  'data2/qrels/test.tsv': 'query-id\tcorpus-id\tscore\nq2\td1\t0\nq2\td2\t1\n',
  'src/collections/third.ts': collection(plain).replace(
    '../../data',
    '../../data2',
  ),
  'src/evaluations/third-eval.ts': evaluation('third'),
  'src/decisions/third.ts': decision('third'),
});

// A format of queries that are records, whose fields are in the order given.
const recordQueries = (...names: readonly string[]) => `queries: {
  fields: ${JSON.stringify(names)}.map((name) => [
    { name, type: 'BYTE_ARRAY', converted_type: 'UTF8', repetition_type: 'REQUIRED' },
  ]),
  parse: ({ text, filed }) => ({ text, filed }),
  stringify: (query) => query,
}`;

void test('a decision over other data whose queries have the ids and the columns of a confirmed split, in another order, still confirms', async (t) => {
  // Arrange
  const files = third((id) => `${id} of other data`);
  await using folder = await root({
    ...files,
    'data2/queries.jsonl': rows('q1', 'q2').replaceAll('now', 'elsewhere'),
    'src/collections/tiny.ts': collection(recordQueries('text', 'filed')),
    'src/collections/third.ts': collection(
      recordQueries('filed', 'text'),
    ).replace('../../data', '../../data2'),
  });
  const records = new DecisionRecords(folder.path);
  await records.confirm('pick', t.signal);

  // Act
  const confirmed = await capricious('confirm', 'third', '--root', folder.path);

  // Assert
  assert.equal(confirmed.exitCode, 3, confirmed.stderr);
  await records.only('third');
});

void test('a decision over other data whose queries have the ids and the column of a confirmed split, and other values, still confirms', async (t) => {
  // Arrange
  await using folder = await root(third((id) => `${id} of other data`));
  const records = new DecisionRecords(folder.path);
  await records.confirm('pick', t.signal);

  // Act
  const confirmed = await capricious('confirm', 'third', '--root', folder.path);

  // Assert
  assert.equal(confirmed.exitCode, 3, confirmed.stderr);
  await records.only('third');
});

void test.each(
  [
    { name: 'aaa', side: 'before' },
    { name: 'zzz', side: 'after' },
  ],
  ({ name, side }) =>
    test(`a decision that shares its queries with a second reader of the data of a cut record is refused when the file of that reader comes ${side} the one that the record confirmed`, async (t) => {
      // Arrange
      await using folder = await root({
        ...third((id) => `${id} as filed`),
        [`src/collections/${name}.ts`]: collection(filedQueries),
        [`src/evaluations/${name}-eval.ts`]: evaluation(name),
      });
      const record = await new DecisionRecords(folder.path).confirm(
        'pick',
        t.signal,
      );
      await writeFile(join(folder.path, record), '{');

      // Act
      const refused = await capricious(
        'confirm',
        'third',
        '--root',
        folder.path,
      );

      // Assert
      assert.equal(refused.exitCode, 1, refused.stdout);
      assert.equal(
        refused.stderr,
        `capricious: The stage "confirm:third@test" failed: ${record}: does not read as a decision record, and its key is that of the declared split 'test', which shares queries with split 'test' of third, so both are spent: restore the file from git or a backup, or add a new held-out split\n`,
      );
      await assert.rejects(
        readdir(join(folder.path, 'output/decisions/third')),
        { code: 'ENOENT' },
      );
    }),
);

// A root with a stage of each kind that reads a text of its split.
const everyReader = (formats: string, judgeFormats?: string) => ({
  'src/collections/tiny.ts': collection(formats, judgeFormats),
  // Only judge-check sends a batch, as people graded each pair.
  'src/judges/judge.ts': fakeJudge({ batches: [[2], [2]] }),
  'src/evaluations/tiny-eval.ts': evaluation('tiny')
    .replace(
      'export default {',
      "import judge from '../judges/judge.ts';\n\n$&",
    )
    .replace('depth: 2,', '$& pool: { depth: 2 }, judge,'),
  'src/checks/good.ts': `import collection from '../collections/tiny.ts';
import judge from '../judges/judge.ts';

export default {
  judge,
  parts: [
    {
      collection,
      split: 'dev',
      pass: { falsePositives: { atMost: 0, of: 1 } },
    },
  ],
};
`,
});

async function everyDefinition(path: string) {
  for (const command of [
    ['judge', 'tiny-eval'],
    ['judge-check', 'tiny-eval'],
    ['judge-check', 'good'],
    ['score', 'tiny-eval'],
    ['confirm', 'pick'],
  ]) {
    const { stderr } = await capricious(...command, '--root', path);
    assert.equal(stderr, '', command.join(' '));
  }
  const stages = await lockedStages(path);
  return Object.fromEntries(
    Object.entries(stages).map(([stage, { definition }]) => [
      stage,
      definition,
    ]),
  );
}

// The columns that a definition names, beside what it held before a layout
// had columns.
type Columns = {
  readonly system?: object;
  readonly judge?: object;
};

// The definition of a run, a judge and a score stage, with its keys in the
// order of canonical JSON, whose hash the lock holds.
async function readers(path: string, { system, judge }: Columns = {}) {
  const snapshot = await new DirFileSystem(join(path, 'data')).snapshot();
  const layout = { format: 'beir', split: 'dev' };
  const split = {
    ...(system === undefined ? {} : { columns: system }),
    layout,
    snapshot,
  };
  const judged =
    judge === undefined ? {} : { judgeColumns: judge, judgeLayout: layout };
  const definitions = {
    'run:tiny@dev/first': {
      collection: split,
      depth: 2,
      ignoreIdenticalIds: false,
    },
    'judge:tiny@dev/judge': {
      collection: split,
      ...judged,
      pool: 2,
      prompt: new UmbrelaJudge().prompt,
      routes: [{ model: 'claude-haiku-5-5', settings: {} }],
      sampling: { kind: 'fixed' },
    },
    'score:tiny-eval@dev': {
      collection: split,
      ignoreIdenticalIds: false,
      ...judged,
      measures: ['nDCG@10'],
      pool: 2,
      scale: { relevance: 'binary', relevanceLevel: 2 },
    },
  };
  return Object.fromEntries(
    Object.entries(definitions).map(([stage, definition]) => [
      stage,
      `sha256:${hash('sha256', JSON.stringify(definition), 'hex')}`,
    ]),
  );
}

const picked = (
  definitions: Readonly<Record<string, string>>,
  names: Readonly<Record<string, string>>,
) =>
  Object.fromEntries(
    Object.keys(names).map((stage) => [stage, definitions[stage]]),
  );

void test('a collection of the default columns has the run, judge and score definitions that it had before a layout had columns; with another column, each stage that reads a text has another definition, and the record of the held-out split has the same key', async () => {
  // Arrange
  await using before = await root(everyReader(plain));
  await using after = await root(
    everyReader(`${filedQueries}, ${filedDocuments}`),
  );

  // Act
  const [plainStages, filedStages] = await Promise.all([
    everyDefinition(before.path),
    everyDefinition(after.path),
  ]);

  // Assert
  const written = await readers(before.path);
  assert.deepEqual(picked(plainStages, written), written);
  const named = await readers(after.path, {
    system: { documents: ['filed'], queries: ['filed'] },
  });
  assert.deepEqual(picked(filedStages, named), named);
  assert.deepEqual(Object.keys(filedStages), Object.keys(plainStages));
  assert.deepEqual(
    Object.keys(plainStages).filter(
      (stage) => plainStages[stage] === filedStages[stage],
    ),
    [],
  );
  assert.equal(
    await new DecisionRecords(after.path).only('pick'),
    await new DecisionRecords(before.path).only('pick'),
  );
});

void test('another query column and document column of a judgeLayout give each stage that reads a judge another definition that names both, and no run', async () => {
  // Arrange
  await using before = await root(everyReader(plain, plain));
  await using after = await root(
    everyReader(plain, `${filedQueries}, ${filedDocuments}`),
  );

  // Act
  const [plainStages, filedStages] = await Promise.all([
    everyDefinition(before.path),
    everyDefinition(after.path),
  ]);

  // Assert
  const named = await readers(after.path, {
    judge: { documents: ['filed'], queries: ['filed'] },
  });
  delete named['run:tiny@dev/first'];
  assert.deepEqual(picked(filedStages, named), named);
  assert.deepEqual(
    Object.keys(plainStages)
      .filter((stage) => plainStages[stage] === filedStages[stage])
      .toSorted(),
    [
      'run:tiny@dev/first',
      'run:tiny@dev/second',
      'run:tiny@test/first',
      'run:tiny@test/second',
    ],
  );
});
