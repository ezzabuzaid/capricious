import assert from 'node:assert/strict';
import { test } from 'node:test';

import { JsonQrels, TestCollection, TrecRun } from '@zukhruf/evals/ranking';
import type { Passage, RankedPassage, ScoredPassage } from '@zukhruf/retrieval';

import { Runner } from './index.ts';

// q1 over three documents, each judged.
function collection(): TestCollection {
  return new TestCollection({
    ignoreIdenticalIds: false,
    corpus: new Map(
      ['d1', 'd2', 'd3'].map((id) => [id, { title: '', text: id }]),
    ),
    queries: new Map([['q1', 'the query']]),
    qrels: new JsonQrels().parse('{"q1":{"d1":2,"d2":1,"d3":0}}'),
  });
}

function passage(id: string, source: string): Passage {
  return { id, source, text: id, metadata: {} };
}

test('a scored answer with tied scores keeps its order in the run file, each document scored by its place from the last', async () => {
  // d2 before d3 under one score: trec_eval would put the greater id, d3, first.
  const passages: ScoredPassage[] = [
    { passage: passage('d1#1', 'd1'), score: 2.5 },
    { passage: passage('d2#1', 'd2'), score: 1 },
    { passage: passage('d3#1', 'd3'), score: 1 },
  ];
  const scored = {
    retrieve: async () => ({ passages, failures: new Map() }),
  };

  const [timed] = await new Runner({ depth: 10, concurrency: 1 }).run(
    collection(),
    new Map([['scored', scored]]),
  );

  assert.ok(timed);
  assert.equal(
    new TrecRun().stringify(timed.run),
    'q1 Q0 d1 1 3 scored\nq1 Q0 d2 2 2 scored\nq1 Q0 d3 3 1 scored\n',
  );
});

test('an answer of order only keeps its order in the run file, each document scored by its place from the last', async () => {
  const passages: RankedPassage[] = [
    { passage: passage('d3#1', 'd3') },
    { passage: passage('d1#1', 'd1') },
    { passage: passage('d2#1', 'd2') },
  ];
  const ranked = {
    retrieve: async () => ({ passages, failures: new Map() }),
  };

  const [timed] = await new Runner({ depth: 10, concurrency: 1 }).run(
    collection(),
    new Map([['ranked', ranked]]),
  );

  assert.ok(timed);
  assert.equal(
    new TrecRun().stringify(timed.run),
    'q1 Q0 d3 1 3 ranked\nq1 Q0 d1 2 2 ranked\nq1 Q0 d2 3 1 ranked\n',
  );
});

test('a document takes the place of the first passage of its source, and its later passages take none (MaxP)', async () => {
  const passages: RankedPassage[] = [
    { passage: passage('d2#1', 'd2') },
    { passage: passage('d1#1', 'd1') },
    { passage: passage('d2#2', 'd2') },
    { passage: passage('d3#1', 'd3') },
  ];
  const ranked = {
    retrieve: async () => ({ passages, failures: new Map() }),
  };

  const [timed] = await new Runner({ depth: 10, concurrency: 1 }).run(
    collection(),
    new Map([['ranked', ranked]]),
  );

  assert.ok(timed);
  assert.equal(
    new TrecRun().stringify(timed.run),
    'q1 Q0 d2 1 3 ranked\nq1 Q0 d1 2 2 ranked\nq1 Q0 d3 3 1 ranked\n',
  );
});
