import assert from 'node:assert/strict';

import { test } from '@zukhruf/parameterized-test';

import { type RunSpeed, SpeedRecord } from './index.ts';

const call = {
  replayed: false,
  latencyMs: 3,
  requestModel: 'gpt-4o-mini',
  responseModel: undefined,
  usage: { input: 10, output: 2, cachedInput: 0, cost: 0.25 },
} as const;

const perQuery = {
  latencyMs: { q1: 5, q2: 7 },
  retries: { q1: 0, q2: 1 },
  calls: { q1: [call], q2: [] },
};

const segment = {
  build: { replayed: false, latencyMs: 40, calls: [call] },
  workers: 2,
  concurrency: 4,
  wallMs: 12,
  queries: 1,
} as const;

void test.each<{ readonly kind: string; readonly speed: RunSpeed }>(
  [
    {
      kind: 'whole',
      speed: {
        kind: 'whole',
        build: { replayed: false, latencyMs: 40, calls: [call] },
        workers: 1,
        concurrency: 4,
        wallMs: 12,
        ...perQuery,
      },
    },
    {
      kind: 'resumed',
      speed: {
        kind: 'resumed',
        segments: [segment, { ...segment, wallMs: 30 }],
        ...perQuery,
      },
    },
  ],
  ({ kind, speed }) =>
    test(`a ${kind} run's speed reads back as it was written`, () => {
      const format = new SpeedRecord();

      assert.deepEqual(format.parse(format.stringify(speed)), speed);
    }),
);

void test('a record written before kinds and model calls reads as a whole run of no retry and no call', () => {
  const text = JSON.stringify({
    build: { replayed: false, latencyMs: 40 },
    workers: 1,
    concurrency: 4,
    wallMs: 12,
    latencyMs: { q1: 5 },
  });

  assert.deepEqual(new SpeedRecord().parse(text), {
    kind: 'whole',
    build: { replayed: false, latencyMs: 40, calls: [] },
    workers: 1,
    concurrency: 4,
    wallMs: 12,
    latencyMs: { q1: 5 },
    retries: { q1: 0 },
    calls: { q1: [] },
  });
});

void test.each<{ readonly kind: string; readonly text: string }>(
  [
    { kind: 'text that is no JSON', text: '{"kind":' },
    {
      kind: 'a resumed run of one segment',
      text: JSON.stringify({
        kind: 'resumed',
        segments: [segment],
        ...perQuery,
      }),
    },
    {
      kind: 'a run of no wall time',
      text: JSON.stringify({
        kind: 'whole',
        build: { replayed: true },
        workers: 1,
        concurrency: 4,
        wallMs: 0,
        ...perQuery,
      }),
    },
  ],
  ({ kind, text }) =>
    test(`${kind} is refused with a SyntaxError`, () => {
      assert.throws(() => new SpeedRecord().parse(text), SyntaxError);
    }),
);
