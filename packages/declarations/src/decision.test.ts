import assert from 'node:assert/strict';

import { NormalizedDcg } from '@zukhruf/evals/ranking';
import { DirFileSystem } from '@zukhruf/fs';
import { test } from '@zukhruf/parameterized-test';

import { JsonQrelsLayout } from '@capricious/collections';

import { CollectionLoader } from './collection-loader.ts';
import type { Decision, System } from './declarations.ts';
import { HumanGrades } from './grades.ts';

const words: System<never> = () => {
  throw new Error('no system runs in a type test');
};

// An evaluation of a collection of the splits dev, test and fresh, with three
// systems and two measures, as a decision file imports it.
const evaluation = {
  collection: new CollectionLoader(
    new DirFileSystem('collection'),
    () => new JsonQrelsLayout(),
    new HumanGrades({ relevance: 'graded' }),
    { ignoreIdenticalIds: false, splits: ['dev', 'test', 'fresh'] },
  ),
  systems: { search: words, windows: words, reverse: words },
  measures: [new NormalizedDcg({ k: 10 }), new NormalizedDcg({ k: 5 })],
};

const resampled = { resamples: 1, seed: 1 };
const rule = {
  success: ['nDCG@10'],
  guardrails: [{ measure: 'nDCG@5', margin: { absolute: 0.03 } }],
  secondaries: [],
} as const;

void test('the type of a decision takes its splits, its systems and its measures from the evaluation, and refuses a held-out selection, a change that is the baseline and a rule with no success measure and no guardrail', () => {
  // Arrange, Act
  const decisions = [
    {
      evaluation,
      selection: 'dev',
      confirm: { splits: ['test', 'fresh'], baseline: 'search', rule },
      test: resampled,
    } satisfies Decision<typeof evaluation>,
    {
      evaluation,
      selection: 'dev',
      confirm: {
        splits: ['test'],
        baseline: 'search',
        change: 'windows',
        rule,
      },
      test: resampled,
    } satisfies Decision<typeof evaluation>,
    {
      evaluation,
      // @ts-expect-error the collection has no split "train"
      selection: 'train',
      confirm: { splits: ['test'], baseline: 'search', rule },
      test: resampled,
    } satisfies Decision<typeof evaluation>,
    {
      evaluation,
      selection: 'dev',
      confirm: { splits: ['dev'], baseline: 'search', rule },
      test: resampled,
      // @ts-expect-error the selection split is not held out
    } satisfies Decision<typeof evaluation>,
    {
      evaluation,
      selection: 'dev',
      // @ts-expect-error the change is the baseline
      confirm: {
        splits: ['test'],
        baseline: 'search',
        change: 'search',
        rule,
      },
      test: resampled,
    } satisfies Decision<typeof evaluation>,
    {
      evaluation,
      selection: 'dev',
      confirm: {
        splits: ['test'],
        baseline: 'search',
        rule: {
          // @ts-expect-error the evaluation has no measure "MRR"
          success: ['MRR'],
          guardrails: [],
          secondaries: [],
        },
      },
      test: resampled,
    } satisfies Decision<typeof evaluation>,
    {
      evaluation,
      selection: 'dev',
      confirm: {
        splits: ['test'],
        baseline: 'search',
        // @ts-expect-error a rule needs a success measure or a guardrail
        rule: { success: [], guardrails: [], secondaries: ['nDCG@10'] },
      },
      test: resampled,
    } satisfies Decision<typeof evaluation>,
  ];

  // Assert
  assert.deepEqual(
    decisions.map(({ selection, confirm }) => [selection, confirm.splits]),
    [
      ['dev', ['test', 'fresh']],
      ['dev', ['test']],
      ['train', ['test']],
      ['dev', ['dev']],
      ['dev', ['test']],
      ['dev', ['test']],
      ['dev', ['test']],
    ],
  );
});
