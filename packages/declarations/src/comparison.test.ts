import assert from 'node:assert/strict';

import { Ratio } from '@zukhruf/evals';
import {
  HitRate,
  type Measure,
  NormalizedDcg,
  type Ranking,
  ReciprocalRank,
} from '@zukhruf/evals/ranking';
import { DirFileSystem } from '@zukhruf/fs';
import { test } from '@zukhruf/parameterized-test';

import { JsonQrelsLayout } from '@capricious/collections';

import { CollectionLoader } from './collection-loader.ts';
import type { Comparison, System } from './declarations.ts';
import { HumanGrades } from './grades.ts';

const words: System<never> = () => {
  throw new Error('no system runs in a type test');
};

// An evaluation of a collection of one split, with two systems and three
// measures, each named by its own options, as a comparison file imports it.
const evaluation = {
  collection: new CollectionLoader(
    new DirFileSystem('collection'),
    () => new JsonQrelsLayout(),
    new HumanGrades({ relevance: 'graded' }),
    { ignoreIdenticalIds: false, splits: ['test'] },
  ),
  systems: { words, reverse: words },
  measures: [
    new NormalizedDcg({ k: 10 }),
    new ReciprocalRank(),
    new HitRate({ k: 5 }),
  ],
};

const resampled = { resamples: 1, seed: 1 };

void test('the type of a comparison takes its measures by the names they give themselves, and refuses a name that no measure gives, such as MRR for RR or S@5 for Success@5', () => {
  // Arrange, Act
  const comparisons = [
    {
      evaluation,
      design: {
        kind: 'many-to-one',
        baseline: 'words',
        changes: ['reverse'],
        primary: 'nDCG@10',
        secondaries: ['RR', 'Success@5'],
      },
      test: resampled,
    } satisfies Comparison<typeof evaluation>,
    {
      evaluation,
      design: {
        kind: 'all-pairs',
        systems: ['words', 'reverse'],
        measures: ['RR', 'Success@5'],
      },
      test: resampled,
    } satisfies Comparison<typeof evaluation>,
    {
      evaluation,
      design: {
        kind: 'many-to-one',
        baseline: 'words',
        changes: ['reverse'],
        // @ts-expect-error ReciprocalRank names itself RR
        primary: 'MRR',
        secondaries: [],
      },
      test: resampled,
    } satisfies Comparison<typeof evaluation>,
    {
      evaluation,
      design: {
        kind: 'many-to-one',
        baseline: 'words',
        changes: ['reverse'],
        primary: 'nDCG@10',
        // @ts-expect-error HitRate names itself Success@5
        secondaries: ['S@5'],
      },
      test: resampled,
    } satisfies Comparison<typeof evaluation>,
    {
      evaluation,
      design: {
        kind: 'all-pairs',
        systems: ['words', 'reverse'],
        // @ts-expect-error NormalizedDcg of k 10 names itself nDCG@10
        measures: ['nDCG@5'],
      },
      test: resampled,
    } satisfies Comparison<typeof evaluation>,
  ];

  // Assert
  assert.deepEqual(
    comparisons.map(({ design }) =>
      design.kind === 'all-pairs'
        ? design.measures
        : [design.primary, ...design.secondaries],
    ),
    [
      ['nDCG@10', 'RR', 'Success@5'],
      ['RR', 'Success@5'],
      ['MRR'],
      ['nDCG@10', 'S@5'],
      ['nDCG@5'],
    ],
  );
});

// A host's own measure, whose name is a literal type: the share of the top 10
// graded 0.
class OffTopic implements Measure<'OffTopic@10'> {
  readonly name = 'OffTopic@10';
  readonly higherIsBetter = false;

  score({ grades }: Ranking): Ratio {
    return new Ratio(
      grades.slice(0, 10).filter((grade) => grade === 0).length,
      10,
    );
  }
}

void test("the type of a comparison takes a host measure's literal name beside the measures of @zukhruf/evals, and still refuses a name that no measure gives", () => {
  // Arrange
  const withOffTopic = {
    ...evaluation,
    measures: [new NormalizedDcg({ k: 10 }), new OffTopic()],
  };

  // Act
  const comparisons = [
    {
      evaluation: withOffTopic,
      design: {
        kind: 'many-to-one',
        baseline: 'words',
        changes: ['reverse'],
        primary: 'nDCG@10',
        secondaries: ['OffTopic@10'],
      },
      test: resampled,
    } satisfies Comparison<typeof withOffTopic>,
    {
      evaluation: withOffTopic,
      design: {
        kind: 'many-to-one',
        baseline: 'words',
        changes: ['reverse'],
        primary: 'nDCG@10',
        // @ts-expect-error the host's measure names itself OffTopic@10
        secondaries: ['off-topic@10'],
      },
      test: resampled,
    } satisfies Comparison<typeof withOffTopic>,
  ];

  // Assert
  assert.deepEqual(
    comparisons.map(({ design }) => design.secondaries),
    [['OffTopic@10'], ['off-topic@10']],
  );
});
