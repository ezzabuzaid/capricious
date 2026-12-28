import assert from 'node:assert/strict';
import { chmod, mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { NormalizedDcg } from '@zukhruf/evals/ranking';
import { DirFileSystem, FileNotFoundError, TemporaryFiles } from '@zukhruf/fs';
import { test } from '@zukhruf/parameterized-test';

import type { Judge } from '@capricious/assessor';
import { JsonQrelsLayout } from '@capricious/collections';

import { CollectionLoader } from './collection-loader.ts';
import type { Evaluation, System } from './declarations.ts';
import {
  DeclarationError,
  UnknownCheckError,
  UnknownComparisonError,
  UnknownDecisionError,
  UnknownEvaluationError,
} from './errors.ts';
import { HumanGrades, NoGrades } from './grades.ts';
import {
  CheckLoader,
  ComparisonLoader,
  DecisionLoader,
  EvaluationLoader,
  loadConfig,
} from './loaders.ts';

const words: System = () => {
  throw new Error('no system runs in a type test');
};

const openEvaluations = (srcDir: string) => new EvaluationLoader({ srcDir });
const openComparisons = (srcDir: string) =>
  new ComparisonLoader({ evaluations: openEvaluations(srcDir) });
const openDecisions = (srcDir: string) =>
  new DecisionLoader({ evaluations: openEvaluations(srcDir) });
const openChecks = (srcDir: string) => new CheckLoader({ srcDir });

void test.each(
  [
    { folder: 'evaluations', open: openEvaluations },
    { folder: 'comparisons', open: openComparisons },
    { folder: 'decisions', open: openDecisions },
    { folder: 'checks', open: openChecks },
  ],
  ({ folder, open }) =>
    test(`load of a dangling link in ${folder} says that the file cannot be opened, and names the file`, async () => {
      // Arrange
      await using root = await new TemporaryFiles().directory('dangling-', {
        files: { 'package.json': '{ "type": "module" }' },
      });
      const file = join(root.path, folder, 'gone.ts');
      await mkdir(join(root.path, folder));
      await symlink(join(root.path, 'no-such-file.ts'), file);

      // Act
      const loaded = open(root.path).load('gone');

      // Assert
      await assert.rejects(loaded, (error) => {
        assert.ok(error instanceof DeclarationError);
        assert.equal(error.file, file);
        assert.deepEqual(error.problems, [
          'cannot be opened: the folder lists it, but Node finds no file there, as for a symbolic link whose target is gone',
        ]);
        return true;
      });
    }),
);

void test('loadConfig of a root whose config is a dangling link says that the file cannot be opened, and names the file', async () => {
  // Arrange
  await using root = await new TemporaryFiles().directory('dangling-config-', {
    files: { 'package.json': '{ "type": "module" }' },
  });
  const file = join(root.path, 'capricious.config.ts');
  await symlink(join(root.path, 'no-such-file.ts'), file);

  // Act
  const loaded = loadConfig(root.path);

  // Assert
  await assert.rejects(loaded, (error) => {
    assert.ok(error instanceof DeclarationError);
    assert.equal(error.file, file);
    assert.deepEqual(error.problems, [
      'cannot be opened: the folder lists it, but Node finds no file there, as for a symbolic link whose target is gone',
    ]);
    return true;
  });
});

void test.each(
  [
    { name: 'a path that does not exist', path: 'absent' },
    { name: 'a file', path: 'package.json' },
  ],
  ({ name, path }) =>
    test(`loadConfig of a root that is ${name} says that there is no folder, and names the root`, async () => {
      // Arrange
      await using folder = await new TemporaryFiles().directory('no-root-', {
        files: { 'package.json': '{ "type": "module" }' },
      });
      const root = join(folder.path, path);

      // Act
      const loaded = loadConfig(root);

      // Assert
      await assert.rejects(loaded, (error) => {
        assert.ok(error instanceof FileNotFoundError);
        assert.equal(error.root, root);
        assert.equal(error.path, '.');
        return true;
      });
    }),
);

void test.each(
  [
    { folder: 'evaluations', open: openEvaluations },
    { folder: 'comparisons', open: openComparisons },
    { folder: 'decisions', open: openDecisions },
    { folder: 'checks', open: openChecks },
  ],
  ({ folder, open }) =>
    test(`list gives no name for a srcDir with no ${folder}, and rejects for a srcDir that does not exist`, async () => {
      // Arrange
      await using root = await new TemporaryFiles().directory('no-folder-');
      const srcDir = join(root.path, 'absent');

      // Act
      const none = await open(root.path).list();
      const absent = open(srcDir).list();

      // Assert
      assert.deepEqual(none, []);
      await assert.rejects(absent, (error) => {
        assert.ok(error instanceof FileNotFoundError);
        assert.equal(error.root, srcDir);
        return true;
      });
    }),
);

void test.each(
  [
    { folder: 'evaluations', open: openEvaluations },
    { folder: 'comparisons', open: openComparisons },
    { folder: 'decisions', open: openDecisions },
    { folder: 'checks', open: openChecks },
  ].flatMap((scene) => [
    {
      ...scene,
      kind: 'a dangling link',
      make: (path: string) => symlink(`${path}-gone`, path),
    },
    { ...scene, kind: 'a file', make: (path: string) => writeFile(path, '') },
  ]),
  ({ folder, open, kind, make }) =>
    test(`list of a srcDir whose ${folder} is ${kind} says that there is no folder, and names it`, async () => {
      // Arrange
      await using root = await new TemporaryFiles().directory('no-folder-');
      const directory = join(root.path, folder);
      await make(directory);

      // Act
      const listed = open(root.path).list();

      // Assert
      await assert.rejects(listed, (error) => {
        assert.ok(error instanceof FileNotFoundError);
        assert.equal(error.root, directory);
        assert.equal(error.path, '.');
        return true;
      });
    }),
);

void test(
  'list of a folder that may be searched but not listed rejects with EACCES, and names the folder',
  // Root lists a folder of any mode.
  { skip: process.getuid?.() === 0 },
  async () => {
    // Arrange
    await using root = await new TemporaryFiles().directory('unlistable-', {
      files: { 'evaluations/a.ts': 'export default {};\n' },
    });
    const folder = join(root.path, 'evaluations');
    await chmod(folder, 0o311);
    try {
      // Act
      const listed = new EvaluationLoader({ srcDir: root.path }).list();

      // Assert
      await assert.rejects(listed, { code: 'EACCES', path: folder });
    } finally {
      await chmod(folder, 0o755);
    }
  },
);

void test('two loads of one evaluation that start together, and a later one, reject with the same error', async () => {
  // Arrange
  await using root = await new TemporaryFiles().directory('one-load-', {
    files: {
      'package.json': '{ "type": "module" }',
      'evaluations/a.ts': 'export default {};\n',
    },
  });
  const evaluations = openEvaluations(root.path);

  // Act
  const together = await Promise.allSettled([
    evaluations.load('a'),
    evaluations.load('a'),
  ]);
  const later = await Promise.allSettled([evaluations.load('a')]);

  // Assert
  const [first, ...others] = [...together, ...later].map((load): unknown =>
    load.status === 'rejected' ? load.reason : undefined,
  );
  assert.ok(first instanceof DeclarationError);
  assert.equal(others.length, 2);
  for (const other of others) assert.equal(other, first);
});

void test.each(
  [
    {
      name: 'an error that a person can fix gives every line of its message',
      thrown: `new ExitError('hf download', { exitCode: 1, stderr: 'Hint: install the skill\\nError: offline mode is enabled\\n' })`,
      problem:
        'does not load: hf download ended (exit code 1): Hint: install the skill\nError: offline mode is enabled',
    },
    {
      name: 'any other error gives its first line',
      thrown: `new Error('boom\\nsecond line')`,
      problem: 'does not load: Error: boom',
    },
  ],
  ({ name, thrown, problem }) =>
    test(`load of an evaluation whose collection file throws: ${name}`, async () => {
      // Arrange
      await using root = await new TemporaryFiles().directory('throws-', {
        files: {
          'package.json': '{ "type": "module" }',
          'collections/tiny.ts': `import { ExitError } from '${import.meta.resolve('@zukhruf/process')}';

throw ${thrown};
`,
          'evaluations/a.ts': "import '../collections/tiny.ts';\n",
        },
      });

      // Act
      const loaded = openEvaluations(root.path).load('a');

      // Assert
      await assert.rejects(loaded, (error) => {
        assert.ok(error instanceof DeclarationError);
        assert.equal(error.file, join(root.path, 'evaluations/a.ts'));
        assert.deepEqual(error.problems, [problem]);
        return true;
      });
    }),
);

void test('loadConfig of a root that lists no config gives src and output', async () => {
  // Arrange
  await using root = await new TemporaryFiles().directory('no-config-', {
    files: { 'package.json': '{ "type": "module" }' },
  });

  // Act
  const loaded = await loadConfig(root.path);

  // Assert
  assert.deepEqual(loaded, {
    root: root.path,
    srcDir: join(root.path, 'src'),
    outDir: join(root.path, 'output'),
  });
});

void test.each(
  [
    {
      folder: 'evaluations',
      noun: 'evaluation',
      open: openEvaluations,
      Refusal: UnknownEvaluationError,
    },
    {
      folder: 'comparisons',
      noun: 'comparison',
      open: openComparisons,
      Refusal: UnknownComparisonError,
    },
    {
      folder: 'decisions',
      noun: 'decision',
      open: openDecisions,
      Refusal: UnknownDecisionError,
    },
    {
      folder: 'checks',
      noun: 'check',
      open: openChecks,
      Refusal: UnknownCheckError,
    },
  ],
  ({ folder, noun, open, Refusal }) =>
    test(`load of a name that ${folder} does not list names the files that it has`, async () => {
      // Arrange
      await using root = await new TemporaryFiles().directory('unlisted-', {
        files: {
          'package.json': '{ "type": "module" }',
          [`${folder}/a.ts`]: 'export default {};\n',
        },
      });

      // Act
      const loaded = open(root.path).load('nope');

      // Assert
      await assert.rejects(loaded, (error) => {
        assert.ok(error instanceof Refusal);
        assert.equal(
          error.message,
          `${join(root.path, folder)} has no ${noun} "nope"; it has: a`,
        );
        return true;
      });
    }),
);

void test.each(
  [
    {
      name: 'a file with no default export',
      evaluation: 'export const depth = 10;\n',
      problem:
        'the default export: Invalid input: expected object, received undefined',
    },
    {
      name: 'a default export of null',
      evaluation: 'export default null;\n',
      problem:
        'the default export: Invalid input: expected object, received null',
    },
    {
      name: 'a judge beside a collection whose grades is null',
      evaluation: `import collection from '../collections/tiny.ts';
import judge from '../judges/judge.ts';
export default {
  collection,
  systems: { words() {} },
  depth: 10,
  pool: { depth: 10 },
  judge,
  measures: [],
};
`,
      problem: 'collection: is not a CollectionLoader: it has no grades object',
    },
    {
      name: 'a collection that its file exports by a name alone',
      evaluation: `import { named } from '../collections/named.ts';
import judge from '../judges/judge.ts';
export default {
  collection: named,
  systems: { words() {} },
  depth: 10,
  pool: { depth: 10 },
  judge,
  measures: [],
};
`,
      problem:
        'collection: is not the default export of a file in collections/',
    },
    {
      name: 'a pool deeper than its depth',
      evaluation: `import collection from '../collections/topics.ts';
import judge from '../judges/judge.ts';
export default {
  collection,
  systems: { words() {} },
  depth: 3,
  pool: { depth: 4 },
  judge,
  measures: [],
};
`,
      problem:
        'pool.depth: is more than depth: a pool takes the top documents of runs that hold depth documents',
    },
  ],
  ({ name, evaluation, problem }) =>
    test(`load refuses an evaluation of ${name}, and names the file`, async () => {
      // Arrange
      await using root = await new TemporaryFiles().directory('evaluation-', {
        files: {
          'package.json': '{ "type": "module" }',
          'collections/tiny.ts': `export default { load() {}, peopleGraded() {}, splits: ['test'], grades: null };\n`,
          'collections/named.ts': `export const named = {
  load() {},
  peopleGraded() {},
  splits: ['test'],
  grades: { name: 'NoGrades', judgeProblems() { return []; } },
};
`,
          'collections/topics.ts': `export default {
  load() {},
  peopleGraded() {},
  splits: ['test'],
  grades: { name: 'NoGrades', judgeProblems() { return []; } },
};
`,
          'judges/judge.ts': `export default {
  prompt: { prompt: '', grades: [0, 1], output: {}, prompts() {}, judged() {} },
  sending: {
    routes: [{ api: { provider: 'none', doStartBatch() {} }, model: 'none', request() {} }],
    stalled() {},
    refused() {},
  },
  sampling: { kind: 'fixed' },
};
`,
          'evaluations/tiny-eval.ts': evaluation,
        },
      });

      // Act
      const loaded = new EvaluationLoader({ srcDir: root.path }).load(
        'tiny-eval',
      );

      // Assert
      await assert.rejects(loaded, (error) => {
        assert.ok(error instanceof DeclarationError);
        assert.equal(
          error.message,
          `${join(root.path, 'evaluations/tiny-eval.ts')} has 1 problem:\n- ${problem}`,
        );
        return true;
      });
    }),
);

const systemPlaces: readonly {
  readonly name: string;
  readonly systems: Readonly<Record<string, string>>;
  readonly declared: string;
  readonly file: string;
}[] = [
  {
    name: 'the default export of a file',
    systems: {
      'systems/words.ts': 'export default function words() {}\n',
    },
    declared: `import found from '../systems/words.ts';`,
    file: 'systems/words.ts',
  },
  {
    name: 'a named export of a file',
    systems: { 'systems/words.ts': 'export function words() {}\n' },
    declared: `import { words as found } from '../systems/words.ts';`,
    file: 'systems/words.ts',
  },
  {
    name: 'a value of an object that a file exports by a name',
    systems: {
      'systems/grid.ts': `export const grid = { 'k1-0.6': () => {} };\n`,
    },
    declared: `import { grid } from '../systems/grid.ts';
const found = grid['k1-0.6'];`,
    file: 'systems/grid.ts',
  },
  {
    name: 'a value of an object that is the default export of a file',
    systems: {
      'systems/grid.ts': `export default { 'k1-0.6': () => {} };\n`,
    },
    declared: `import grid from '../systems/grid.ts';
const found = grid['k1-0.6'];`,
    file: 'systems/grid.ts',
  },
  {
    name: 'the default export of a file and another export of the file before it',
    systems: {
      'systems/all.ts': `import words from './words.ts';
export { words };
export const grid = { words };
`,
      'systems/words.ts': 'export default function words() {}\n',
    },
    declared: `import { words as found } from '../systems/all.ts';`,
    file: 'systems/words.ts',
  },
  {
    name: 'a named export of a file beside a file that does not load',
    systems: {
      'systems/broken.ts': `throw new Error('broken');\n`,
      'systems/words.ts': 'export function words() {}\n',
    },
    declared: `import { words as found } from '../systems/words.ts';`,
    file: 'systems/words.ts',
  },
  {
    name: 'a value of an object beside an export that throws when it is read',
    systems: {
      'systems/client.ts': `const refuse = () => { throw new Error('no key'); };
export const client = new Proxy({}, { get: refuse });
export const lazy = { get index() { return refuse(); } };
export const nothing = null;
`,
      'systems/grid.ts': `export const grid = { 'k1-0.6': () => {} };\n`,
    },
    declared: `import '../systems/client.ts';
import { grid } from '../systems/grid.ts';
const found = grid['k1-0.6'];`,
    file: 'systems/grid.ts',
  },
  {
    name: 'an item of a list that a file exports',
    systems: { 'systems/list.ts': 'export const list = [() => {}];\n' },
    declared: `import { list } from '../systems/list.ts';
const [found] = list;`,
    file: 'evaluations/tiny-eval.ts',
  },
  {
    name: 'built in the file of the evaluation',
    systems: {
      'systems/words.ts': 'export default function words() {}\n',
    },
    declared: `import words from '../systems/words.ts';
const found = () => words();`,
    file: 'evaluations/tiny-eval.ts',
  },
  {
    name: 'two levels deep in an object that a file exports',
    systems: {
      'systems/grid.ts': 'export const grids = { bm25: { words() {} } };\n',
    },
    declared: `import { grids } from '../systems/grid.ts';
const found = grids.bm25.words;`,
    file: 'evaluations/tiny-eval.ts',
  },
];

void test.each(systemPlaces, ({ name, systems, declared, file }) =>
  test(`load gives ${file} as the file of a system that is ${name}`, async () => {
    // Arrange
    await using root = await new TemporaryFiles().directory('system-file-', {
      files: {
        'package.json': '{ "type": "module" }',
        'collections/tiny.ts': `export default {
  load() {},
  peopleGraded() { return [this]; },
  splits: ['test'],
  grades: { name: 'HumanGrades', scale: { relevance: 'graded' }, judgeProblems() { return []; } },
};
`,
        ...systems,
        'evaluations/tiny-eval.ts': `import collection from '../collections/tiny.ts';
${declared}

export default { collection, systems: { found }, depth: 10, measures: [] };
`,
      },
    });

    // Act
    const { systemFiles } = await openEvaluations(root.path).load('tiny-eval');

    // Assert
    assert.deepEqual(systemFiles, { found: join(root.path, file) });
  }),
);

void test('the type of an evaluation takes a pool and a judge together or neither, and neither only of a graded collection', () => {
  // Arrange
  const fileSystem = new DirFileSystem('collection');
  const graded = new CollectionLoader(
    fileSystem,
    () => new JsonQrelsLayout(),
    new HumanGrades({ relevance: 'graded' }),
    { ignoreIdenticalIds: false, splits: ['test'] },
  );
  const topics = new CollectionLoader(
    fileSystem,
    () => new JsonQrelsLayout(),
    new NoGrades(),
    { ignoreIdenticalIds: false, splits: ['test'] },
  );
  const scored = {
    systems: { words },
    depth: 10,
    measures: [new NormalizedDcg({ k: 10 })],
  };

  // Act
  const unjudged = { ...scored, collection: graded } satisfies Evaluation;
  // Only the type checker reads these: no judge is built.
  const declared = (judge: Judge) => [
    {
      ...scored,
      collection: graded,
      pool: { depth: 10 },
      judge,
    } satisfies Evaluation,
    {
      ...scored,
      collection: topics,
      pool: { depth: 10 },
      judge,
    } satisfies Evaluation,
    // @ts-expect-error a judge grades a pool, so it needs one
    { ...scored, collection: graded, judge } satisfies Evaluation,
    // @ts-expect-error a pool feeds only a judge, so it needs one
    { ...scored, collection: graded, pool: { depth: 10 } } satisfies Evaluation,
    // @ts-expect-error a budget is of a judge's batch
    { ...scored, collection: graded, budget: 1 } satisfies Evaluation,
    // @ts-expect-error a collection of NoGrades holds no grade to score without a judge
    { ...scored, collection: topics } satisfies Evaluation,
  ];

  // Assert
  assert.deepEqual(Object.keys(unjudged).toSorted(), [
    'collection',
    'depth',
    'measures',
    'systems',
  ]);
  // The type checker asserts the rest: each @ts-expect-error is an error.
  assert.equal(declared.length, 1);
});
