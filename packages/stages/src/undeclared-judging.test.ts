import assert from 'node:assert/strict';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { TemporaryFiles } from '@zukhruf/fs';
import { Command } from '@zukhruf/process';

import { openRoot } from './index.ts';

const nodeModules = fileURLToPath(
  new URL('../../../node_modules', import.meta.url),
);

const decision = (
  change: string,
) => `import evaluation from '../evaluations/tiny-eval.ts';

export default {
  evaluation,
  selection: 'dev',
  confirm: {
    splits: ['test'],
    baseline: 'first',
    ${change}
    rule: { success: ['nDCG@10'], guardrails: [], secondaries: [] },
  },
  test: { resamples: 200, seed: 1 },
};
`;

const collection = (
  splits: string,
  layout: string,
) => `import { fileURLToPath } from 'node:url';
import { BeirLayout } from '@capricious/collections';
import { DirFileSystem } from '@zukhruf/fs';
import { CollectionLoader, HumanGrades } from '@capricious/declarations/collection';

export default new CollectionLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  (split) => new BeirLayout({ split: ${layout} }),
  new HumanGrades({ relevance: 'binary', relevanceLevel: 1 }),
  { ignoreIdenticalIds: false, splits: ${splits} },
);
`;

const evaluation = (
  collection: string,
) => `import { NormalizedDcg } from '@zukhruf/evals/ranking';
import collection from '../collections/${collection}.ts';
import judge from '../judges/judge.ts';
import first from '../systems/first.ts';

export default {
  collection,
  systems: { first, second: first },
  depth: 1,
  pool: { depth: 1 },
  judge,
  measures: [new NormalizedDcg({ k: 10 })],
};
`;

// People graded each pair that the systems return, so a confirm needs no judge.
const declared = {
  'package.json': '{"type":"module","private":true}\n',
  'data/corpus.jsonl': '{"_id":"d1","title":"","text":"apple pie"}\n',
  'data/queries.jsonl':
    '{"_id":"q1","text":"apple"}\n{"_id":"q2","text":"pie"}\n',
  'data/qrels/dev.tsv': 'query-id\tcorpus-id\tscore\nq1\td1\t1\n',
  'data/qrels/test.tsv': 'query-id\tcorpus-id\tscore\nq2\td1\t1\n',
  'src/collections/tiny.ts': collection("['dev', 'test']", 'split'),
  'src/systems/first.ts': `export default async function first() {
  return {
    unavailable: [],
    retrieve: async () => ({
      passages: [{ passage: { id: 'd1', source: 'd1', content: '' } }],
      failures: new Map(),
    }),
  };
}
`,
  'src/judges/judge.ts': `import { Route, WaitForEnd } from '@zukhruf/batch';
import { UmbrelaJudge } from '@capricious/assessor';

export default {
  prompt: new UmbrelaJudge(),
  sending: new WaitForEnd(new Route({
    api: { provider: 'anthropic.batch', doStartBatch() {} },
    model: 'claude-haiku-5-5',
  })),
  sampling: { kind: 'fixed' },
};
`,
  'src/evaluations/tiny-eval.ts': evaluation('tiny'),
};

async function temporaryRoot(files: Readonly<Record<string, string>>) {
  await using resources = new AsyncDisposableStack();
  const folder = resources.use(
    await new TemporaryFiles().directory('undeclared-', {
      files: { ...declared, ...files },
    }),
  );
  await symlink(nodeModules, join(folder.path, 'node_modules'), 'junction');
  resources.move();
  return folder;
}

void test('the plan of a root gives the paid files of each stage that it does not declare, by the stage, with every decision that holds the split out; the plan of one declaration gives none', async () => {
  // Arrange: the batch of dev is of a stage that the root declares.
  const record = 'output/.journal/tiny/test/judgments/judge.batch.json';
  const journal = 'output/.journal/tiny/test/judgments/judge.jsonl';
  const gone = 'output/.journal/tiny/dev/judge-checks/gone.jsonl';
  const goneHeldOut = 'output/.journal/tiny/test/judge-checks/gone.jsonl';
  await using folder = await temporaryRoot({
    'src/decisions/one.ts': decision(''),
    'src/decisions/two.ts': decision(''),
    [record]: '{}',
    [journal]: '',
    [gone]: '',
    [goneHeldOut]: '',
    'output/.journal/tiny/dev/judgments/judge.batch.json': '{}',
  });
  const root = await openRoot(folder.path);

  // Act
  const whole = await root.plan({ kind: 'root' }, 'check');
  const ofOne = await root.plan(
    { kind: 'declaration', name: 'tiny-eval' },
    'check',
  );

  // Assert
  const held = {
    kind: 'held-out',
    decisions: ['one', 'two'].map((name) => ({
      name,
      file: join(folder.path, `src/decisions/${name}.ts`),
    })),
  };
  assert.deepEqual(whole.undeclared, [
    {
      stage: 'judge-check:tiny@dev/gone',
      left: { kind: 'journal', journal: join(folder.path, gone) },
      reason: { kind: 'not-declared' },
    },
    {
      stage: 'judge-check:tiny@test/gone',
      left: { kind: 'journal', journal: join(folder.path, goneHeldOut) },
      reason: held,
    },
    {
      stage: 'judge:tiny@test/judge',
      left: {
        kind: 'batch',
        records: [join(folder.path, record)],
        journal: join(folder.path, journal),
      },
      reason: held,
    },
  ]);
  assert.deepEqual(ofOne.undeclared, []);
});

void test('a confirmed split is confirmed for the judge and the judge check of each collection and split name over its data, a deleted judge too', async () => {
  // Arrange: the split final of same is the split test of tiny.
  const journals = [
    'output/.journal/same/final/judge-checks/judge.jsonl',
    'output/.journal/same/final/judgments/judge.jsonl',
    'output/.journal/tiny/test/judgments/gone.jsonl',
    'output/.journal/tiny/test/judgments/judge.jsonl',
  ];
  await using folder = await temporaryRoot({
    'src/collections/same.ts': collection("['final']", "'test'"),
    'src/evaluations/same-eval.ts': evaluation('same'),
    'src/decisions/pick.ts': decision("change: 'second',"),
  });
  const init = await new Command('git', ['init', '--quiet', folder.path], {
    env: process.env,
    clock: globalThis,
  }).run();
  assert.equal(init.exitCode, 0, init.stderr);
  const confirming = await openRoot(folder.path);
  const events = await Array.fromAsync(
    confirming.confirm(
      'pick',
      { workers: 1, concurrency: 1 },
      new AbortController().signal,
    ),
  );
  assert.ok(events.some(({ type }) => type === 'record-written'));
  for (const journal of journals) {
    await mkdir(join(folder.path, dirname(journal)), { recursive: true });
    await writeFile(join(folder.path, journal), '');
  }

  // Act
  const root = await openRoot(folder.path);
  const { undeclared } = await root.plan({ kind: 'root' }, 'check');

  // Assert
  const pick = {
    name: 'pick',
    file: join(folder.path, 'src/decisions/pick.ts'),
  };
  assert.deepEqual(
    undeclared.map(({ stage, reason }) => ({ stage, reason })),
    [
      'judge-check:same@final/judge',
      'judge:same@final/judge',
      'judge:tiny@test/gone',
      'judge:tiny@test/judge',
    ].map((stage) => ({
      stage,
      reason: { kind: 'confirmed', decision: pick },
    })),
  );
});
