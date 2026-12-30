import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { access, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { test } from '@testrig/parameterized';
import { DirFileSystem } from '@zukhruf/fs';

import { UmbrelaJudge } from '@capricious/assessor';
import { JsonQrelsLayout } from '@capricious/collections';

import { capricious } from './testing/capricious.ts';
import { git } from './testing/git.ts';
import { judgedRoot } from './testing/judged-root.ts';
import { writeJudgments } from './testing/judgments.ts';
import { lockedStages } from './testing/lock.ts';

const plain = 'judgeLayout: undefined';
// The texts of data/filed/, which only the judge reads.
const filed = `judgeLayout: () => new FiledLayout()`;

function collection(
  judgeLayout: string,
  {
    grades = "new HumanGrades({ relevance: 'graded' })",
    layout = '() => new JsonQrelsLayout()',
    splits = "['test']",
  } = {},
): string {
  return `import { fileURLToPath } from 'node:url';
import { BeirLayout, JsonQrelsLayout } from '@capricious/collections';
import { DirFileSystem } from '@zukhruf/fs';
import { CollectionLoader, HumanGrades, NoGrades } from '@capricious/cli/collection';

const data = (path: string) =>
  new DirFileSystem(fileURLToPath(new URL('../../data' + path, import.meta.url)));

class FiledLayout extends JsonQrelsLayout {
  override readTopics() {
    return super.readTopics(data('/filed'));
  }
  override toJSON() {
    return { format: 'json', folder: 'filed' } as const;
  }
}

export default new CollectionLoader(
  data(''),
  ${layout},
  ${grades},
  { ignoreIdenticalIds: false, splits: ${splits}, ${judgeLayout} },
);
`;
}

// Grades every request 2, and keeps the requests of its last batch in
// sent.json.
const judge = (model: string) => `import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Route, WaitForEnd } from '@zukhruf/batch';
import { UmbrelaJudge } from '@capricious/assessor';
import { FakeBatches } from '../../fake-batches.ts';

const at = (path) => fileURLToPath(new URL('../../' + path, import.meta.url));

class RecordedBatches extends FakeBatches {
  async doStartBatch(options) {
    await writeFile(at('sent.json'), JSON.stringify(options.requests));
    return super.doStartBatch(options);
  }
}

export default {
  prompt: new UmbrelaJudge(),
  sending: new WaitForEnd(
    new Route({
      api: new RecordedBatches({ folder: at('provider'), batches: [[2], [2]] }),
      model: '${model}',
    }),
  ),
  sampling: { kind: 'fixed' },
};
`;

// Finds d1 and d2 for each query. Each run adds the texts it was given to
// read.json, as one line.
const system = `import { appendFile } from 'node:fs/promises';

export default async function only({ corpus, queries }) {
  const documents = [];
  for await (const [, { text }] of corpus) documents.push(text);
  await appendFile(
    new URL('../../read.json', import.meta.url),
    JSON.stringify({ queries: [...queries.values()], documents }) + '\\n',
  );
  return {
    unavailable: [],
    retrieve: async () => ({
      passages: ['d1', 'd2'].map((id) => ({
        passage: { id, source: id, content: '' },
      })),
      failures: new Map(),
    }),
  };
}
`;

const evaluation = `import { NormalizedDcg } from '@zukhruf/evals/ranking';
import tiny from '../collections/tiny.ts';
import judge from '../judges/judge.ts';
import only from '../systems/only.ts';

export default {
  collection: tiny,
  systems: { only },
  depth: 2,
  pool: { depth: 2 },
  judge,
  measures: [new NormalizedDcg({ k: 10 })],
};
`;

const twoSystems = {
  'src/systems/again.ts': system,
  'src/evaluations/tiny-eval.ts': evaluation
    .replace('export default', "import again from '../systems/again.ts';\n\n$&")
    .replace('{ only }', '{ only, again }'),
};

const comparison = {
  ...twoSystems,
  'src/comparisons/pair.ts': `import evaluation from '../evaluations/tiny-eval.ts';

export default {
  evaluation,
  split: 'test',
  design: { kind: 'all-pairs', systems: ['only', 'again'], measures: ['nDCG@10'] },
  test: { resamples: 200, seed: 1 },
};
`,
};

// A root whose stages read a judge in each way: the decision holds out test, and
// the evaluation and the check read dev. People graded each pair that the
// systems find, so only judge-check sends a batch, which can take a poll.
const everyReader = (judgeLayout: string) => ({
  ...twoSystems,
  'data/qrels/dev.tsv': 'query-id\tcorpus-id\tscore\nq2\td1\t0\nq2\td2\t1\n',
  'data/qrels/test.tsv': 'query-id\tcorpus-id\tscore\nq2\td1\t0\nq2\td2\t1\n',
  'src/collections/tiny.ts': collection(judgeLayout, {
    grades: "new HumanGrades({ relevance: 'binary', relevanceLevel: 2 })",
    layout: '(split) => new BeirLayout({ split })',
    splits: "['dev', 'test']",
  }),
  'src/decisions/pick.ts': `import evaluation from '../evaluations/tiny-eval.ts';

export default {
  evaluation,
  selection: 'dev',
  confirm: {
    splits: ['test'],
    baseline: 'only',
    change: 'again',
    rule: { success: ['nDCG@10'], guardrails: [], secondaries: [] },
  },
  test: { resamples: 200, seed: 1 },
};
`,
  'src/checks/good.ts': `import tiny from '../collections/tiny.ts';
import judge from '../judges/judge.ts';

export default {
  judge,
  parts: [
    {
      collection: tiny,
      split: 'dev',
      pass: { falsePositives: { atMost: 0, of: 1 } },
    },
  ],
};
`,
});

function rows(texts: Readonly<Record<string, string>>): string {
  return Object.entries(texts)
    .map(([id, text]) => `${JSON.stringify({ _id: id, title: '', text })}\n`)
    .join('');
}

const filedCorpus = {
  d1: 'a pie, as filed',
  d2: 'a bread, as filed',
  d3: 'a tart, as filed',
};
const filedQueries = {
  q1: 'a fruit, as filed',
  q2: 'a yellow fruit, as filed',
  q3: 'a red fruit, as filed',
};

// People graded one pair of each query. data/filed/ is there with each
// layout, so the snapshot is one.
async function root(
  judgeLayout: string,
  files: Readonly<Record<string, string>> = {},
) {
  return judgedRoot({
    'data/qrels.json': '{"q1":{"d1":2},"q2":{"d2":0},"q3":{"d3":1}}\n',
    'data/filed/corpus.jsonl': rows(filedCorpus),
    'data/filed/queries.jsonl': rows(filedQueries),
    'src/collections/tiny.ts': collection(judgeLayout),
    'src/judges/judge.ts': judge('claude-haiku-5-5'),
    'src/systems/only.ts': system,
    'src/evaluations/tiny-eval.ts': evaluation,
    ...files,
  });
}

// The judge, then the score that reads its grades.
async function judgeAndScore(path: string): Promise<string> {
  const judged = await capricious('judge', 'tiny-eval', '--root', path);
  assert.equal(judged.exitCode, 0, judged.stderr);
  const scored = await capricious('score', 'tiny-eval', '--root', path);
  assert.equal(scored.exitCode, 0, scored.stderr);
  return scored.stdout + scored.stderr;
}

async function stagesOfEachReader(path: string) {
  // confirm asks git for the commit.
  await git(path, 'init', '--quiet');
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
  return lockedStages(path);
}

function hashed(canonical: object): string {
  return `sha256:${hash('sha256', JSON.stringify(canonical), 'hex')}`;
}

// With no d3 and no q2.
function filesWithGap() {
  const { d3: _, ...someDocuments } = filedCorpus;
  const { q2: __, ...someQueries } = filedQueries;
  return {
    'data/filed/corpus.jsonl': rows(someDocuments),
    'data/filed/queries.jsonl': rows(someQueries),
  };
}

void test("the judge's prompts hold the texts of judgeLayout, a system gets those of the collection, and score keeps each grade", async () => {
  // Arrange
  await using folder = await root(filed);

  // Act
  const scored = await judgeAndScore(folder.path);

  // Assert
  const sent = await readFile(join(folder.path, 'sent.json'), 'utf8');
  for (const text of ['a pie, as filed', 'a fruit, as filed'])
    assert.ok(sent.includes(text), text);
  for (const text of ['apple', 'banana', 'cherry'])
    assert.ok(!sent.includes(text), text);
  assert.deepEqual(
    JSON.parse(await readFile(join(folder.path, 'read.json'), 'utf8')),
    {
      queries: ['apple', 'banana', 'cherry'],
      documents: ['apple pie', 'banana bread', 'cherry tart'],
    },
  );
  // With the grades of people alone it is 0.3333.
  assert.ok(scored.includes('0.9557'), scored);
  assert.doesNotMatch(scored, /no one graded/);
});

void test("judge-check sends the texts of judgeLayout, and the agreement counts each of the check's grades", async () => {
  // Arrange
  await using folder = await root(filed);

  // Act
  const checked = await capricious(
    'judge-check',
    'tiny-eval',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(checked.exitCode, 0, checked.stderr);
  const sent = await readFile(join(folder.path, 'sent.json'), 'utf8');
  assert.ok(sent.includes('a tart, as filed'));
  assert.ok(!sent.includes('cherry'));
  assert.match(checked.stdout, /3 pairs/);
});

void test.each<{
  readonly command: readonly string[];
  readonly files?: Readonly<Record<string, string>>;
  readonly split?: string;
}>(
  [
    { command: ['judge', 'tiny-eval'] },
    { command: ['judge-check', 'tiny-eval'] },
    {
      command: ['judge-check', 'good'],
      files: everyReader(filed),
      split: 'dev',
    },
    // No judge check, whose estimate needs no run and would refuse it too.
    {
      command: ['plan'],
      files: {
        'src/collections/tiny.ts': collection(filed, {
          grades: 'new NoGrades()',
        }),
      },
    },
    { command: ['run', 'tiny-eval', '--limit', '1'] },
    { command: ['score', 'tiny-eval'] },
    { command: ['repro'] },
    { command: ['repro', 'score:tiny-eval@test'] },
    { command: ['compare', 'pair'], files: comparison },
    { command: ['report', 'pair'], files: comparison },
    { command: ['diff', 'pair'], files: comparison },
    { command: ['confirm', 'pick'], files: everyReader(filed) },
  ],
  ({ command, files, split = 'test' }) =>
    test(`${command.join(' ')} refuses a judgeLayout that lacks a text of its split, before a system or the judge is asked`, async () => {
      // Arrange
      await using folder = await root(filed, { ...filesWithGap(), ...files });

      // Act
      const result = await capricious(...command, '--root', folder.path);

      // Assert
      assert.equal(result.exitCode, 1, result.stdout);
      assert.ok(
        result.stderr.includes(
          `${join('src', 'collections', 'tiny.ts')} has 1 problem:\n- judgeLayout of the split ${split} reads no document "d3", which layout reads; a judge layout reads every query and document of its split (1 document, 1 query missing)`,
        ),
        result.stderr,
      );
      for (const file of ['provider', 'read.json'])
        await assert.rejects(access(join(folder.path, file)), {
          code: 'ENOENT',
        });
    }),
);

void test('run of an evaluation reads no judge, so it runs the systems beside a judgeLayout that lacks a text', async () => {
  // Arrange
  await using folder = await root(filed, filesWithGap());

  // Act
  const result = await capricious('run', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  await access(join(folder.path, 'read.json'));
});

void test('repro after a gap of the judgeLayout is filled runs each system once in all', async () => {
  // Arrange
  await using folder = await root(filed, filesWithGap());

  // Act
  const refused = await capricious('repro', '--root', folder.path);
  await writeFile(
    join(folder.path, 'data/filed/corpus.jsonl'),
    rows(filedCorpus),
  );
  await writeFile(
    join(folder.path, 'data/filed/queries.jsonl'),
    rows(filedQueries),
  );
  const filled = await capricious('repro', '--root', folder.path);

  // Assert
  assert.equal(refused.exitCode, 1, refused.stdout);
  assert.equal(filled.exitCode, 0, filled.stderr);
  const runs = await readFile(join(folder.path, 'read.json'), 'utf8');
  assert.equal(runs.trimEnd().split('\n').length, 1);
});

void test('a collection with no judgeLayout keeps the definition of its judge stage and finds each stored grade again', async () => {
  // Arrange
  await using folder = await root(plain, {
    // The model that writeJudgments writes the grades of.
    'src/judges/judge.ts': judge('none'),
  });
  await writeJudgments(
    folder.path,
    'output/judgments/tiny/test/judge/earlier.json',
    { q1: { d2: 1 }, q2: { d1: 2 }, q3: { d1: 2, d2: 1 } },
  );

  // Act
  const scored = await judgeAndScore(folder.path);

  // Assert
  await assert.rejects(access(join(folder.path, 'provider')), {
    code: 'ENOENT',
  });
  assert.doesNotMatch(scored, /hole/i);
  const stages = await lockedStages(folder.path);
  // The keys in the order of canonical JSON, whose hash the lock holds.
  const definition = {
    collection: {
      layout: new JsonQrelsLayout().toJSON(),
      snapshot: await new DirFileSystem(join(folder.path, 'data')).snapshot(),
    },
    pool: 2,
    prompt: new UmbrelaJudge().prompt,
    routes: [{ model: 'none', settings: {} }],
    sampling: { kind: 'fixed' },
  };
  assert.equal(stages['judge:tiny@test/judge']?.definition, hashed(definition));
});

void test('judgeLayout is in the definition of each stage that reads a judge, and not in that of a run; with none, each definition is as it was', async () => {
  // Arrange
  await using without = await root(plain, everyReader(plain));
  await using folder = await root(filed, everyReader(filed));

  // Act
  const [before, after] = await Promise.all([
    stagesOfEachReader(without.path),
    stagesOfEachReader(folder.path),
  ]);

  // Assert
  assert.deepEqual(
    Object.keys(before)
      .filter((stage) => before[stage]?.definition === after[stage]?.definition)
      .toSorted(),
    [
      'run:tiny@dev/again',
      'run:tiny@dev/only',
      'run:tiny@test/again',
      'run:tiny@test/only',
    ],
  );
  assert.deepEqual(Object.keys(after), Object.keys(before));
  // Each with its keys in the order of canonical JSON, whose hash the lock
  // holds.
  const snapshot = await new DirFileSystem(
    join(without.path, 'data'),
  ).snapshot();
  const split = (name: string) => ({
    layout: { format: 'beir', split: name },
    snapshot,
  });
  const request = {
    prompt: new UmbrelaJudge().prompt,
    routes: [{ model: 'claude-haiku-5-5', settings: {} }],
    sampling: { kind: 'fixed' },
  };
  const scale = { relevance: 'binary', relevanceLevel: 2 };
  const scoring = { measures: ['nDCG@10'], pool: 2, scale };
  const rule = { guardrails: [], secondaries: [], success: ['nDCG@10'] };
  const resampled = { resamples: 200, seed: 1 };
  const picked = { baseline: 'only', change: 'again' };
  const written = {
    'judge:tiny@dev/judge': { collection: split('dev'), pool: 2, ...request },
    'judge:tiny@test/judge': { collection: split('test'), pool: 2, ...request },
    'judge-check:tiny@dev/judge': { collection: split('dev'), ...request },
    'agreement:tiny@dev/judge': {
      collection: split('dev'),
      measures: null,
      ...request,
      scale,
      systems: ['only', 'again'],
    },
    'check:good': {
      collection: [split('dev')],
      parts: [
        {
          collection: 'tiny',
          pass: {
            marks: [{ atMost: 0, mistake: 'falsePositives', of: 1 }],
            relevanceLevel: 2,
          },
          scale,
          split: 'dev',
        },
      ],
      ...request,
    },
    'score:tiny-eval@dev': {
      collection: split('dev'),
      ignoreIdenticalIds: false,
      ...scoring,
    },
    'confirm:pick@test': {
      collection: split('test'),
      decision: {
        ...picked,
        evaluation: 'tiny-eval',
        rule,
        selection: 'dev',
        test: resampled,
      },
      declaration: hashed({
        ...picked,
        collection: 'tiny',
        evaluation: 'tiny-eval',
        rule,
        selection: 'dev',
        split: 'test',
        test: resampled,
      }),
      higherIsBetter: { 'nDCG@10': true },
      ignoreIdenticalIds: false,
      ...scoring,
    },
  };
  assert.deepEqual(
    Object.fromEntries(
      Object.keys(written).map((stage) => [stage, before[stage]?.definition]),
    ),
    Object.fromEntries(
      Object.entries(written).map(([stage, each]) => [stage, hashed(each)]),
    ),
  );
});
