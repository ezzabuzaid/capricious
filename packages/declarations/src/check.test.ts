import assert from 'node:assert/strict';

import { DirFileSystem } from '@zukhruf/fs';
import { test } from '@zukhruf/parameterized-test';

import type { Judge } from '@capricious/assessor';
import { JsonQrelsLayout } from '@capricious/collections';

import { CollectionLoader } from './collection-loader.ts';
import type { Check, ComparedEvaluation, Evaluation } from './declarations.ts';
import { HumanGrades, NoGrades } from './grades.ts';

const options = { ignoreIdenticalIds: false, splits: ['dev'] } as const;
const graded = new CollectionLoader(
  new DirFileSystem('collection'),
  () => new JsonQrelsLayout(),
  new HumanGrades({ relevance: 'binary', relevanceLevel: 1 }),
  options,
);
const topics = new CollectionLoader(
  new DirFileSystem('collection'),
  () => new JsonQrelsLayout(),
  new NoGrades(),
  options,
);

const pass = { falsePositives: { atMost: 6, of: 100 } };

void test('the type of a check takes one judge and one part or more of graded collections, each mark with its count, and a check is no evaluation', () => {
  // Arrange, Act
  // Only the type checker reads these: no judge is built.
  const declared = (judge: Judge) => {
    const check = {
      judge,
      parts: [
        { collection: graded, split: 'dev', pass },
        { collection: graded, split: 'dev' },
      ],
    } satisfies Check;
    return [
      check,
      // @ts-expect-error a collection of NoGrades holds no known answer
      { judge, parts: [{ collection: topics, split: 'dev' }] } satisfies Check,
      {
        judge,
        parts: [
          {
            collection: graded,
            split: 'dev',
            // @ts-expect-error a mark counts its pairs
            pass: { falsePositives: { atMost: 6 } },
          },
        ],
      } satisfies Check,
      {
        judge,
        // @ts-expect-error a pass names one mark or both
        parts: [{ collection: graded, split: 'dev', pass: {} }],
      } satisfies Check,
      // @ts-expect-error a check has one part or more
      { judge, parts: [] } satisfies Check,
      // @ts-expect-error a judge with no counter keeps no budget
      { judge, budget: 1, parts: check.parts } satisfies Check,
      // @ts-expect-error a check runs no system
      { ...check, systems: {} } satisfies Check,
      // @ts-expect-error a check is no evaluation
      check satisfies Evaluation,
      // @ts-expect-error nor what a comparison or a decision compares
      check satisfies ComparedEvaluation,
    ];
  };

  // Assert
  // The type checker asserts the rest: each @ts-expect-error is an error.
  assert.equal(declared.length, 1);
});
