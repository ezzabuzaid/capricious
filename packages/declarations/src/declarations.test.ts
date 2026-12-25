import assert from 'node:assert/strict';
import { join } from 'node:path';

import { JsonQrelsLayout, NormalizedDcg } from '@zukhruf/evals/ranking';
import { DirFileSystem, TemporaryFiles } from '@zukhruf/fs';
import { test } from '@zukhruf/parameterized-test';

import type { Judge } from '@capricious/assessor';

import { CollectionLoader } from './collection-loader.ts';
import type { Evaluation, System } from './declarations.ts';
import { DeclarationError } from './errors.ts';
import { HumanGrades, NoGrades } from './grades.ts';
import { EvaluationLoader } from './loaders.ts';

const words: System = () => {
  throw new Error('no system runs in a type test');
};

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
