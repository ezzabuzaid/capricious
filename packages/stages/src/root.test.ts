import assert from 'node:assert/strict';
import {
  chmod,
  cp,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { devNull } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { test } from '@testrig/parameterized';
import { FileNotFoundError, TemporaryFiles } from '@zukhruf/fs';
import { StageFailedError, StagesFailedError } from '@zukhruf/incremental';
import { Command, ExitError } from '@zukhruf/process';
import { waitFor } from '@zukhruf/testing/async';

import { DeclarationError, UnknownNameError } from '@capricious/declarations';

import {
  ChangeNotSetError,
  FileContentError,
  UnresolvedOperandError,
} from './errors.ts';
import type { SmokeEvent, StagesEvent } from './events.ts';
import { type Root, openRoot, surveyRoot } from './root.ts';

// The bin's tests see every line the engine's events print; these see what
// only a host of Root sees.

const nodeModules = fileURLToPath(
  new URL('../../../node_modules', import.meta.url),
);

const parallelism = { workers: 1, concurrency: 1 } as const;

// A tiny collection that people graded in full, one system and one
// evaluation with no judge.
const files: Record<string, string> = {
  'package.json': '{"type":"module","private":true}\n',
  'data/corpus.jsonl': [
    '{"_id":"d1","title":"","text":"apple pie"}',
    '{"_id":"d2","title":"","text":"banana bread"}',
    '',
  ].join('\n'),
  'data/queries.jsonl': [
    '{"_id":"q1","text":"apple"}',
    '{"_id":"q2","text":"banana"}',
    '',
  ].join('\n'),
  'data/qrels.json': '{"q1":{"d1":2,"d2":0},"q2":{"d1":0,"d2":2}}\n',
  'src/collections/tiny.ts': `import { fileURLToPath } from 'node:url';
import { JsonQrelsLayout } from '@capricious/collections';
import { DirFileSystem } from '@zukhruf/fs';
import { CollectionLoader, HumanGrades } from '@capricious/declarations/collection';

export default new CollectionLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  () => new JsonQrelsLayout(),
  new HumanGrades({ relevance: 'graded' }),
  { ignoreIdenticalIds: false, splits: ['test'] },
);
`,
  'src/systems/words.ts': `export default async function words(collection) {
  return {
    unavailable: [],
    retrieve: async (query) => ({
      passages: (await Array.fromAsync(collection.corpus))
        .map(([id, doc]) => ({
          passage: { id, source: id, content: doc.text },
          score: doc.text.includes(query) ? 2 : 1,
        }))
        .toSorted((a, b) => b.score - a.score),
      failures: new Map(),
    }),
  };
}
`,
  'src/evaluations/tiny-eval.ts': `import { NormalizedDcg } from '@zukhruf/evals/ranking';
import tiny from '../collections/tiny.ts';
import words from '../systems/words.ts';

export default {
  collection: tiny,
  systems: { words },
  depth: 2,
  measures: [new NormalizedDcg({ k: 10 })],
};
`,
};

async function root() {
  const folder = await new TemporaryFiles().directory('root-', { files });
  // The declarations import the workspace's packages, which Node finds
  // through node_modules beside them.
  await symlink(nodeModules, join(folder.path, 'node_modules'), 'junction');
  return folder;
}

// Neither the user's nor the system's git config: no hook and no signing.
async function git(folder: string, ...args: string[]): Promise<void> {
  const run = await new Command('git', args, {
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: devNull,
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
    clock: globalThis,
    cwd: folder,
  }).run();
  if (run.exitCode !== 0) throw new ExitError(`git ${args.join(' ')}`, run);
}

void test("surveyRoot gives an error of each declaration that does not load, and an evaluation's own error is the cause of each that fails through it", async () => {
  // Arrange
  await using folder = await root();
  const src = join(folder.path, 'src');
  const file = {
    evaluation: join(src, 'evaluations/tiny-eval.ts'),
    a: join(src, 'comparisons/a.ts'),
    b: join(src, 'comparisons/b.ts'),
    decision: join(src, 'decisions/pick.ts'),
  };
  await writeFile(
    file.evaluation,
    (await readFile(file.evaluation, 'utf8')).replace('depth: 2', 'depth: 0'),
  );
  await mkdir(dirname(file.a));
  await mkdir(dirname(file.decision));
  const comparison = `import evaluation from '../evaluations/tiny-eval.ts';

export default {
  evaluation,
  design: { kind: 'many-to-one', baseline: 'words', changes: ['others'], primary: 'nDCG@10', secondaries: [] },
  test: { resamples: 100, seed: 1 },
};
`;
  await writeFile(file.a, comparison);
  await writeFile(file.b, comparison);
  await writeFile(
    file.decision,
    `import evaluation from '../evaluations/tiny-eval.ts';

export default {
  evaluation,
  selection: 'dev',
  confirm: {
    splits: ['test'],
    baseline: 'words',
    rule: { success: ['nDCG@10'], guardrails: [], secondaries: [] },
  },
  test: { resamples: 100, seed: 1 },
};
`,
  );

  // Act
  const { failed } = await surveyRoot(folder.path);

  // Assert
  const errors: readonly unknown[] = failed?.errors ?? [];
  const [evaluation, ...others] = errors;
  assert.ok(evaluation instanceof DeclarationError);
  assert.equal(evaluation.file, file.evaluation);
  assert.deepEqual(
    others.map((error) => error instanceof DeclarationError && error.file),
    [file.a, file.b, file.decision],
  );
  for (const error of others)
    assert.equal(Error.isError(error) && error.cause, evaluation);
});

void test('plan gives no step for a stage that cannot run now, and one Blocked whose reason is the error that says why', async () => {
  // Arrange
  await using folder = await root();
  await mkdir(join(folder.path, 'src/comparisons'));
  await writeFile(
    join(folder.path, 'src/comparisons/words-vs-v1.ts'),
    `import evaluation from '../evaluations/tiny-eval.ts';

export default {
  evaluation,
  design: { kind: 'many-to-one', baseline: { system: 'words', at: 'v1' }, changes: ['words'], primary: 'nDCG@10', secondaries: [] },
  test: { resamples: 100, seed: 1 },
};
`,
  );
  await git(folder.path, 'init', '--quiet');
  await git(folder.path, 'commit', '--quiet', '--allow-empty', '-m', 'empty');
  await git(folder.path, 'tag', 'v1');
  const loaded = await openRoot(folder.path);

  // Act
  const plan = await loaded.plan({ kind: 'root' }, 'estimate');

  // Assert
  const blocked = ['compare:words-vs-v1', 'report:words-vs-v1'];
  assert.deepEqual(
    plan.steps.filter(({ stage }) => blocked.includes(stage)),
    [],
  );
  assert.deepEqual(
    plan.blocked.map(({ stage, trigger }) => ({ stage, trigger })),
    blocked.map((stage) => ({ stage, trigger: 'automatic' })),
  );
  for (const { reason } of plan.blocked)
    assert.ok(reason instanceof UnresolvedOperandError, reason.message);
});

void test("plan names the missing key of a judge's counter as the reason that its pairs are not counted", async () => {
  // Arrange: people graded one document of each query, so each query leaves
  // the judge one pair to grade and one to check. The counter throws what
  // AnthropicTokenCounter throws with no key, whatever key the process has.
  await using folder = await root();
  await writeFile(
    join(folder.path, 'data/qrels.json'),
    '{"q1":{"d1":2},"q2":{"d2":2}}\n',
  );
  await mkdir(join(folder.path, 'src/judges'));
  await writeFile(
    join(folder.path, 'src/judges/judge.ts'),
    `import { LoadAPIKeyError } from 'ai';
import { Route, WaitForEnd } from '@zukhruf/batch';
import { UmbrelaJudge } from '@capricious/assessor';

export default {
  prompt: new UmbrelaJudge(),
  sending: new WaitForEnd(new Route({
    api: { provider: 'anthropic.batch', doStartBatch() {} },
    model: 'claude-haiku-5-5',
    counter: {
      async count() {
        throw new LoadAPIKeyError({ message: 'Anthropic API key is missing.' });
      },
    },
  })),
  sampling: { kind: 'fixed' },
};
`,
  );
  await writeFile(
    join(folder.path, 'src/evaluations/tiny-eval.ts'),
    `import { NormalizedDcg } from '@zukhruf/evals/ranking';
import tiny from '../collections/tiny.ts';
import judge from '../judges/judge.ts';
import words from '../systems/words.ts';

export default {
  collection: tiny,
  systems: { words },
  depth: 2,
  pool: { depth: 2 },
  judge,
  measures: [new NormalizedDcg({ k: 10 })],
};
`,
  );
  const loaded = await openRoot(folder.path);
  await Array.fromAsync(
    loaded.run(
      { stage: 'run', evaluation: 'tiny-eval' },
      parallelism,
      new AbortController().signal,
    ),
  );

  // Act
  const plan = await loaded.plan({ kind: 'root' }, 'estimate');

  // Assert
  const notCounted = {
    status: 'not-counted',
    pairs: 2,
    reason: 'Anthropic API key is missing.',
  };
  assert.deepEqual(
    plan.steps.flatMap((step) =>
      'estimate' in step
        ? [{ stage: step.stage, estimate: step.estimate }]
        : [],
    ),
    [
      { stage: 'judge:tiny@test/judge', estimate: notCounted },
      { stage: 'judge-check:tiny@test/judge', estimate: notCounted },
    ],
  );
});

void test('plan of a decision with a guardrail, no success measure and no change names the leader on the guardrail measure', async () => {
  // Arrange
  await using folder = await root();
  const collectionFile = join(folder.path, 'src/collections/tiny.ts');
  const collection = await readFile(collectionFile, 'utf8');
  // Each split has its own file of grades: two splits of one layout are the
  // same data, so the selection split would be held out too.
  await writeFile(
    collectionFile,
    collection
      .replace(
        '() => new JsonQrelsLayout()',
        '(split) => new BeirLayout({ split })',
      )
      .replace('JsonQrelsLayout', 'BeirLayout')
      .replace("splits: ['test']", "splits: ['dev', 'test']"),
  );
  await mkdir(join(folder.path, 'data/qrels'));
  for (const split of ['dev', 'test'])
    await writeFile(
      join(folder.path, 'data/qrels', `${split}.tsv`),
      'query-id\tcorpus-id\tscore\nq1\td1\t2\nq1\td2\t0\nq2\td1\t0\nq2\td2\t2\n',
    );
  await writeFile(
    join(folder.path, 'src/systems/reverse.ts'),
    `import words from './words.ts';

export default async function reverse(collection) {
  const { retrieve, unavailable } = await words(collection);
  return {
    unavailable,
    retrieve: async (query) => {
      const { passages, failures } = await retrieve(query);
      return {
        passages: passages
          .map(({ passage, score }) => ({ passage, score: 3 - score }))
          .toReversed(),
        failures,
      };
    },
  };
}
`,
  );
  // The leader is the second system, so a leader that is only the first one
  // scored fails the test.
  await writeFile(
    join(folder.path, 'src/evaluations/tiny-eval.ts'),
    `import { NormalizedDcg } from '@zukhruf/evals/ranking';
import tiny from '../collections/tiny.ts';
import reverse from '../systems/reverse.ts';
import words from '../systems/words.ts';

export default {
  collection: tiny,
  systems: { reverse, words },
  depth: 2,
  measures: [new NormalizedDcg({ k: 10 })],
};
`,
  );
  await mkdir(join(folder.path, 'src/decisions'));
  await writeFile(
    join(folder.path, 'src/decisions/pick.ts'),
    `import evaluation from '../evaluations/tiny-eval.ts';

export default {
  evaluation,
  selection: 'dev',
  confirm: {
    splits: ['test'],
    baseline: 'reverse',
    rule: {
      success: [],
      guardrails: [{ measure: 'nDCG@10', margin: { absolute: 0.1 } }],
      secondaries: [],
    },
  },
  test: { resamples: 100, seed: 1 },
};
`,
  );
  const loaded = await openRoot(folder.path);
  await Array.fromAsync(
    loaded.run(
      { stage: 'score', evaluation: 'tiny-eval' },
      parallelism,
      new AbortController().signal,
    ),
  );

  // Act
  const plan = await loaded.plan({ kind: 'root' }, 'check');

  // Assert
  const [blocked, ...others] = plan.blocked;
  assert.deepEqual(others, []);
  assert.equal(blocked?.stage, 'confirm:pick@test');
  assert.ok(blocked.reason instanceof ChangeNotSetError);
  assert.equal(
    blocked.reason.message,
    'confirm.change is not set; on dev the leader on nDCG@10 is words',
  );
});

// The root with the decision pick between two names of one system, whose
// held-out split is test.
async function heldOutRoot(more: Readonly<Record<string, string>> = {}) {
  await using resources = new AsyncDisposableStack();
  const folder = resources.use(await root());
  const written = {
    'src/collections/tiny.ts': `import { fileURLToPath } from 'node:url';
import { BeirLayout } from '@capricious/collections';
import { DirFileSystem } from '@zukhruf/fs';
import { CollectionLoader, HumanGrades } from '@capricious/declarations/collection';

export default new CollectionLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  (split) => new BeirLayout({ split }),
  new HumanGrades({ relevance: 'graded' }),
  { ignoreIdenticalIds: false, splits: ['dev', 'test'] },
);
`,
    'data/qrels/dev.tsv': 'query-id\tcorpus-id\tscore\nq1\td1\t2\n',
    'data/qrels/test.tsv': 'query-id\tcorpus-id\tscore\nq2\td2\t2\n',
    'src/evaluations/tiny-eval.ts': `import { NormalizedDcg } from '@zukhruf/evals/ranking';
import tiny from '../collections/tiny.ts';
import words from '../systems/words.ts';

export default {
  collection: tiny,
  systems: { words, other: words },
  depth: 2,
  measures: [new NormalizedDcg({ k: 10 })],
};
`,
    'src/decisions/pick.ts': holdsOut('words', 'other'),
    ...more,
  };
  for (const [path, text] of Object.entries(written)) {
    await mkdir(dirname(join(folder.path, path)), { recursive: true });
    await writeFile(join(folder.path, path), text);
  }
  resources.move();
  return folder;
}

const holdsOut = (baseline: string, change: string) =>
  `import evaluation from '../evaluations/tiny-eval.ts';

export default {
  evaluation,
  selection: 'dev',
  confirm: {
    splits: ['test'],
    baseline: '${baseline}',
    change: '${change}',
    rule: { success: ['nDCG@10'], guardrails: [], secondaries: [] },
  },
  test: { resamples: 100, seed: 1 },
};
`;

void test('plan gives no step of a held-out split while a decision record is cut short, and one Blocked whose reason is a FileContentError that names the record', async () => {
  // Arrange
  await using folder = await heldOutRoot();
  const record = 'output/decisions/pick/test.0123456789abcdef.json';
  await mkdir(join(folder.path, dirname(record)), { recursive: true });
  await writeFile(
    join(folder.path, record),
    '{\n  "name": "pick",\n  "confirmation": {\n    "coll',
  );
  const loaded = await openRoot(folder.path);

  // Act
  const plan = await loaded.plan({ kind: 'root' }, 'estimate');

  // Assert
  assert.deepEqual(
    plan.steps.map(({ stage }) => stage),
    ['run:tiny@dev/words', 'run:tiny@dev/other', 'score:tiny-eval@dev'],
  );
  const [blocked, ...others] = plan.blocked;
  assert.deepEqual(others, []);
  assert.equal(blocked?.stage, 'confirm:pick@test');
  assert.equal(blocked.trigger, 'manual');
  assert.ok(blocked.reason instanceof FileContentError);
  assert.equal(blocked.reason.file, record);
});

void test.each(
  [
    {
      entry: 'a link to itself',
      make: (path: string) => symlink('pick', path),
      says: 'a link that leads to itself, or through too many links, is in place of this folder',
    },
    {
      entry: 'a link that leads to nothing',
      make: (path: string) => symlink('gone', path),
      says: 'a link that leads to nothing is in place of this folder',
    },
    {
      entry: 'a folder with no permission',
      make: async (path: string, resources: AsyncDisposableStack) => {
        await mkdir(path);
        await chmod(path, 0);
        resources.defer(() => chmod(path, 0o755));
      },
      says: 'you have no permission to read this folder',
      // Root reads a folder of any mode.
      options: { skip: process.getuid?.() === 0 },
    },
    {
      entry: 'a file',
      make: (path: string) => writeFile(path, ''),
      says: 'is no folder, so it can hold no record',
    },
  ],
  ({ entry, make, says, options = {} }) =>
    test(
      `plan gives a Blocked of a held-out split while ${entry} is in place of the folder of its decision, and its reason is a FileContentError that names the folder and says so`,
      options,
      async () => {
        // Arrange
        await using resources = new AsyncDisposableStack();
        const folder = resources.use(await heldOutRoot());
        const decision = 'output/decisions/pick';
        await mkdir(join(folder.path, dirname(decision)), { recursive: true });
        await make(join(folder.path, decision), resources);
        const loaded = await openRoot(folder.path);

        // Act
        const plan = await loaded.plan({ kind: 'root' }, 'estimate');

        // Assert
        const [blocked, ...others] = plan.blocked;
        assert.deepEqual(others, []);
        assert.equal(blocked?.stage, 'confirm:pick@test');
        assert.ok(blocked.reason instanceof FileContentError);
        assert.equal(blocked.reason.file, decision);
        assert.ok(
          blocked.reason.message.startsWith(`${decision}: ${says}`),
          blocked.reason.message,
        );
      },
    ),
);

void test('a second decision on a held-out split is refused as spent with GIT_LITERAL_PATHSPECS=1 in the environment, when only git holds the record', async () => {
  // Arrange
  await using folder = await heldOutRoot({
    '.gitignore': '/node_modules\n',
    'src/decisions/twin.ts': holdsOut('other', 'words'),
  });
  await git(folder.path, 'init', '--quiet');
  await Array.fromAsync(
    (await openRoot(folder.path)).confirm(
      'pick',
      parallelism,
      new AbortController().signal,
    ),
  );
  await git(folder.path, 'add', '--all');
  await git(folder.path, 'commit', '--quiet', '--message', 'confirm pick');
  await rm(join(folder.path, 'output/decisions'), { recursive: true });
  // A host of its own, as the environment is that of the whole process.
  const host = `const { openRoot } = await import(${JSON.stringify(import.meta.resolve('./root.ts'))});
const root = await openRoot(${JSON.stringify(folder.path)});
try {
  await Array.fromAsync(root.confirm('twin', ${JSON.stringify(parallelism)}, new AbortController().signal));
} catch ({ blocked: [{ reason }] }) {
  console.log(reason.name + ': ' + reason.message);
}
`;

  // Act
  const second = await new Command(
    process.execPath,
    ['--input-type=module', '--eval', host],
    {
      env: { ...process.env, GIT_LITERAL_PATHSPECS: '1' },
      clock: globalThis,
    },
  ).run();

  // Assert
  assert.ok(
    second.stdout.startsWith(
      "SpentSplitError: split 'test' of tiny is spent: decision pick confirmed tiny@test at ",
    ),
    second.output,
  );
});

void test.each(
  [
    {
      lookup: 'a score',
      kinds: ['evaluation'],
      known: ['tiny-eval'],
      message: 'has no evaluation "nope"; it has: tiny-eval',
      act: (loaded: Root, signal: AbortSignal) =>
        Array.fromAsync(
          loaded.run(
            { stage: 'score', evaluation: 'nope' },
            parallelism,
            signal,
          ),
        ),
    },
    {
      lookup: 'a compare',
      kinds: ['comparison'],
      known: [],
      message: 'has no comparison "nope"; it has: none',
      act: (loaded: Root, signal: AbortSignal) =>
        Array.fromAsync(
          loaded.run(
            { stage: 'compare', comparison: 'nope' },
            parallelism,
            signal,
          ),
        ),
    },
    {
      lookup: 'a confirm',
      kinds: ['decision'],
      known: [],
      message: 'has no decision "nope"; it has: none',
      act: (loaded: Root, signal: AbortSignal) =>
        Array.fromAsync(loaded.confirm('nope', parallelism, signal)),
    },
    {
      lookup: 'a judge-check',
      kinds: ['evaluation', 'check'],
      known: ['tiny-eval'],
      message: 'has no evaluation and no check "nope"; it has: tiny-eval',
      act: (loaded: Root, signal: AbortSignal) =>
        Array.fromAsync(
          loaded.run(
            { stage: 'judge-check', name: 'nope' },
            parallelism,
            signal,
          ),
        ),
    },
    {
      lookup: 'a plan',
      kinds: ['evaluation', 'comparison', 'decision', 'check'],
      known: ['tiny-eval'],
      message:
        'has no evaluation, no comparison, no decision and no check "nope"; it has: tiny-eval',
      act: (loaded: Root) =>
        loaded.plan({ kind: 'declaration', name: 'nope' }, 'check'),
    },
  ] as const,
  ({ lookup, kinds, known, message, act }) =>
    test(`${lookup} of an unknown name rejects with an UnknownNameError that gives the kinds it was looked up in`, async () => {
      // Arrange
      await using folder = await root();
      const loaded = await openRoot(folder.path);

      // Act
      const result = act(loaded, new AbortController().signal);

      // Assert
      await assert.rejects(result, (error) => {
        assert.ok(error instanceof UnknownNameError);
        assert.equal(error.message, `${join(folder.path, 'src')} ${message}`);
        assert.deepEqual(error.kinds, kinds);
        assert.equal(error.declaration, 'nope');
        assert.deepEqual(error.known, known);
        return true;
      });
    }),
);

void test('an abort ends the event stream of a run with the reason of the signal', async () => {
  // Arrange
  await using folder = await root();
  const loaded = await openRoot(folder.path);
  const reason = new Error('stopped by the host');

  // Act
  const events = loaded.run(
    { stage: 'score', evaluation: 'tiny-eval' },
    parallelism,
    AbortSignal.abort(reason),
  );

  // Assert
  await assert.rejects(Array.fromAsync(events), (error) => error === reason);
});

void test('each path that an event of a run names is absolute', async () => {
  // Arrange
  await using folder = await root();
  const loaded = await openRoot(folder.path);

  // Act
  const events: StagesEvent[] = await Array.fromAsync(
    loaded.run(
      { stage: 'score', evaluation: 'tiny-eval' },
      parallelism,
      new AbortController().signal,
    ),
  );

  // Assert
  const paths = events.flatMap((event) =>
    'path' in event ? [{ type: event.type, path: event.path }] : [],
  );
  assert.deepEqual(
    paths.map(({ type }) => type),
    ['run-written', 'speed-written', 'scores-written', 'coverage-written'],
  );
  for (const { path } of paths) assert.ok(isAbsolute(path), path);
});

void test('a run stage whose queries fail gives them all in one event, with how many its error leaves out, then the event of its failure, and then the run rejects', async () => {
  // Arrange
  await using folder = await root();
  const ids = Array.from({ length: 21 }, (_, at) => `q${at + 1}`);
  await writeFile(
    join(folder.path, 'data/queries.jsonl'),
    ids.map((_id) => `${JSON.stringify({ _id, text: 'apple' })}\n`).join(''),
  );
  // The layout leaves out a query with no grade.
  await writeFile(
    join(folder.path, 'data/qrels.json'),
    JSON.stringify(Object.fromEntries(ids.map((id) => [id, { d1: 2 }]))),
  );
  await writeFile(
    join(folder.path, 'src/systems/words.ts'),
    `export default async function words() {
  return {
    unavailable: [],
    retrieve: async () => ({
      passages: [{ passage: { id: 'x', source: 'x', content: '' }, score: 1 }],
      failures: new Map(),
    }),
  };
}
`,
  );
  const loaded = await openRoot(folder.path);
  const told: StagesEvent[] = [];

  // Act
  const reading = (async () => {
    for await (const event of loaded.run(
      { stage: 'run', evaluation: 'tiny-eval' },
      parallelism,
      new AbortController().signal,
    ))
      if (event.type === 'queries-failed' || event.type === 'failed')
        told.push(event);
  })();

  // Assert
  await assert.rejects(reading, {
    message: 'The stage "run:tiny@test/words" failed',
  });
  const [queriesFailed, failed, ...others] = told;
  assert.equal(failed?.type, 'failed');
  assert.deepEqual(others, []);
  assert.deepEqual(queriesFailed, {
    type: 'queries-failed',
    stage: 'run:tiny@test/words',
    queries: new Map(
      ids.map((id) => [
        id,
        '1 of 1 passages come from documents the corpus does not hold, the first "x": a run ranks documents of the corpus, so give each passage the id of its document as its source',
      ]),
    ),
    unlisted: 1,
  });
});

// The root with the systems in place of its one system, each as the statements
// that its module runs before it returns, in the order of the declaration.
async function systemsRoot(systems: Readonly<Record<string, string>>) {
  const folder = await root();
  const names = Object.keys(systems);
  for (const [name, statements] of Object.entries(systems))
    await writeFile(
      join(folder.path, `src/systems/${name}.ts`),
      `import { setTimeout } from 'node:timers/promises';
import { DirFileSystem } from '@zukhruf/fs';

export default async function ${name}() {
  ${statements}
  return {
    unavailable: [],
    retrieve: async () => ({
      passages: [{ passage: { id: 'd1', source: 'd1', content: '' }, score: 1 }],
      failures: new Map(),
    }),
  };
}
`,
    );
  await writeFile(
    join(folder.path, 'src/evaluations/tiny-eval.ts'),
    `import { NormalizedDcg } from '@zukhruf/evals/ranking';
import tiny from '../collections/tiny.ts';
${names.map((name) => `import ${name} from '../systems/${name}.ts';`).join('\n')}

export default {
  collection: tiny,
  systems: { ${names.join(', ')} },
  depth: 2,
  measures: [new NormalizedDcg({ k: 10 })],
};
`,
  );
  return folder;
}

const readsMissingFile =
  "await new DirFileSystem('/none').open('missing.txt');";

// What a host sees of the stages of a run, and the error that ends it.
async function outcome(events: AsyncIterable<StagesEvent>) {
  const seen: string[] = [];
  try {
    for await (const event of events)
      if (
        event.type === 'start' ||
        event.type === 'done' ||
        event.type === 'failed' ||
        event.type === 'upstream-failed'
      )
        seen.push(`${event.type} ${event.stage}`);
  } catch (error) {
    return { seen, error };
  }
  return { seen, error: undefined };
}

void test('a score with one system that cannot run runs the other system, names the stage that did not start and rejects at the end with the one failure', async () => {
  // Arrange
  await using folder = await systemsRoot({ bad: readsMissingFile, fine: '' });
  const loaded = await openRoot(folder.path);

  // Act
  const { seen, error } = await outcome(
    loaded.run(
      { stage: 'score', evaluation: 'tiny-eval' },
      parallelism,
      new AbortController().signal,
    ),
  );

  // Assert
  assert.deepEqual(seen, [
    'start run:tiny@test/bad',
    'failed run:tiny@test/bad',
    'start run:tiny@test/fine',
    'done run:tiny@test/fine',
    'upstream-failed score:tiny-eval@test',
  ]);
  assert.ok(error instanceof StageFailedError);
  assert.equal(error.stage, 'run:tiny@test/bad');
});

void test('a run with two systems that cannot run rejects with their count and each failure, in run order', async () => {
  // Arrange
  await using folder = await systemsRoot({
    bad: readsMissingFile,
    fine: '',
    worse: readsMissingFile,
  });
  const loaded = await openRoot(folder.path);

  // Act
  const { error } = await outcome(
    loaded.run(
      { stage: 'run', evaluation: 'tiny-eval' },
      parallelism,
      new AbortController().signal,
    ),
  );

  // Assert
  assert.ok(error instanceof StagesFailedError);
  assert.equal(error.message, '2 stages failed');
  assert.deepEqual(
    error.errors.map(({ stage }) => stage),
    ['run:tiny@test/bad', 'run:tiny@test/worse'],
  );
});

void test('a repro of every stage that cannot read the lock again after a failure rejects with the failure and the error of the lock', async () => {
  // Arrange
  await using folder = await systemsRoot({
    bad: `const { writeFile } = await import('node:fs/promises');
  await writeFile(new URL('../../capricious.lock.json', import.meta.url), 'spoiled');
  ${readsMissingFile}`,
  });
  const loaded = await openRoot(folder.path);

  // Act
  const { error } = await outcome(
    loaded.reproduce(
      { kind: 'every' },
      parallelism,
      new AbortController().signal,
    ),
  );

  // Assert
  assert.ok(error instanceof AggregateError);
  const errors: readonly unknown[] = error.errors;
  const [failure, unreadable, ...others] = errors;
  assert.ok(failure instanceof StageFailedError);
  assert.equal(failure.stage, 'run:tiny@test/bad');
  assert.ok(Error.isError(unreadable));
  assert.match(unreadable.message, /capricious\.lock\.json is not JSON/);
  assert.deepEqual(others, []);
});

void test('a bug in a system ends the run at once, with the failure before it, and no later system starts', async () => {
  // Arrange
  await using folder = await systemsRoot({
    bad: readsMissingFile,
    buggy: "throw new TypeError('a bug');",
    fine: '',
  });
  const loaded = await openRoot(folder.path);

  // Act
  const { seen, error } = await outcome(
    loaded.run(
      { stage: 'run', evaluation: 'tiny-eval' },
      parallelism,
      new AbortController().signal,
    ),
  );

  // Assert
  assert.deepEqual(seen, [
    'start run:tiny@test/bad',
    'failed run:tiny@test/bad',
    'start run:tiny@test/buggy',
    'failed run:tiny@test/buggy',
  ]);
  assert.ok(error instanceof StagesFailedError);
  assert.deepEqual(
    error.errors.map(({ stage }) => stage),
    ['run:tiny@test/bad', 'run:tiny@test/buggy'],
  );
});

void test('an abort after a failure ends the run with the reason of the signal, and no later system starts', async () => {
  // Arrange
  await using folder = await systemsRoot({
    bad: readsMissingFile,
    slow: 'await setTimeout(200);',
    fine: '',
  });
  const loaded = await openRoot(folder.path);
  const controller = new AbortController();
  const reason = new Error('mine');
  const seen: string[] = [];

  // Act
  const read = async () => {
    for await (const event of loaded.run(
      { stage: 'run', evaluation: 'tiny-eval' },
      parallelism,
      controller.signal,
    )) {
      if (event.type !== 'start') continue;
      seen.push(event.stage);
      if (event.stage === 'run:tiny@test/slow') controller.abort(reason);
    }
  };

  // Assert
  await assert.rejects(read, (error) => error === reason);
  assert.deepEqual(seen, ['run:tiny@test/bad', 'run:tiny@test/slow']);
});

void test('a host that breaks out of a run at a failure gets no error, and the next run starts the later system', async () => {
  // Arrange
  await using folder = await systemsRoot({
    bad: readsMissingFile,
    slow: 'await setTimeout(200);',
    fine: '',
  });
  const loaded = await openRoot(folder.path);
  const events = () =>
    loaded.run(
      { stage: 'run', evaluation: 'tiny-eval' },
      parallelism,
      new AbortController().signal,
    );

  // Act: an error of the break fails the test.
  for await (const { type } of events()) if (type === 'failed') break;

  // Assert
  const { seen } = await outcome(events());
  assert.ok(seen.includes('start run:tiny@test/fine'), seen.join('\n'));
});

void test.each<{
  readonly of: string;
  readonly events: (
    loaded: Root,
    signal: AbortSignal,
  ) => AsyncIterable<StagesEvent | SmokeEvent>;
  readonly expected: object;
  readonly error: { readonly message: string };
}>(
  [
    {
      of: 'run stage',
      events: (loaded, signal) =>
        loaded.run(
          { stage: 'run', evaluation: 'tiny-eval' },
          parallelism,
          signal,
        ),
      expected: { type: 'queries-failed' },
      error: { message: 'The stage "run:tiny@test/words" failed' },
    },
    {
      of: 'smoke run',
      events: (loaded, signal) =>
        loaded.smoke('tiny-eval', 1, parallelism, signal),
      expected: {
        type: 'smoke-queries-failed',
        evaluation: 'tiny-eval',
        limit: 1,
      },
      error: { message: 'The system "words" failed on split "test"' },
    },
  ],
  ({ of, events, expected, error }) =>
    test(`a ${of} whose system answers with the query's own document gives the failed query in one event`, async () => {
      // Arrange
      await using folder = await root();
      const collection = join(folder.path, 'src/collections/tiny.ts');
      await writeFile(
        collection,
        (await readFile(collection, 'utf8')).replace(
          'ignoreIdenticalIds: false',
          'ignoreIdenticalIds: true',
        ),
      );
      await writeFile(
        join(folder.path, 'data/queries.jsonl'),
        '{"_id":"d1","text":"apple"}\n',
      );
      await writeFile(
        join(folder.path, 'data/qrels.json'),
        '{"d1":{"d2":2}}\n',
      );
      const loaded = await openRoot(folder.path);
      const told: (StagesEvent | SmokeEvent)[] = [];

      // Act
      const reading = (async () => {
        for await (const event of events(loaded, new AbortController().signal))
          if (
            event.type === 'queries-failed' ||
            event.type === 'smoke-queries-failed'
          )
            told.push(event);
      })();

      // Assert
      await assert.rejects(reading, error);
      assert.deepEqual(told, [
        {
          ...expected,
          stage: 'run:tiny@test/words',
          queries: new Map([
            [
              'd1',
              'the answer holds the query\'s own document "d1", which the filter of the retrieve options leaves out: give the filter to each retriever, or leave the document out before any cut, fusion or rerank',
            ],
          ]),
          unlisted: 0,
        },
      ]);
    }),
);

void test('a host that stops reading a run early is not crashed when the run then fails', async (t) => {
  // Arrange
  await using folder = await root();
  const loaded = await openRoot(folder.path);
  const controller = new AbortController();
  const unhandled: unknown[] = [];
  const collect = (reason: unknown) => {
    unhandled.push(reason);
  };
  process.on('unhandledRejection', collect);
  try {
    // Act: the host stops after the first event, so the run ends with no
    // reader, then aborts.
    for await (const event of loaded.reproduce(
      { kind: 'every' },
      parallelism,
      controller.signal,
    )) {
      assert.equal(event.type, 'start');
      break;
    }
    controller.abort(new Error('stopped by the host'));
    // The failed run holds the root's lock until it ends, and a run that
    // finds the lock taken rejects as busy, before it reads its own signal.
    const free = new Error('the lock is free');
    await waitFor(
      () =>
        assert.rejects(
          Array.fromAsync(
            loaded.reproduce(
              { kind: 'every' },
              parallelism,
              AbortSignal.abort(free),
            ),
          ),
          (error) => error === free,
        ),
      { signal: t.signal },
    );

    // Assert
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', collect);
  }
});

void test('a run made before its collection ignored identical ids is stale, for its definition', async () => {
  // Arrange: the flag is in a file that is no code of a stage and no file of
  // the collection, so only the definition of a stage can hold it.
  await using folder = await root();
  const collectionFile = join(folder.path, 'src/collections/tiny.ts');
  const collection = await readFile(collectionFile, 'utf8');
  await writeFile(
    collectionFile,
    `import { readFileSync } from 'node:fs';\n${collection.replace(
      'ignoreIdenticalIds: false',
      "ignoreIdenticalIds: readFileSync(new URL('../../flag', import.meta.url), 'utf8') === 'true'",
    )}`,
  );
  await writeFile(join(folder.path, 'flag'), 'false');
  await Array.fromAsync(
    (await openRoot(folder.path)).run(
      { stage: 'score', evaluation: 'tiny-eval' },
      parallelism,
      new AbortController().signal,
    ),
  );
  // Node keeps a module it imported, so the root with the other flag is a
  // copy, and a copy with the same flag shows that copying makes nothing stale.
  const runStep = async (flag: string) => {
    await using copy = await new TemporaryFiles().directory('root-');
    await cp(folder.path, copy.path, {
      recursive: true,
      verbatimSymlinks: true,
    });
    await writeFile(join(copy.path, 'flag'), flag);
    const { steps } = await (
      await openRoot(copy.path)
    ).plan({ kind: 'root' }, 'check');
    return steps.find(({ stage }) => stage === 'run:tiny@test/words');
  };

  // Act
  const same = await runStep('false');
  const flipped = await runStep('true');

  // Assert
  assert.deepEqual(same, {
    action: 'skip',
    stage: 'run:tiny@test/words',
    trigger: 'automatic',
  });
  assert.deepEqual(flipped, {
    action: 'run',
    stage: 'run:tiny@test/words',
    trigger: 'automatic',
    reasons: [{ kind: 'definition' }],
  });
});

// A root whose run stage works until the host is about to leave, then ends as
// the file `end` says.
async function leavingRoot(end: 'refuses the lock' | 'fails' | 'ends well') {
  const folder = await root();
  await mkdir(join(folder.path, 'output'));
  await writeFile(join(folder.path, 'end'), end);
  await writeFile(
    join(folder.path, 'src/systems/words.ts'),
    `import { chmod, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { setTimeout } from 'node:timers/promises';

const root = fileURLToPath(new URL('../..', import.meta.url));
const read = (name) => readFile(root + name, 'utf8').catch(() => undefined);

export default async function words(collection) {
  while ((await read('leaving')) === undefined) await setTimeout(5);
  const end = await read('end');
  if (end === 'fails') throw new Error('no key');
  if (end === 'refuses the lock') await chmod(root, 0o555);
  return {
    unavailable: [],
    retrieve: async () => ({
      passages: (await Array.fromAsync(collection.corpus)).map(([id, doc]) => ({
        passage: { id, source: id, content: doc.text },
        score: 1,
      })),
      failures: new Map(),
    }),
  };
}
`,
  );
  const loaded = await openRoot(folder.path);
  const events = (signal = new AbortController().signal) =>
    loaded.run(
      { stage: 'score', evaluation: 'tiny-eval' },
      parallelism,
      signal,
    );
  return {
    events,
    leaving: () => writeFile(join(folder.path, 'leaving'), ''),
    // A second run gets the file lock once the run has ended.
    ended: async (signal: AbortSignal) => {
      const free = new Error('the lock is free');
      await waitFor(
        () =>
          assert.rejects(
            Array.fromAsync(events(AbortSignal.abort(free))),
            (error) => error === free,
          ),
        { signal },
      );
    },
    // The next work of the stage ends well.
    mend: async () => {
      await chmod(folder.path, 0o755);
      await writeFile(join(folder.path, 'end'), 'ends well');
    },
    [Symbol.asyncDispose]: async () => {
      await chmod(folder.path, 0o755);
      await folder[Symbol.asyncDispose]();
    },
  };
}

const started = (events: readonly StagesEvent[]) =>
  events.flatMap((event) => (event.type === 'start' ? [event.stage] : []));

const readToTheEnd = async (events: AsyncIterator<StagesEvent>) => {
  while (!(await events.next()).done);
};

const isAsyncDisposable = (value: object): value is AsyncDisposable =>
  Symbol.asyncDispose in value;

// Root writes in a folder of any mode.
const unwritable = { skip: process.getuid?.() === 0 };

void test(
  'a run whose lock cannot be written after a failure rejects with the failure and the error of the lock',
  unwritable,
  async () => {
    // Arrange: the lock is in the root, and the runs go to output.
    await using folder = await systemsRoot({
      bad: readsMissingFile,
      closing: `const { chmod } = await import('node:fs/promises');
  await chmod(new URL('../..', import.meta.url), 0o555);`,
      fine: '',
    });
    await mkdir(join(folder.path, 'output'));
    const loaded = await openRoot(folder.path);

    try {
      // Act
      const { seen, error } = await outcome(
        loaded.run(
          { stage: 'run', evaluation: 'tiny-eval' },
          parallelism,
          new AbortController().signal,
        ),
      );

      // Assert
      assert.deepEqual(seen, [
        'start run:tiny@test/bad',
        'failed run:tiny@test/bad',
        'start run:tiny@test/closing',
      ]);
      assert.ok(error instanceof AggregateError);
      const errors: readonly unknown[] = error.errors;
      const [failure, refused, ...others] = errors;
      assert.ok(failure instanceof StageFailedError);
      assert.equal(failure.stage, 'run:tiny@test/bad');
      assert.ok(Error.isError(refused));
      assert.match(refused.message, /^EACCES: .*capricious\.lock\.json/);
      assert.deepEqual(others, []);
    } finally {
      await chmod(folder.path, 0o755);
    }
  },
);

void test(
  'a host that breaks out of a run during a stage gets the error of a lock that cannot be written after it, and the next run starts that stage again',
  unwritable,
  async () => {
    // Arrange
    await using host = await leavingRoot('refuses the lock');

    // Act
    const left = async () => {
      for await (const { type } of host.events()) {
        if (type !== 'start') continue;
        await host.leaving();
        break;
      }
    };

    // Assert
    await assert.rejects(left, { code: 'EACCES' });
    await host.mend();
    assert.deepEqual(started(await Array.fromAsync(host.events())), [
      'run:tiny@test/words',
      'score:tiny-eval@test',
    ]);
  },
);

void test(
  'a host that breaks out of a run after the lock could not be written gets that error',
  unwritable,
  async (t) => {
    // Arrange
    await using host = await leavingRoot('refuses the lock');

    // Act
    const left = async () => {
      for await (const { type } of host.events()) {
        if (type !== 'start') continue;
        await host.leaving();
        await host.ended(t.signal);
        break;
      }
    };

    // Assert
    await assert.rejects(left, { code: 'EACCES' });
  },
);

void test('a host that breaks out of a run during a stage that then fails by itself gets no error, and the next run starts that stage again', async () => {
  // Arrange
  await using host = await leavingRoot('fails');

  // Act: an error of the break fails the test.
  for await (const { type } of host.events()) {
    if (type !== 'start') continue;
    await host.leaving();
    break;
  }

  // Assert
  await host.mend();
  assert.deepEqual(started(await Array.fromAsync(host.events())), [
    'run:tiny@test/words',
    'score:tiny-eval@test',
  ]);
});

void test(
  'a host that throws in its loop over a run keeps its own error, also when the lock cannot be written after the stage',
  unwritable,
  async () => {
    // Arrange
    await using host = await leavingRoot('refuses the lock');
    const mine = new Error('mine');

    // Act
    const left = async () => {
      for await (const { type } of host.events()) {
        if (type !== 'start') continue;
        await host.leaving();
        throw mine;
      }
    };

    // Assert
    await assert.rejects(left, (error) => error === mine);
  },
);

void test('a break out of a run during a stage returns once that stage is recorded, and no later stage starts', async () => {
  // Arrange
  await using host = await leavingRoot('ends well');

  // Act
  for await (const { type } of host.events()) {
    if (type !== 'start') continue;
    await host.leaving();
    break;
  }

  // Assert
  assert.deepEqual(started(await Array.fromAsync(host.events())), [
    'score:tiny-eval@test',
  ]);
});

void test('a host that breaks out of a run after a stage failed by itself gets no error, and the next run starts that stage again', async (t) => {
  // Arrange
  await using host = await leavingRoot('fails');

  // Act: an error of the break fails the test.
  for await (const { type } of host.events()) {
    if (type !== 'start') continue;
    await host.leaving();
    await host.ended(t.signal);
    break;
  }

  // Assert
  await host.mend();
  assert.deepEqual(started(await Array.fromAsync(host.events())), [
    'run:tiny@test/words',
    'score:tiny-eval@test',
  ]);
});

void test('a host that aborts a run and breaks out of it once it has ended gets no error', async (t) => {
  // Arrange
  await using host = await leavingRoot('ends well');
  const stopping = new AbortController();

  // Act: an error of the break fails the test.
  for await (const { type } of host.events(stopping.signal)) {
    if (type !== 'start') continue;
    stopping.abort(new Error('stopped by the host'));
    await host.leaving();
    await host.ended(t.signal);
    break;
  }

  // Assert
  assert.deepEqual(started(await Array.fromAsync(host.events())), [
    'run:tiny@test/words',
    'score:tiny-eval@test',
  ]);
});

void test('a host that aborts a run during a stage and breaks out of it at once gets no error, and the next run starts that stage again', async () => {
  // Arrange
  await using host = await leavingRoot('ends well');
  const stopping = new AbortController();

  // Act: an error of the break fails the test.
  for await (const { type } of host.events(stopping.signal)) {
    if (type !== 'start') continue;
    stopping.abort(new Error('stopped by the host'));
    await host.leaving();
    break;
  }

  // Assert
  assert.deepEqual(started(await Array.fromAsync(host.events())), [
    'run:tiny@test/words',
    'score:tiny-eval@test',
  ]);
});

void test('a host that aborts a run while its leave waits for the stage in flight gets no error, and the next run starts that stage again', async () => {
  // Arrange
  await using host = await leavingRoot('ends well');
  const stopping = new AbortController();
  const events = host.events(stopping.signal)[Symbol.asyncIterator]();
  await events.next();

  // Act
  const leave = events.return?.();
  stopping.abort(new Error('stopped by the host'));
  await host.leaving();
  const left = await leave;

  // Assert
  assert.deepEqual(left, { done: true, value: undefined });
  assert.deepEqual(started(await Array.fromAsync(host.events())), [
    'run:tiny@test/words',
    'score:tiny-eval@test',
  ]);
});

// Only a stop ends such a query, however slow the machine is.
const untilStopped = 600_000;

// A root whose system takes the given ms for each of 8 queries, or less when
// its signal aborts, and logs each query and its own disposal.
async function smokingRoot(ms: number) {
  const folder = await root();
  const queries = Array.from({ length: 8 }, (_, index) => `q${index}`);
  await writeFile(
    join(folder.path, 'data/queries.jsonl'),
    queries.map((id) => `{"_id":"${id}","text":"apple"}\n`).join(''),
  );
  await writeFile(
    join(folder.path, 'data/qrels.json'),
    JSON.stringify(Object.fromEntries(queries.map((id) => [id, { d1: 2 }]))),
  );
  await writeFile(join(folder.path, 'log'), '');
  await writeFile(
    join(folder.path, 'src/systems/words.ts'),
    `import { appendFileSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';

const log = (line) => appendFileSync(new URL('../../log', import.meta.url), line + '\\n');

export default async function words(collection, scope) {
  scope.defer(async () => {
    await setTimeout(200);
    log('disposed');
  });
  return {
    unavailable: [],
    retrieve: async (query, { signal }) => {
      log('asked');
      await setTimeout(${ms}, undefined, { signal });
      return {
        passages: [{ passage: { id: 'd1', source: 'd1', content: '' }, score: 1 }],
        failures: new Map(),
      };
    },
  };
}
`,
  );
  const loaded = await openRoot(folder.path);
  const logged = async (line: 'asked' | 'disposed') =>
    (await readFile(join(folder.path, 'log'), 'utf8'))
      .split('\n')
      .filter((each) => each === line).length;
  return {
    events: (signal: AbortSignal) =>
      loaded.smoke('tiny-eval', queries.length, parallelism, signal),
    asked: () => logged('asked'),
    disposals: () => logged('disposed'),
    // The first query is in flight.
    asking: (signal: AbortSignal) =>
      waitFor(async () => assert.equal(await logged('asked'), 1), { signal }),
    // The system asks nothing after its disposal.
    disposed: (signal: AbortSignal) =>
      waitFor(async () => assert.equal(await logged('disposed'), 1), {
        signal,
      }),
    [Symbol.asyncDispose]: () => folder[Symbol.asyncDispose](),
  };
}

void test('a host that breaks out of a smoke run at its first event pays for no query after the one in flight', async (t) => {
  // Arrange
  await using host = await smokingRoot(untilStopped);

  // Act
  for await (const { type } of host.events(new AbortController().signal)) {
    assert.equal(type, 'smoke');
    await host.asking(t.signal);
    break;
  }
  const disposalsAtTheBreak = await host.disposals();

  // Assert
  assert.equal(disposalsAtTheBreak, 0);
  await host.disposed(t.signal);
  assert.equal(await host.asked(), 1);
});

void test('a smoke run that is read to its end asks every query', async () => {
  // Arrange
  await using host = await smokingRoot(1);

  // Act
  const events = await Array.fromAsync(
    host.events(new AbortController().signal),
  );

  // Assert
  assert.deepEqual(
    events.map(({ type }) => type),
    ['smoke', 'smoke-means'],
  );
  assert.equal(await host.asked(), 8);
});

void test('an abort of the signal ends a smoke run that is read to its end with the reason of the signal, and asks no other query', async (t) => {
  // Arrange
  await using host = await smokingRoot(untilStopped);
  const stopping = new AbortController();
  const reason = new Error('stopped by the host');

  // Act
  const read = async () => {
    for await (const { type } of host.events(stopping.signal)) {
      assert.equal(type, 'smoke');
      await host.asking(t.signal);
      stopping.abort(reason);
    }
  };

  // Assert
  await assert.rejects(read, (error) => error === reason);
  assert.equal(await host.asked(), 1);
});

void test('a host that leaves a smoke run while its next() calls still wait pays for no query after the one in flight, and each next() ends', async (t) => {
  // Arrange
  await using host = await smokingRoot(untilStopped);
  const smoke = host.events(new AbortController().signal);
  const events = smoke[Symbol.asyncIterator]();
  await events.next();
  const waiting = [events.next(), events.next()];
  await host.asking(t.signal);

  // Act
  await events.return?.();

  // Assert
  const done = { done: true, value: undefined };
  assert.deepEqual(await Promise.all(waiting), [done, done]);
  await host.disposed(t.signal);
  assert.equal(await host.asked(), 1);
});

void test('a host that leaves a judge run between the run and the judge stage, while a next() still waits, sends no batch', async () => {
  // Arrange: no person graded d2 for q1, and the judge logs what it sends.
  await using folder = await root();
  await mkdir(join(folder.path, 'src/judges'));
  await writeFile(
    join(folder.path, 'data/qrels.json'),
    '{"q1":{"d1":2},"q2":{"d1":0,"d2":2}}\n',
  );
  await writeFile(join(folder.path, 'sent'), '');
  await writeFile(
    join(folder.path, 'src/judges/judge.ts'),
    `import { appendFileSync } from 'node:fs';
import { UmbrelaJudge } from '@capricious/assessor';
import { Route, WaitForEnd } from '@zukhruf/batch';

const doStartBatch = () => {
  appendFileSync(new URL('../../sent', import.meta.url), 'a batch\\n');
  throw new Error('sent');
};

export default {
  prompt: new UmbrelaJudge(),
  sampling: { kind: 'fixed' },
  sending: new WaitForEnd(
    new Route({ api: { provider: 'anthropic.batch', doStartBatch }, model: 'claude-haiku-5-5' }),
  ),
};
`,
  );
  await writeFile(
    join(folder.path, 'src/evaluations/tiny-eval.ts'),
    `import { NormalizedDcg } from '@zukhruf/evals/ranking';
import tiny from '../collections/tiny.ts';
import judge from '../judges/judge.ts';
import words from '../systems/words.ts';

export default {
  collection: tiny,
  systems: { words },
  depth: 2,
  pool: { depth: 2 },
  judge,
  measures: [new NormalizedDcg({ k: 10 })],
};
`,
  );
  const loaded = await openRoot(folder.path);
  const judging = () =>
    loaded.run(
      { stage: 'judge', evaluation: 'tiny-eval' },
      parallelism,
      new AbortController().signal,
    );
  const sent = () => readFile(join(folder.path, 'sent'), 'utf8');
  const events = judging()[Symbol.asyncIterator]();
  let last = await events.next();
  while (!last.done && last.value.type !== 'done') last = await events.next();
  const waiting = events.next();

  // Act
  await events.return?.();

  // Assert: the run is recorded, and only a run that is not left sends.
  assert.deepEqual(await waiting, { done: true, value: undefined });
  assert.equal(await sent(), '');
  const next: StagesEvent[] = [];
  await assert.rejects(
    async () => {
      for await (const event of judging()) next.push(event);
    },
    { name: 'StageFailedError' },
  );
  assert.deepEqual(started(next), ['judge:tiny@test/judge']);
  assert.equal(await sent(), 'a batch\n');
});

void test('a host that leaves a run during a stage, while a next() still waits, leaves once that stage is recorded, and no later stage starts', async () => {
  // Arrange
  await using host = await leavingRoot('ends well');
  const events = host.events()[Symbol.asyncIterator]();
  await events.next();
  const waiting = events.next();
  await host.leaving();

  // Act
  await events.return?.();

  // Assert
  assert.deepEqual(await waiting, { done: true, value: undefined });
  assert.deepEqual(started(await Array.fromAsync(host.events())), [
    'score:tiny-eval@test',
  ]);
});

void test(
  'a host that leaves a run twice, while a next() still waits, gets the error of a lock that cannot be written from the first leave only',
  unwritable,
  async () => {
    // Arrange
    await using host = await leavingRoot('refuses the lock');
    const events = host.events()[Symbol.asyncIterator]();
    await events.next();
    const waiting = events.next();
    await host.leaving();

    // Act
    const first = events.return?.();
    const second = events.return?.();

    // Assert
    const done = { done: true, value: undefined };
    await assert.rejects(async () => first, { code: 'EACCES' });
    assert.deepEqual(await second, done);
    assert.deepEqual(await waiting, done);
  },
);

void test('a host that calls throw() on a run during a stage gets its own error once that stage is recorded, and no later stage starts', async () => {
  // Arrange
  await using host = await leavingRoot('ends well');
  const events = host.events()[Symbol.asyncIterator]();
  await events.next();
  await host.leaving();
  const mine = new Error('mine');

  // Act
  const thrown = async () => events.throw?.(mine);

  // Assert: a stage still in flight holds the file lock, and refuses this run.
  await assert.rejects(thrown, (error) => error === mine);
  assert.deepEqual(started(await Array.fromAsync(host.events())), [
    'score:tiny-eval@test',
  ]);
});

void test('a host that leaves a run twice during a stage has left it, by its second leave alone, only once that stage is recorded', async () => {
  // Arrange
  await using host = await leavingRoot('ends well');
  const events = host.events()[Symbol.asyncIterator]();
  await events.next();

  // Act
  void events.return?.();
  const second = events.return?.();
  await host.leaving();
  await second;

  // Assert: a stage still in flight holds the file lock, and refuses this run.
  assert.deepEqual(started(await Array.fromAsync(host.events())), [
    'score:tiny-eval@test',
  ]);
});

void test(
  'a host that read the error of a lock that cannot be written gets it again from its first leave only',
  unwritable,
  async () => {
    // Arrange
    await using host = await leavingRoot('refuses the lock');
    const events = host.events()[Symbol.asyncIterator]();
    await host.leaving();
    await assert.rejects(readToTheEnd(events), { code: 'EACCES' });

    // Act
    const first = async () => events.return?.();
    const second = async () => events.return?.();

    // Assert
    await assert.rejects(first, { code: 'EACCES' });
    assert.deepEqual(await second(), { done: true, value: undefined });
  },
);

void test(
  'a host that races a next() with a timeout and drops it gets the error of a lock that cannot be written from the dispose',
  unwritable,
  async () => {
    // Arrange
    await using host = await leavingRoot('refuses the lock');
    const events = host.events()[Symbol.asyncIterator]();
    await events.next();
    assert.ok(isAsyncDisposable(events));

    // Act
    const left = async () => {
      await using run = events;
      const dropped = readToTheEnd(run);
      const raced = await Promise.race([dropped, setImmediate('timeout')]);
      assert.equal(raced, 'timeout');
      await host.leaving();
      await Promise.allSettled([dropped]);
    };

    // Assert
    await assert.rejects(left, { code: 'EACCES' });
  },
);

void test(
  'a host that read a failure and the error of a lock that cannot be written after it gets the error of the lock again when it leaves',
  unwritable,
  async () => {
    // Arrange: the lock is in the root, and the runs go to output.
    await using folder = await systemsRoot({
      bad: readsMissingFile,
      closing: `const { chmod } = await import('node:fs/promises');
  await chmod(new URL('../..', import.meta.url), 0o555);`,
    });
    await mkdir(join(folder.path, 'output'));
    const loaded = await openRoot(folder.path);

    try {
      const run = loaded.run(
        { stage: 'run', evaluation: 'tiny-eval' },
        parallelism,
        new AbortController().signal,
      );
      const events = run[Symbol.asyncIterator]();
      await assert.rejects(readToTheEnd(events), { name: 'AggregateError' });

      // Act
      const left = async () => events.return?.();

      // Assert
      await assert.rejects(left, { code: 'EACCES' });
    } finally {
      await chmod(folder.path, 0o755);
    }
  },
);

void test(
  'a loop over a run whose lock cannot be written gets that error once',
  unwritable,
  async () => {
    // Arrange
    await using host = await leavingRoot('refuses the lock');
    await host.leaving();
    const heard: unknown[] = [];
    const hear = (error: unknown) => {
      heard.push(error);
    };
    process.on('unhandledRejection', hear);

    try {
      // Act
      try {
        for await (const { type } of host.events()) assert.ok(type);
      } catch (error) {
        hear(error);
      }
      await setImmediate();

      // Assert
      assert.deepEqual(
        heard.map((error) =>
          Error.isError(error) && 'code' in error ? error.code : error,
        ),
        ['EACCES'],
      );
    } finally {
      process.off('unhandledRejection', hear);
    }
  },
);

void test('a host that read the failure of a stage does not get it again when it then leaves', async () => {
  // Arrange
  await using host = await leavingRoot('fails');
  const events = host.events()[Symbol.asyncIterator]();
  await host.leaving();
  await assert.rejects(readToTheEnd(events), { name: 'StageFailedError' });

  // Act
  const left = await events.return?.();

  // Assert
  assert.deepEqual(left, { done: true, value: undefined });
});

void test('a host that read the reason of its own abort does not get it again when it then leaves', async () => {
  // Arrange
  await using host = await leavingRoot('ends well');
  const stopping = new AbortController();
  const reason = new Error('stopped by the host');
  const events = host.events(stopping.signal)[Symbol.asyncIterator]();
  await events.next();
  stopping.abort(reason);
  await host.leaving();
  await assert.rejects(readToTheEnd(events), (error) => error === reason);

  // Act
  const left = await events.return?.();

  // Assert
  assert.deepEqual(left, { done: true, value: undefined });
});

void test('a host that leaves a smoke run before its first next() starts nothing', async () => {
  // Arrange
  await using host = await smokingRoot(1);
  const smoke = host.events(new AbortController().signal);
  const events = smoke[Symbol.asyncIterator]();

  // Act
  await events.return?.();

  // Assert
  assert.deepEqual(await events.next(), { done: true, value: undefined });
  assert.equal(await host.asked(), 0);
});

void test('a smoke run that a host made and did not read yet asks no query while the host reads another to its end', async () => {
  // Arrange: a run that started when it was made has a head start, and the
  // queries of the other one take 800 ms after its own start.
  await using host = await smokingRoot(100);
  const { signal } = new AbortController();
  host.events(signal);

  // Act
  await Array.fromAsync(host.events(signal));

  // Assert
  assert.equal(await host.asked(), 8);
});

void test("qrels of a collection whose folder is not there rejects with the DeclarationError of the collection's file, whose cause is the FileNotFoundError", async () => {
  // Arrange
  await using folder = await root();
  const data = join(folder.path, 'data');
  await rm(data, { recursive: true });
  const opened = await openRoot(folder.path);

  // Act
  const qrels = opened.qrels('tiny-eval', undefined);

  // Assert
  await assert.rejects(qrels, (error) => {
    assert.ok(error instanceof DeclarationError);
    assert.equal(error.file, join(folder.path, 'src/collections/tiny.ts'));
    assert.ok(error.cause instanceof FileNotFoundError);
    assert.equal(error.cause.root, data);
    return true;
  });
});
