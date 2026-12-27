import assert from 'node:assert/strict';

import {
  NormalizedDcg,
  RankedPrecision,
  ReciprocalRank,
  Run,
  TrecQrels,
  TrecRun,
} from '@zukhruf/evals/ranking';
import { test } from '@zukhruf/parameterized-test';

import { MemoryCorpus, RetrievalEvaluator, TestCollection } from './index.ts';

const collection = (qrels: string, ignoreIdenticalIds: boolean) => {
  const judged = new TrecQrels().parse(qrels);
  const documents = new Set(
    [...judged.queries].flatMap((query) => [
      ...judged.case(query).expected.keys(),
    ]),
  );
  return new TestCollection({
    corpus: new MemoryCorpus(
      new Map([...documents].map((id) => [id, { title: undefined, text: id }])),
    ),
    queries: new Map([...judged.queries].map((query) => [query, query])),
    qrels: judged,
    ignoreIdenticalIds,
  });
};

const measures = () => [
  new NormalizedDcg({ k: 3 }),
  new ReciprocalRank(),
  new RankedPrecision({ k: 2 }),
];

void test.each(
  [
    {
      flag: true,
      effect:
        "drops each query's own document, so the next one moves up a rank, as BEIR's ignore_identical_ids does",
      mrr: [
        ['q1', 1],
        ['q2', 1],
      ],
    },
    {
      flag: false,
      effect: "keeps each query's own document at its rank",
      mrr: [
        ['q1', 0.5],
        ['q2', 0.5],
      ],
    },
  ] as const,
  ({ flag, effect, mrr }) =>
    test(`evaluate on a collection with ignoreIdenticalIds ${String(flag)} ${effect}`, () => {
      const evaluator = new RetrievalEvaluator(
        collection('q1 0 a 1\nq1 0 q2 1\nq2 0 b 1\n', flag),
        [new ReciprocalRank()],
      );

      const evaluation = evaluator.evaluate(
        new TrecRun().parse(
          'q1 Q0 q1 1 3 bm25\nq1 Q0 a 2 2 bm25\nq1 Q0 x 3 1 bm25\nq2 Q0 q2 1 2 bm25\nq2 Q0 b 2 1 bm25\n',
          { name: 'bm25' },
        ),
      );

      assert.deepEqual(evaluation.scores.get('RR'), new Map(mrr));
    }),
);

test("evaluate on a collection with ignoreIdenticalIds scores a run whose every document is its query's own 0 on each judged query, as pytrec_eval scores a query with no result", () => {
  const evaluator = new RetrievalEvaluator(
    collection('q1 0 a 1\nq1 0 q2 1\nq2 0 b 1\n', true),
    measures(),
  );

  const evaluation = evaluator.evaluate(
    new TrecRun().parse('q1 Q0 q1 1 1 self\nq2 Q0 q2 1 1 self\n', {
      name: 'self',
    }),
  );

  assert.deepEqual(evaluation, {
    run: 'self',
    scores: new Map(
      ['nDCG@3', 'RR', 'P@2'].map((name) => [
        name,
        new Map([
          ['q1', 0],
          ['q2', 0],
        ]),
      ]),
    ),
    meanScores: new Map([
      ['nDCG@3', 0],
      ['RR', 0],
      ['P@2', 0],
    ]),
  });
});

void test.each(
  [
    {
      effect:
        "drops only the query's own document when another document ranks above it",
      qrels: 'q1 0 a 1\nq1 0 b 1\n',
      run: 'q1 Q0 b 1 3 bm25\nq1 Q0 q1 2 2 bm25\nq1 Q0 a 3 1 bm25\n',
      measure: new RankedPrecision({ k: 2 }),
      scores: [['q1', 1]],
    },
    {
      effect: 'keeps a document whose id is the id of another query',
      qrels: 'q1 0 q2 1\nq2 0 b 1\n',
      run: 'q1 Q0 q2 1 1 bm25\nq2 Q0 b 1 1 bm25\n',
      measure: new ReciprocalRank(),
      scores: [
        ['q1', 1],
        ['q2', 1],
      ],
    },
    {
      effect:
        "gives the query's own document no credit when the qrels judge it relevant",
      qrels: 'q1 0 q1 1\n',
      run: 'q1 Q0 q1 1 2 bm25\nq1 Q0 x 2 1 bm25\n',
      measure: new ReciprocalRank(),
      scores: [['q1', 0]],
    },
  ] as const,
  ({ effect, qrels, run, measure, scores }) =>
    test(`evaluate on a collection with ignoreIdenticalIds true ${effect}`, () => {
      const evaluator = new RetrievalEvaluator(collection(qrels, true), [
        measure,
      ]);

      const evaluation = evaluator.evaluate(
        new TrecRun().parse(run, { name: 'bm25' }),
      );

      assert.deepEqual(evaluation.scores.get(measure.name), new Map(scores));
    }),
);

test('a list that names one measure twice is a RangeError that names the measure', () => {
  const judged = collection('q1 0 a 1\n', false);

  assert.throws(
    () =>
      new RetrievalEvaluator(judged, [
        new ReciprocalRank(),
        new ReciprocalRank(),
      ]),
    {
      name: 'RangeError',
      message: 'A list of measures names each measure once; named again: RR',
    },
  );
});

test('evaluate scores a run with the grades of the qrels', () => {
  const evaluator = new RetrievalEvaluator(
    collection('q1 0 a 1\nq1 0 b 2\n', false),
    [new NormalizedDcg({ k: 3 })],
  );

  const evaluation = evaluator.evaluate(
    new TrecRun().parse('q1 Q0 a 1 2 bm25\nq1 Q0 b 2 1 bm25\n', {
      name: 'bm25',
    }),
  );

  // The gain of a document is its grade, and its discount is log2(rank + 1).
  const dcg = 1 + 2 / Math.log2(3);
  const idealDcg = 2 + 1 / Math.log2(3);
  assert.deepEqual(
    evaluation.scores.get('nDCG@3'),
    new Map([['q1', dcg / idealDcg]]),
  );
});

test('evaluate scores a run that answers no query 0 on each judged query', () => {
  const evaluator = new RetrievalEvaluator(
    collection('q1 0 a 1\nq2 0 b 1\n', false),
    [new ReciprocalRank()],
  );

  const evaluation = evaluator.evaluate(new Run(new Map(), { name: 'none' }));

  assert.deepEqual(
    evaluation.scores.get('RR'),
    new Map([
      ['q1', 0],
      ['q2', 0],
    ]),
  );
});

test('one evaluator scores each of two runs on its own ranking', () => {
  const evaluator = new RetrievalEvaluator(collection('q1 0 a 1\n', false), [
    new ReciprocalRank(),
  ]);

  const found = evaluator.evaluate(
    new TrecRun().parse('q1 Q0 a 1 1 bm25\n', { name: 'bm25' }),
  );
  const missed = evaluator.evaluate(
    new TrecRun().parse('q1 Q0 x 1 1 dense\n', { name: 'dense' }),
  );

  assert.deepEqual(found.scores.get('RR'), new Map([['q1', 1]]));
  assert.deepEqual(missed.scores.get('RR'), new Map([['q1', 0]]));
});

test('evaluate gives the name of the run and the mean of each measure over the judged queries', () => {
  const evaluator = new RetrievalEvaluator(
    collection('q1 0 a 1\nq2 0 b 1\n', false),
    [new ReciprocalRank(), new RankedPrecision({ k: 2 })],
  );

  const evaluation = evaluator.evaluate(
    new TrecRun().parse(
      'q1 Q0 a 1 1 bm25\nq2 Q0 x 1 2 bm25\nq2 Q0 b 2 1 bm25\n',
      { name: 'bm25' },
    ),
  );

  assert.equal(evaluation.run, 'bm25');
  assert.deepEqual(
    evaluation.meanScores,
    new Map([
      ['RR', 0.75],
      ['P@2', 0.5],
    ]),
  );
});
