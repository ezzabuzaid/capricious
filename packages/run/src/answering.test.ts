import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';
import { BroadcastChannel } from 'node:worker_threads';

import type { ModelCall } from '@zukhruf/evals';
import { MemoryCorpus, Topics } from '@zukhruf/evals/ranking';
import { TemporaryFiles } from '@zukhruf/fs';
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
import { failingSystemModule } from './testing/failing-system.ts';
import {
  type Words,
  wordBuild,
  wordSystemModule,
  wordTopics,
} from './testing/word-system.ts';
import {
  heldBuildSystemModule,
  listeningSystemModule,
} from './testing/worker-systems.ts';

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

void test('OnWorkers names the system module and the exit code of a worker that exits in the middle of a query', async () => {
  const failing = { documents: ['apple'], queries: ['fail'] };
  const module = failingSystemModule({ ...failing, end: 'exit' });
  const runner = new Runner({ depth: 10, concurrency: 1, clock: globalThis });

  await assert.rejects(
    new OnWorkers(module, { workers: 2, runner }).answer(wordTopics(failing)),
    {
      name: 'Error',
      message: `a worker of ${module.url.href} exited with code 3 before its queries were answered`,
    },
  );
});

void test('OnWorkers rejects with the message and the code of an error that holds a function', async () => {
  const failing = { documents: ['apple'], queries: ['fail'] };
  const module = failingSystemModule({ ...failing, end: 'function field' });
  const runner = new Runner({ depth: 10, concurrency: 1, clock: globalThis });

  await assert.rejects(
    new OnWorkers(module, { workers: 1, runner }).answer(wordTopics(failing)),
    { name: 'Error', message: 'the index is closed', code: 'E_CLOSED' },
  );
});

void test("OnWorkers rejects with the name, the code and the fields of a system's own error", async () => {
  const failing = { documents: ['apple'], queries: ['fail'] };
  const module = failingSystemModule({ ...failing, end: 'named error' });
  const runner = new Runner({ depth: 10, concurrency: 1, clock: globalThis });

  await assert.rejects(
    new OnWorkers(module, { workers: 1, runner }).answer(wordTopics(failing)),
    {
      name: 'QuotaError',
      message: 'the quota is spent',
      code: 'E_QUOTA',
      limit: 3,
    },
  );
});

void test('OnWorkers rejects with an AggregateError that holds the errors of the one a system throws', async () => {
  const failing = { documents: ['apple'], queries: ['fail'] };
  const module = failingSystemModule({ ...failing, end: 'aggregate error' });
  const runner = new Runner({ depth: 10, concurrency: 1, clock: globalThis });

  await assert.rejects(
    new OnWorkers(module, { workers: 1, runner }).answer(wordTopics(failing)),
    (error) => {
      assert.ok(error instanceof AggregateError);
      assert.equal(error.message, 'no host answered');
      assert.deepEqual(error.errors, [
        new Error('the first host refused'),
        new Error('the second host refused'),
      ]);
      return true;
    },
  );
});

void test('OnWorkers rejects with a SuppressedError that holds both errors of the one a system throws', async () => {
  const failing = { documents: ['apple'], queries: ['fail'] };
  const module = failingSystemModule({ ...failing, end: 'suppressed error' });
  const runner = new Runner({ depth: 10, concurrency: 1, clock: globalThis });

  await assert.rejects(
    new OnWorkers(module, { workers: 1, runner }).answer(wordTopics(failing)),
    (error) => {
      assert.ok(error instanceof SuppressedError);
      assert.deepEqual(error.error, new Error('the index did not close'));
      assert.deepEqual(error.suppressed, new Error('the query failed'));
      return true;
    },
  );
});

void test('OnWorkers rejects with the error of a query while another query of the same worker answers only an abort', async () => {
  const failing = { documents: ['apple'], queries: ['hang', 'fail'] };
  const module = failingSystemModule({ ...failing, end: 'named error' });
  const runner = new Runner({ depth: 10, concurrency: 2, clock: globalThis });

  await assert.rejects(
    new OnWorkers(module, { workers: 1, runner }).answer(wordTopics(failing)),
    { name: 'QuotaError', message: 'the quota is spent' },
  );
});

void test('OnWorkers rejects when a system throws an error whose message is an object', async () => {
  const failing = { documents: ['apple'], queries: ['fail'] };
  const module = failingSystemModule({ ...failing, end: 'object message' });
  const runner = new Runner({ depth: 10, concurrency: 1, clock: globalThis });

  await assert.rejects(
    new OnWorkers(module, { workers: 1, runner }).answer(wordTopics(failing)),
    { name: 'Error', code: 'E_REFUSED' },
  );
});

void test('OnWorkers ends the thread of a system that listens on its port', async (t) => {
  const outcomes = await new OnWorkers(listeningSystemModule(words), {
    workers: 2,
    runner: new Runner({ depth: 10, concurrency: 1, clock: globalThis }),
  }).answer(wordTopics(words), { signal: t.signal });

  assert.deepEqual(
    outcomes.map(({ query }) => query),
    words.queries,
  );
});

void test('OnWorkers, on an abort in the same tick as the call, rejects with its reason once each worker has built its system and disposed of its scope', async () => {
  await using disposed = await new TemporaryFiles().directory(
    'capricious-run-',
  );
  const channel = new BroadcastChannel(disposed.path);
  try {
    const building: PromiseWithResolvers<void> = Promise.withResolvers();
    let builds = 0;
    channel.addEventListener('message', () => {
      if (++builds === 2) building.resolve();
    });
    const controller = new AbortController();
    const reason = new Error('stopped by the test');

    const answered = new OnWorkers(
      heldBuildSystemModule({
        ...words,
        channel: disposed.path,
        disposed: disposed.path,
      }),
      {
        workers: 2,
        runner: new Runner({ depth: 10, concurrency: 1, clock: globalThis }),
      },
    ).answer(wordTopics(words), { signal: controller.signal });
    controller.abort(reason);
    const rejected = assert.rejects(answered, (error) => error === reason);
    // Each worker was told to close before its build said that it runs.
    await building.promise;
    channel.postMessage('finish');

    await rejected;
    assert.equal((await readdir(disposed.path)).length, 2);
  } finally {
    channel.close();
  }
});

void test.each(strategies, ({ kind, answering }) =>
  test(`${kind} answers every query at a concurrency of Infinity`, async (t) => {
    const outcomes = await answering(
      words,
      2,
      new Runner({ depth: 10, concurrency: Infinity, clock: globalThis }),
    ).answer(wordTopics(words), { signal: t.signal });

    assert.deepEqual(
      outcomes.map(({ query }) => query),
      words.queries,
    );
  }),
);

void test.each(strategies, ({ kind, answering }) =>
  test(`${kind} rejects with the error of a progress that rejects the first outcome, and leaves the later queries unasked`, async () => {
    const full = new Error('the disk is full');
    const told: string[] = [];

    await assert.rejects(
      answering(
        words,
        1,
        new Runner({ depth: 10, concurrency: 1, clock: globalThis }),
      ).answer(wordTopics(words), {
        progress: {
          began: async () => {},
          answered: async ({ query }) => {
            told.push(query);
            if (query === 'apple') throw full;
          },
        },
      }),
      (error) => error === full,
    );

    // On a worker, the query after the first may be asked before the
    // rejection is read.
    assert.equal(told.includes('pine'), false);
  }),
);

void test.each(strategies, ({ kind, answering }) =>
  test(`${kind} waits for the progress of the last outcome, and rejects with the error it ends with`, async () => {
    const last: Words = { documents: ['apple'], queries: ['apple'] };
    const full = new Error('the disk is full');

    await assert.rejects(
      answering(
        last,
        1,
        new Runner({ depth: 10, concurrency: 1, clock: globalThis }),
      ).answer(wordTopics(last), {
        progress: {
          began: async () => {},
          answered: async () => {
            await setImmediate();
            throw full;
          },
        },
      }),
      (error) => error === full,
    );
  }),
);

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
