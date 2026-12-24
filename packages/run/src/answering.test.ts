import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';

import type { ModelCall } from '@zukhruf/evals';
import { MemoryCorpus, Topics } from '@zukhruf/evals/ranking';
import { test } from '@zukhruf/parameterized-test';
import type { QueryType, RetrieveOptions } from '@zukhruf/retrieval';

import {
  type Answering,
  InThread,
  OnWorkers,
  type Outcome,
  type Process,
  type Progress,
  Runner,
} from './index.ts';
import {
  type Words,
  wordBuild,
  wordSystemModule,
  wordTopics,
} from './testing/word-system.ts';

const words: Words = {
  documents: ['apple', 'pineapple', 'pear'],
  queries: ['apple', 'pear', 'pine'],
};

// Each strategy over the word system, one worker or more.
const strategies: readonly {
  readonly kind: string;
  readonly answering: (
    words: Words,
    workers: number,
    runner: Runner,
  ) => Answering<QueryType>;
}[] = [
  {
    kind: 'InThread',
    answering: (words, _workers, runner) =>
      new InThread(wordBuild(words), runner),
  },
  {
    kind: 'OnWorkers',
    answering: (words, workers, runner) =>
      new OnWorkers(wordSystemModule(words), { workers, runner }),
  },
];

// A progress that keeps what it is told.
function recording(): Progress & {
  readonly processes: Process[];
  readonly answers: {
    readonly outcome: Outcome;
    readonly calls: readonly ModelCall[];
  }[];
} {
  const processes: Process[] = [];
  const answers: {
    readonly outcome: Outcome;
    readonly calls: readonly ModelCall[];
  }[] = [];
  return {
    processes,
    answers,
    began: async (process) => {
      processes.push(process);
    },
    answered: async (outcome, calls) => {
      answers.push({ outcome, calls });
    },
  };
}

// An outcome without its time, which changes with each run.
function untimed({ latencyMs: _, ...outcome }: Outcome) {
  return outcome;
}

void test('InThread and OnWorkers on 2 workers give the same outcomes, in the order of the topics', async (t) => {
  const runner = new Runner({ depth: 10, concurrency: 2, clock: globalThis });

  const inThread = await new InThread(wordBuild(words), runner).answer(
    wordTopics(words),
  );
  const onWorkers = await new OnWorkers(wordSystemModule(words), {
    workers: 2,
    runner,
  }).answer(wordTopics(words), { signal: t.signal });

  const expected = [
    {
      query: 'apple',
      retries: 0,
      documents: [
        { id: 'apple', score: 3 },
        { id: 'pineapple', score: 2 },
        { id: 'pear', score: 1 },
      ],
    },
    {
      query: 'pear',
      retries: 0,
      documents: [
        { id: 'pear', score: 3 },
        { id: 'apple', score: 2 },
        { id: 'pineapple', score: 1 },
      ],
    },
    {
      query: 'pine',
      retries: 0,
      documents: [
        { id: 'pineapple', score: 3 },
        { id: 'apple', score: 2 },
        { id: 'pear', score: 1 },
      ],
    },
  ];
  assert.deepEqual(inThread.map(untimed), expected);
  assert.deepEqual(onWorkers.map(untimed), expected);
});

void test('OnWorkers builds a system on each of its 3 workers: the build has the model call of each, and InThread builds one', async (t) => {
  const runner = new Runner({ depth: 10, concurrency: 2, clock: globalThis });
  const onWorkers = recording();
  const inThread = recording();

  await new OnWorkers(wordSystemModule(words), { workers: 3, runner }).answer(
    wordTopics(words),
    { progress: onWorkers, signal: t.signal },
  );
  await new InThread(wordBuild(words), runner).answer(wordTopics(words), {
    progress: inThread,
  });

  assert.deepEqual(
    onWorkers.processes.map(({ build, workers, concurrency }) => ({
      models: build.calls.map(({ requestModel }) => requestModel),
      workers,
      concurrency,
    })),
    [
      {
        models: ['mock-words', 'mock-words', 'mock-words'],
        workers: 3,
        concurrency: 2,
      },
    ],
  );
  assert.deepEqual(
    inThread.processes.map(({ build, workers, concurrency }) => ({
      models: build.calls.map(({ requestModel }) => requestModel),
      workers,
      concurrency,
    })),
    [{ models: ['mock-words'], workers: 1, concurrency: 2 }],
  );
});

void test.each(strategies, ({ kind, answering }) =>
  test(`${kind} hands each query's outcome to the progress with the one model call its retrieve made`, async (t) => {
    const progress = recording();

    const outcomes = await answering(
      words,
      2,
      new Runner({ depth: 10, concurrency: 2, clock: globalThis }),
    ).answer(wordTopics(words), {
      progress,
      signal: t.signal,
    });

    assert.deepEqual(
      progress.answers
        .map(({ outcome, calls }) => ({
          query: outcome.query,
          models: calls.map(({ requestModel }) => requestModel),
        }))
        .toSorted((a, b) => a.query.localeCompare(b.query)),
      [
        { query: 'apple', models: ['mock-words'] },
        { query: 'pear', models: ['mock-words'] },
        { query: 'pine', models: ['mock-words'] },
      ],
    );
    assert.deepEqual(
      progress.answers
        .map(({ outcome }) => outcome)
        .toSorted((a, b) => a.query.localeCompare(b.query)),
      outcomes,
    );
  }),
);

void test.each(strategies, ({ kind, answering }) =>
  test(`${kind} stops a query in flight when the signal aborts, and rejects with the abort's reason`, async () => {
    const hanging: Words = {
      documents: ['apple'],
      queries: ['apple', 'hang'],
    };
    const controller = new AbortController();
    const reason = new Error('stopped by the test');

    const answered = answering(
      hanging,
      1,
      new Runner({ depth: 10, concurrency: 2, clock: globalThis }),
    ).answer(wordTopics(hanging), {
      signal: controller.signal,
      progress: {
        began: async () => {},
        // The query "hang" is in flight once "apple" is answered.
        answered: async () => controller.abort(reason),
      },
    });

    await assert.rejects(answered, (error) => error === reason);
  }),
);

void test('OnWorkers rejects with the error of a system module that exports no such factory', async () => {
  const runner = new Runner({ depth: 10, concurrency: 1, clock: globalThis });
  const module = { ...wordSystemModule(words), factory: 'missing' };

  await assert.rejects(
    new OnWorkers(module, { workers: 2, runner }).answer(wordTopics(words)),
    {
      name: 'TypeError',
      message: `${module.url.href} exports no function missing`,
    },
  );
});

void test("InThread, on an abort while queries remain, starts no further retrieve, gives the retrieval in flight the abort, and rejects with the signal's reason once it settles", async () => {
  const topics = new Topics({
    ignoreIdenticalIds: false,
    corpus: new MemoryCorpus(new Map([['d1', { title: '', text: 'd1' }]])),
    queries: new Map([
      ['q1', 'first'],
      ['q2', 'second'],
      ['q3', 'third'],
    ]),
  });
  const asked: PromiseWithResolvers<void> = Promise.withResolvers();
  const settle: PromiseWithResolvers<void> = Promise.withResolvers();
  const events: string[] = [];
  // A retrieval that settles only once the test lets it, after its signal
  // aborted, with the answer it already had: the reason comes from the
  // strategy, not from it.
  const slow = {
    retrieve: async (topic: QueryType, options?: RetrieveOptions) => {
      const query = typeof topic === 'string' ? topic : topic.query;
      events.push(`retrieve ${query}`);
      asked.resolve();
      const signal = options?.signal;
      if (signal === undefined) throw new Error('the retrieval got no signal');
      signal.throwIfAborted();
      signal.addEventListener('abort', () => {
        events.push(`abort ${query}`);
      });
      await settle.promise;
      events.push(`settled ${query}`);
      return {
        passages: [
          { passage: { id: 'd1#1', source: 'd1', text: 'd1', metadata: {} } },
        ],
        failures: new Map(),
      };
    },
  };
  const controller = new AbortController();
  const reason = new Error('stopped');

  const running = new InThread(
    async () => slow,
    new Runner({ depth: 10, concurrency: 1, clock: globalThis }),
  ).answer(topics, { signal: controller.signal });
  await asked.promise;
  const rejected = assert.rejects(running, (thrown) => {
    events.push('rejected');
    return thrown === reason;
  });
  controller.abort(reason);
  // A strategy that does not wait for the retrieval rejects in this turn.
  await setImmediate();
  settle.resolve();

  await rejected;
  assert.deepEqual(events, [
    'retrieve first',
    'abort first',
    'settled first',
    'rejected',
  ]);
});
