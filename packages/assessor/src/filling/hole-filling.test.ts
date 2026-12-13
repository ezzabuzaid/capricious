import assert from 'node:assert/strict';
import { test } from 'node:test';

import { JsonQrels, TestCollection } from '@zukhruf/evals/ranking';

import {
  type Grade,
  type GradeScale,
  HoleFilling,
  type Judgments,
} from '../index.ts';

type Loaded = Parameters<HoleFilling['fill']>[0];

function collectionOf(
  qrels: Readonly<Record<string, Readonly<Record<string, number>>>>,
  scale: GradeScale,
): Loaded {
  return {
    snapshot: 'memory',
    scale,
    collection: new TestCollection({
      ignoreIdenticalIds: false,
      corpus: new Map(
        ['d1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7'].map((id) => [
          id,
          { title: '', text: id },
        ]),
      ),
      queries: new Map([['q1', 'first query']]),
      qrels: new JsonQrels().parse(JSON.stringify(qrels)),
    }),
  };
}

function judgmentsOf(
  collection: Loaded,
  grades: Readonly<Record<string, Grade>>,
): Judgments {
  return {
    id: 'judgments-1',
    snapshot: collection.snapshot,
    judge: { model: 'a-model', settings: {}, prompt: 'a prompt' },
    qrels: new Map([['q1', new Map(Object.entries(grades))]]),
    failed: [],
    usage: { calls: 1, inputTokens: 1, outputTokens: 1, cost: 0 },
  };
}

test('a graded collection keeps the 0 to 3 of the judge in each hole, beside the grades of people', () => {
  // Arrange
  const collection = collectionOf(
    { q1: { d1: 3, d2: 1, d3: 0 } },
    { relevance: 'graded' },
  );
  const judgments = judgmentsOf(collection, {
    d2: 3,
    d4: 1,
    d5: 3,
    d6: 0,
    d7: 2,
  });

  // Act
  const filled = new HoleFilling().fill(collection, [judgments]);

  // Assert
  assert.deepEqual(JSON.parse(new JsonQrels().stringify(filled.qrels)), {
    q1: { d1: 3, d2: 1, d3: 0, d4: 1, d5: 3, d6: 0, d7: 2 },
  });
});

test('a binary collection makes a judge grade of its relevance level or more 1 and a lower one 0', () => {
  // Arrange
  const collection = collectionOf(
    { q1: { d1: 1 } },
    { relevance: 'binary', relevanceLevel: 2 },
  );
  const judgments = judgmentsOf(collection, {
    d1: 0,
    d2: 0,
    d3: 1,
    d4: 2,
    d5: 3,
  });

  // Act
  const filled = new HoleFilling().fill(collection, [judgments]);

  // Assert
  assert.deepEqual(JSON.parse(new JsonQrels().stringify(filled.qrels)), {
    q1: { d1: 1, d2: 0, d3: 0, d4: 1, d5: 1 },
  });
});

test('a binary scale must name its relevance level, and a graded one cannot', () => {
  // Act
  const scales: GradeScale[] = [
    // @ts-expect-error a binary collection maps the judge's grade at its level
    { relevance: 'binary' },
    // @ts-expect-error a graded collection keeps the judge's grade as given
    { relevance: 'graded', relevanceLevel: 2 },
  ];

  // Assert
  assert.equal(scales.length, 2);
});
