import assert from 'node:assert/strict';

import { JsonQrelsLayout, NormalizedDcg } from '@zukhruf/evals/ranking';
import { DirFileSystem } from '@zukhruf/fs';
import { test } from '@zukhruf/parameterized-test';

import type { Judge } from '@capricious/assessor';

import { CollectionLoader } from './collection-loader.ts';
import type { Evaluation, System } from './declarations.ts';
import { HumanGrades, NoGrades } from './grades.ts';

const words: System = () => {
  throw new Error('no system runs in a type test');
};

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
