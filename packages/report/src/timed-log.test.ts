import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ModelCall } from '@zukhruf/evals';
import { type Run, type RunScores, TrecRun } from '@zukhruf/evals/ranking';

import type { RunSpeed } from '@capricious/run';

import { timedLog } from './index.ts';

// The scores of a run on ndcg for each query, as trec_eval -q gives them.
function ndcgScores(run: string, queries: readonly string[]): RunScores {
  return {
    run,
    scores: new Map([
      ['ndcg', new Map(queries.map((query, at) => [query, 0.1 * (at + 1)]))],
    ]),
  };
}

// A TREC run of one document for each query.
function trecRun(name: string, queries: readonly string[]): Run {
  return new TrecRun().parse(
    queries.map((query) => `${query} Q0 d1 1 0.9 ${name}\n`).join(''),
    { name },
  );
}

function modelCall(latencyMs: number): ModelCall {
  return {
    replayed: false,
    latencyMs,
    requestModel: 'gpt',
    responseModel: 'gpt',
    usage: undefined,
  };
}

void test('a whole record shows its build as recorded and its concurrency as its workers times the concurrency of each', () => {
  const queries = ['q1', 'q2'];
  const built = {
    replayed: false,
    latencyMs: 250,
    calls: [modelCall(90)],
  } as const;
  const speed = (build: Extract<RunSpeed, { kind: 'whole' }>['build']) =>
    ({
      kind: 'whole',
      build,
      workers: 2,
      concurrency: 3,
      wallMs: 1800,
      latencyMs: { q1: 40, q2: 60 },
      retries: { q1: 0, q2: 0 },
      calls: { q1: [], q2: [] },
    }) satisfies RunSpeed;

  const fresh = timedLog(
    ndcgScores('bm25', queries),
    trecRun('bm25', queries),
    speed(built),
    new Date(0),
  );
  const replayed = timedLog(
    ndcgScores('bm25', queries),
    trecRun('bm25', queries),
    speed({ replayed: true }),
    new Date(0),
  );

  assert.deepEqual(fresh.info, {
    id: 'bm25',
    label: 'bm25',
    createdAt: new Date(0),
    kind: 'whole',
    build: built,
    wall: { ms: 1800, concurrency: 6 },
  });
  assert.deepEqual(replayed.info, {
    id: 'bm25',
    label: 'bm25',
    createdAt: new Date(0),
    kind: 'whole',
    build: { replayed: true },
    wall: { ms: 1800, concurrency: 6 },
  });
});

void test('a resumed record shows each of its segments in order, with its build, its wall time at its workers times the concurrency of each, and the queries it answered', () => {
  const queries = ['q1', 'q2', 'q3'];
  const build = (latencyMs: number) =>
    ({ replayed: false, latencyMs, calls: [] }) as const;
  const speed: RunSpeed = {
    kind: 'resumed',
    segments: [
      {
        build: build(200),
        workers: 1,
        concurrency: 4,
        wallMs: 500,
        queries: 1,
      },
      {
        build: build(210),
        workers: 2,
        concurrency: 3,
        wallMs: 400,
        queries: 1,
      },
      {
        build: build(220),
        workers: 3,
        concurrency: 5,
        wallMs: 300,
        queries: 1,
      },
    ],
    latencyMs: { q1: 40, q2: 50, q3: 60 },
    retries: { q1: 0, q2: 0, q3: 0 },
    calls: { q1: [], q2: [], q3: [] },
  };

  const log = timedLog(
    ndcgScores('dense', queries),
    trecRun('dense', queries),
    speed,
    new Date(0),
  );

  assert.deepEqual(log.info, {
    id: 'dense',
    label: 'dense',
    createdAt: new Date(0),
    kind: 'resumed',
    segments: [
      { build: build(200), wall: { ms: 500, concurrency: 4 }, answers: 1 },
      { build: build(210), wall: { ms: 400, concurrency: 6 }, answers: 1 },
      { build: build(220), wall: { ms: 300, concurrency: 15 }, answers: 1 },
    ],
  });
});

void test("each query's sample is timed with the record's time of its retrieve and holds the record's model calls of it", () => {
  const queries = ['q1', 'q2'];
  const speed: RunSpeed = {
    kind: 'whole',
    build: { replayed: true },
    workers: 1,
    concurrency: 1,
    wallMs: 100,
    latencyMs: { q1: 40, q2: 60 },
    retries: { q1: 0, q2: 1 },
    calls: { q1: [modelCall(30)], q2: [modelCall(20), modelCall(25)] },
  };

  const log = timedLog(
    ndcgScores('hybrid', queries),
    trecRun('hybrid', queries),
    speed,
    new Date(0),
  );

  assert.deepEqual(
    log.samples.map(({ test, call, calls }) => ({ test, call, calls })),
    [
      {
        test: 'q1',
        call: { replayed: false, latencyMs: 40 },
        calls: [modelCall(30)],
      },
      {
        test: 'q2',
        call: { replayed: false, latencyMs: 60 },
        calls: [modelCall(20), modelCall(25)],
      },
    ],
  );
});

void test('a record that holds no time of a query the scores hold throws a RangeError naming the run and the query', () => {
  const queries = ['q1', 'q2'];
  const speed: RunSpeed = {
    kind: 'whole',
    build: { replayed: true },
    workers: 1,
    concurrency: 1,
    wallMs: 100,
    latencyMs: { q1: 40 },
    retries: { q1: 0 },
    calls: { q1: [], q2: [] },
  };

  assert.throws(
    () =>
      timedLog(
        ndcgScores('bm25', queries),
        trecRun('bm25', queries),
        speed,
        new Date(0),
      ),
    {
      name: 'RangeError',
      message:
        'the speed record of bm25 holds no time of query q2, which its scores hold: the record is of another run',
    },
  );
});

void test('a record that holds no model calls of a query the scores hold throws a RangeError naming the run and the query', () => {
  const queries = ['q1', 'q2'];
  const speed: RunSpeed = {
    kind: 'whole',
    build: { replayed: true },
    workers: 1,
    concurrency: 1,
    wallMs: 100,
    latencyMs: { q1: 40, q2: 60 },
    retries: { q1: 0, q2: 0 },
    calls: { q2: [] },
  };

  assert.throws(
    () =>
      timedLog(
        ndcgScores('bm25', queries),
        trecRun('bm25', queries),
        speed,
        new Date(0),
      ),
    {
      name: 'RangeError',
      message:
        'the speed record of bm25 holds no model calls of query q1, which its scores hold: the record is of another run',
    },
  );
});

void test("the log's id and label are the run its scores are of, and it keeps the date it was given", () => {
  const queries = ['q1'];
  const speed: RunSpeed = {
    kind: 'whole',
    build: { replayed: true },
    workers: 1,
    concurrency: 1,
    wallMs: 100,
    latencyMs: { q1: 40 },
    retries: { q1: 0 },
    calls: { q1: [] },
  };
  const createdAt = new Date('2026-12-18T10:00:00Z');

  const log = timedLog(
    ndcgScores('bm25@HEAD~1', queries),
    trecRun('bm25@HEAD~1', queries),
    speed,
    createdAt,
  );

  assert.deepEqual(
    {
      id: log.info.id,
      label: log.info.label,
      createdAt: log.info.createdAt,
    },
    { id: 'bm25@HEAD~1', label: 'bm25@HEAD~1', createdAt },
  );
});

void test('a run of another name than the run its scores are of throws a TypeError', () => {
  const queries = ['q1'];
  const speed: RunSpeed = {
    kind: 'whole',
    build: { replayed: true },
    workers: 1,
    concurrency: 1,
    wallMs: 100,
    latencyMs: { q1: 40 },
    retries: { q1: 0 },
    calls: { q1: [] },
  };

  assert.throws(
    () =>
      timedLog(
        ndcgScores('bm25@HEAD~1', queries),
        trecRun('bm25', queries),
        speed,
        new Date(0),
      ),
    { name: 'TypeError' },
  );
});
