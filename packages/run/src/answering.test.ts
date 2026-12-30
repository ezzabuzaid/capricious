import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { glob, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { inspect } from 'node:util';
import { BroadcastChannel, type Worker } from 'node:worker_threads';

import { test } from '@testrig/parameterized';
import { untilAborted } from '@zukhruf/async';
import type { ModelCall } from '@zukhruf/evals';
import { TemporaryFiles } from '@zukhruf/fs';
import type { QueryType, RetrieveOptions } from '@zukhruf/retrieval';

import { MemoryCorpus, Topics } from '@capricious/collections';

import {
  type Answering,
  InThread,
  OnWorkers,
  type Outcome,
  type Process,
  type Progress,
  RunError,
  RunJournals,
  Runner,
  SystemFailedError,
} from './index.ts';
import {
  type Failing,
  failingSystem,
  failingSystemModule,
} from './testing/failing-system.ts';
import {
  type Words,
  wordBuild,
  wordSystemModule,
  wordTopics,
} from './testing/word-system.ts';
import {
  type HeldBuild,
  heldBuildSystem,
  heldBuildSystemModule,
  listeningSystemModule,
  unlistedSystem,
  unlistedSystemModule,
  unrefDisposeSystemModule,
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

// Each strategy over a system whose build ends as its data says.
const heldStrategies: readonly {
  readonly kind: string;
  readonly answering: (
    held: HeldBuild,
    runner: Runner,
  ) => Promise<Answering<QueryType>>;
}[] = [
  {
    kind: 'InThread',
    answering: async (held, runner) =>
      new InThread((await heldBuildSystem(held)).build, runner),
  },
  {
    kind: 'OnWorkers',
    answering: async (held, runner) =>
      new OnWorkers(heldBuildSystemModule(held), { workers: 1, runner }),
  },
];

// What the builds of a held system say. A wait ends with the test's signal, so a
// hang fails the test, and the disposal lets each build finish.
class Builds implements Disposable {
  readonly #channel: BroadcastChannel;
  readonly #signal: AbortSignal;
  readonly #said: unknown[] = [];

  constructor(folder: string, signal: AbortSignal) {
    this.#signal = signal;
    this.#channel = new BroadcastChannel(folder);
    this.#channel.addEventListener('message', ({ data }) => {
      this.#said.push(data);
    });
  }

  async said(
    word: 'building' | 'built' | 'disposed',
    times: number,
  ): Promise<void> {
    while (this.#said.filter((said) => said === word).length < times)
      await once(this.#channel, 'message', { signal: this.#signal });
  }

  finish(): void {
    this.#channel.postMessage('finish');
  }

  [Symbol.dispose](): void {
    this.finish();
    this.#channel.close();
  }
}

// What each disposed scope of a held system wrote.
async function disposals(folder: string): Promise<string[]> {
  const files = await Array.fromAsync(glob('disposed-*', { cwd: folder }));
  return await Promise.all(
    files.map((file) => readFile(join(folder, file), 'utf8')),
  );
}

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
    { signal: t.signal },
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
    signal: t.signal,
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

void test.each(strategies, ({ kind, answering }) =>
  test(`${kind} rejects with the abort's reason itself when a person can fix that reason`, async () => {
    const hanging: Words = {
      documents: ['apple'],
      queries: ['apple', 'hang'],
    };
    const controller = new AbortController();
    const reason = new RunError(new Map());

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

void test('OnWorkers rejects with the error of a system module that exports no such factory', async (t) => {
  const runner = new Runner({ depth: 10, concurrency: 1, clock: globalThis });
  const module = { ...wordSystemModule(words), factory: 'missing' };

  await assert.rejects(
    new OnWorkers(module, { workers: 2, runner }).answer(wordTopics(words), {
      signal: t.signal,
    }),
    {
      name: 'TypeError',
      message: `${module.url.href} exports no function missing`,
    },
  );
});

void test('OnWorkers names the system module and the exit code of a worker that exits in the middle of a query', async (t) => {
  const failing = { documents: ['apple'], queries: ['fail'] };
  const module = failingSystemModule({ ...failing, end: 'exit' });
  const runner = new Runner({ depth: 10, concurrency: 1, clock: globalThis });

  await assert.rejects(
    new OnWorkers(module, { workers: 2, runner }).answer(wordTopics(failing), {
      signal: t.signal,
    }),
    {
      name: 'Error',
      message: `a worker of ${module.url.href} exited with code 3 before its queries were answered`,
    },
  );
});

void test('OnWorkers rejects with the message and the code of an error that holds a function', async (t) => {
  const failing = { documents: ['apple'], queries: ['fail'] };
  const module = failingSystemModule({ ...failing, end: 'function field' });
  const runner = new Runner({ depth: 10, concurrency: 1, clock: globalThis });

  await assert.rejects(
    new OnWorkers(module, { workers: 1, runner }).answer(wordTopics(failing), {
      signal: t.signal,
    }),
    { name: 'Error', message: 'the index is closed', code: 'E_CLOSED' },
  );
});

void test("OnWorkers rejects with the name, the code and the fields of a system's own error", async (t) => {
  const failing = { documents: ['apple'], queries: ['fail'] };
  const module = failingSystemModule({ ...failing, end: 'named error' });
  const runner = new Runner({ depth: 10, concurrency: 1, clock: globalThis });

  await assert.rejects(
    new OnWorkers(module, { workers: 1, runner }).answer(wordTopics(failing), {
      signal: t.signal,
    }),
    {
      name: 'QuotaError',
      message: 'the quota is spent',
      code: 'E_QUOTA',
      limit: 3,
    },
  );
});

void test.each<{
  readonly kind: string;
  readonly answering: (
    failing: Failing,
    runner: Runner,
  ) => Promise<Answering<QueryType>>;
}>(
  [
    {
      kind: 'InThread',
      answering: async (failing, runner) =>
        new InThread((await failingSystem(failing)).build, runner),
    },
    {
      kind: 'OnWorkers',
      answering: async (failing, runner) =>
        new OnWorkers(failingSystemModule(failing), { workers: 1, runner }),
    },
  ],
  ({ kind, answering }) =>
    test(`${kind} rejects with a SystemFailedError that holds no request when the provider refuses a model call`, async (t) => {
      const failing: Failing = {
        documents: ['apple'],
        queries: ['fail'],
        end: 'refused call',
      };
      const strategy = await answering(
        failing,
        new Runner({ depth: 10, concurrency: 1, clock: globalThis }),
      );

      await assert.rejects(
        strategy.answer(wordTopics(failing), { signal: t.signal }),
        (error) => {
          assert.ok(error instanceof SystemFailedError);
          assert.equal(
            error.message,
            'The model call failed with HTTP 401: Incorrect API key provided',
          );
          assert.ok(!inspect(error).includes('the request body'));
          return true;
        },
      );
    }),
);

void test.each<{
  readonly kind: string;
  readonly answering: (
    words: Words,
    runner: Runner,
  ) => Promise<Answering<QueryType>>;
}>(
  [
    {
      kind: 'InThread',
      answering: async (words, runner) =>
        new InThread((await unlistedSystem(words)).build, runner),
    },
    {
      kind: 'OnWorkers',
      answering: async (words, runner) =>
        new OnWorkers(unlistedSystemModule(words), { workers: 1, runner }),
    },
  ],
  ({ kind, answering }) =>
    test(`${kind} refuses a system with no list unavailable when it is built, before any query, with a TypeError that says what to write`, async (t) => {
      const progress = recording();
      const strategy = await answering(
        words,
        new Runner({ depth: 10, concurrency: 1, clock: globalThis }),
      );

      await assert.rejects(
        strategy.answer(wordTopics(words), { progress, signal: t.signal }),
        {
          name: 'TypeError',
          message:
            'the system has no list `unavailable`: write `unavailable: []` beside its `retrieve`, or list there the classes of the errors that mean that its source did not answer, so a query that ends in one is asked again',
        },
      );
      assert.deepEqual(progress.processes, []);
      assert.deepEqual(progress.answers, []);
    }),
);

void test('OnWorkers rejects with an AggregateError that holds the errors of the one a system throws', async (t) => {
  const failing = { documents: ['apple'], queries: ['fail'] };
  const module = failingSystemModule({ ...failing, end: 'aggregate error' });
  const runner = new Runner({ depth: 10, concurrency: 1, clock: globalThis });

  await assert.rejects(
    new OnWorkers(module, { workers: 1, runner }).answer(wordTopics(failing), {
      signal: t.signal,
    }),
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

void test('OnWorkers rejects with a SuppressedError that holds both errors of the one a system throws', async (t) => {
  const failing = { documents: ['apple'], queries: ['fail'] };
  const module = failingSystemModule({ ...failing, end: 'suppressed error' });
  const runner = new Runner({ depth: 10, concurrency: 1, clock: globalThis });

  await assert.rejects(
    new OnWorkers(module, { workers: 1, runner }).answer(wordTopics(failing), {
      signal: t.signal,
    }),
    (error) => {
      assert.ok(error instanceof SuppressedError);
      assert.deepEqual(error.error, new Error('the index did not close'));
      assert.deepEqual(error.suppressed, new Error('the query failed'));
      return true;
    },
  );
});

void test('OnWorkers rejects with the error of a query while another query of the same worker answers only an abort', async (t) => {
  const failing = { documents: ['apple'], queries: ['hang', 'fail'] };
  const module = failingSystemModule({ ...failing, end: 'named error' });
  const runner = new Runner({ depth: 10, concurrency: 2, clock: globalThis });

  await assert.rejects(
    new OnWorkers(module, { workers: 1, runner }).answer(wordTopics(failing), {
      signal: t.signal,
    }),
    { name: 'QuotaError', message: 'the quota is spent' },
  );
});

void test('OnWorkers rejects when a system throws an error whose message is an object', async (t) => {
  const failing = { documents: ['apple'], queries: ['fail'] };
  const module = failingSystemModule({ ...failing, end: 'object message' });
  const runner = new Runner({ depth: 10, concurrency: 1, clock: globalThis });

  await assert.rejects(
    new OnWorkers(module, { workers: 1, runner }).answer(wordTopics(failing), {
      signal: t.signal,
    }),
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

void test.each(heldStrategies, ({ kind, answering }) =>
  test(`${kind} rejects with the reason of an abort in the same tick as the call, of a build that never settles`, async (t) => {
    await using folder = await new TemporaryFiles().directory(
      'capricious-run-',
    );
    const controller = new AbortController();
    const reason = new Error('stopped by the test');
    const strategy = await answering(
      { ...words, folder: folder.path, first: 'never', others: 'never' },
      new Runner({ depth: 10, concurrency: 1, clock: globalThis }),
    );

    const answered = strategy.answer(wordTopics(words), {
      signal: controller.signal,
    });
    controller.abort(reason);

    await assert.rejects(
      untilAborted(answered, t.signal),
      (error) => error === reason,
    );
  }),
);

void test.each(heldStrategies, ({ kind, answering }) =>
  test(`${kind} rejects with the reason of an abort while a build that never settles is pending`, async (t) => {
    await using folder = await new TemporaryFiles().directory(
      'capricious-run-',
    );
    using builds = new Builds(folder.path, t.signal);
    const controller = new AbortController();
    const reason = new Error('stopped by the test');
    const strategy = await answering(
      { ...words, folder: folder.path, first: 'never', others: 'never' },
      new Runner({ depth: 10, concurrency: 1, clock: globalThis }),
    );

    const answered = strategy.answer(wordTopics(words), {
      signal: controller.signal,
    });
    await builds.said('building', 1);
    controller.abort(reason);

    await assert.rejects(
      untilAborted(answered, t.signal),
      (error) => error === reason,
    );
  }),
);

void test('OnWorkers ends the thread of a build that never settles, after an abort', async (t) => {
  await using folder = await new TemporaryFiles().directory('capricious-run-');
  using builds = new Builds(folder.path, t.signal);
  using listening = new DisposableStack();
  const controller = new AbortController();
  const reason = new Error('stopped by the test');
  // The tests of this file run at the same time: a worker is told in the async
  // context that started it, so only this test's worker is kept.
  const own = new AsyncLocalStorage<true>();
  const workers: Worker[] = [];
  const keep = (worker: Worker) => {
    if (own.getStore()) workers.push(worker);
  };
  process.on('worker', keep);
  listening.defer(() => {
    process.off('worker', keep);
  });
  const answering = new OnWorkers(
    heldBuildSystemModule({
      ...words,
      folder: folder.path,
      first: 'never',
      others: 'never',
    }),
    {
      workers: 1,
      runner: new Runner({ depth: 10, concurrency: 1, clock: globalThis }),
    },
  );

  const answered = own.run(true, () =>
    answering.answer(wordTopics(words), { signal: controller.signal }),
  );
  await builds.said('building', 1);
  assert.equal(workers.length, 1);
  const exited = Promise.all(
    workers.map((worker) => once(worker, 'exit', { signal: t.signal })),
  );
  controller.abort(reason);

  await assert.rejects(
    untilAborted(answered, t.signal),
    (error) => error === reason,
  );
  await exited;
});

void test.each(heldStrategies, ({ kind, answering }) =>
  test(`${kind} gives the build its abort, and disposes of the scope of a build that ends on it`, async (t) => {
    await using folder = await new TemporaryFiles().directory(
      'capricious-run-',
    );
    using builds = new Builds(folder.path, t.signal);
    const controller = new AbortController();
    const reason = new Error('stopped by the test');
    const strategy = await answering(
      {
        ...words,
        folder: folder.path,
        first: 'on the abort',
        others: 'on the abort',
      },
      new Runner({ depth: 10, concurrency: 1, clock: globalThis }),
    );

    const answered = strategy.answer(wordTopics(words), {
      signal: controller.signal,
    });
    await builds.said('building', 1);
    controller.abort(reason);

    await assert.rejects(
      untilAborted(answered, t.signal),
      (error) => error === reason,
    );
    await builds.said('disposed', 1);
    assert.deepEqual(await disposals(folder.path), ['after an abort']);
  }),
);

void test.each(heldStrategies, ({ kind, answering }) =>
  test(`${kind} leaves behind a build that ignores the abort, and disposes of its scope once it settles`, async (t) => {
    await using folder = await new TemporaryFiles().directory(
      'capricious-run-',
    );
    using builds = new Builds(folder.path, t.signal);
    const controller = new AbortController();
    const reason = new Error('stopped by the test');
    const strategy = await answering(
      {
        ...words,
        folder: folder.path,
        first: 'on finish',
        others: 'on finish',
      },
      new Runner({ depth: 10, concurrency: 1, clock: globalThis }),
    );

    const answered = strategy.answer(wordTopics(words), {
      signal: controller.signal,
    });
    await builds.said('building', 1);
    controller.abort(reason);

    await assert.rejects(
      untilAborted(answered, t.signal),
      (error) => error === reason,
    );
    assert.deepEqual(await disposals(folder.path), []);
    builds.finish();
    await builds.said('disposed', 1);
    assert.deepEqual(await disposals(folder.path), ['after an abort']);
  }),
);

void test.each(heldStrategies, ({ kind, answering }) =>
  test(`${kind} rejects with the abort's reason and drops the error of a build that fails after it`, async (t) => {
    await using folder = await new TemporaryFiles().directory(
      'capricious-run-',
    );
    using builds = new Builds(folder.path, t.signal);
    const controller = new AbortController();
    const reason = new Error('stopped by the test');
    const strategy = await answering(
      {
        ...words,
        folder: folder.path,
        first: 'on finish, with an error',
        others: 'on finish, with an error',
      },
      new Runner({ depth: 10, concurrency: 1, clock: globalThis }),
    );

    const answered = strategy.answer(wordTopics(words), {
      signal: controller.signal,
    });
    await builds.said('building', 1);
    controller.abort(reason);

    await assert.rejects(
      untilAborted(answered, t.signal),
      (error) => error === reason,
    );
    builds.finish();
    await builds.said('disposed', 1);
    // An unhandled rejection of the build would fail the test in this turn.
    await setImmediate();
    assert.deepEqual(await disposals(folder.path), ['after an abort']);
  }),
);

void test.each(heldStrategies, ({ kind, answering }) =>
  test(`${kind} does not abort the signal of the build when the run ends well, nor when the caller aborts its own after that`, async () => {
    await using folder = await new TemporaryFiles().directory(
      'capricious-run-',
    );
    const controller = new AbortController();
    const strategy = await answering(
      { ...words, folder: folder.path, first: 'at once', others: 'at once' },
      new Runner({ depth: 10, concurrency: 1, clock: globalThis }),
    );

    await strategy.answer(wordTopics(words), { signal: controller.signal });
    controller.abort(new Error('the caller has ended'));

    assert.deepEqual(await disposals(folder.path), ['after no abort']);
    assert.deepEqual(
      await Array.fromAsync(glob('aborted-*', { cwd: folder.path })),
      [],
    );
  }),
);

void test('InThread gives the build a signal that stays unaborted when the caller aborts its own after the run', async () => {
  const controller = new AbortController();
  const given: AbortSignal[] = [];

  await new InThread(
    async (_scope, signal) => {
      given.push(signal);
      return await wordBuild(words)();
    },
    new Runner({ depth: 10, concurrency: 1, clock: globalThis }),
  ).answer(wordTopics(words), { signal: controller.signal });
  controller.abort(new Error('the caller has ended'));

  assert.deepEqual(
    given.map(({ aborted }) => aborted),
    [false],
  );
});

void test('OnWorkers resolves once each scope is disposed of, when the dispose waits on a handle that does not keep the thread alive', async (t) => {
  await using folder = await new TemporaryFiles().directory('capricious-run-');

  await new OnWorkers(
    unrefDisposeSystemModule({ ...words, folder: folder.path }),
    {
      workers: 2,
      runner: new Runner({ depth: 10, concurrency: 1, clock: globalThis }),
    },
  ).answer(wordTopics(words), { signal: t.signal });

  assert.deepEqual(await disposals(folder.path), [
    'after a wait',
    'after a wait',
  ]);
});

void test('InThread builds nothing for a signal that is already aborted, and rejects with its reason', async () => {
  const reason = new Error('stopped by the test');
  let builds = 0;
  const answering = new InThread(
    async () => {
      builds++;
      return await wordBuild(words)();
    },
    new Runner({ depth: 10, concurrency: 1, clock: globalThis }),
  );

  await assert.rejects(
    answering.answer(wordTopics(words), { signal: AbortSignal.abort(reason) }),
    (error) => error === reason,
  );

  assert.equal(builds, 0);
});

void test('InThread prints a warning when the scope of a build that an abort left behind fails to dispose', async (t) => {
  const controller = new AbortController();
  const finish: PromiseWithResolvers<void> = Promise.withResolvers();
  const answered = new InThread(
    async (scope) => {
      scope.defer(() => {
        throw new Error('the index did not close');
      });
      await finish.promise;
      return await wordBuild(words)();
    },
    new Runner({ depth: 10, concurrency: 1, clock: globalThis }),
  ).answer(wordTopics(words), { signal: controller.signal });
  controller.abort(new Error('stopped by the test'));
  await assert.rejects(untilAborted(answered, t.signal), {
    message: 'stopped by the test',
  });

  const warned: PromiseWithResolvers<Error> = Promise.withResolvers();
  process.once('warning', warned.resolve);
  try {
    finish.resolve();
    const warning = await untilAborted(warned.promise, t.signal);

    assert.throws(
      () => {
        throw warning;
      },
      {
        name: 'LateDisposeWarning',
        code: 'CAPRICIOUS_RUN_LATE_DISPOSE_FAILED',
      },
    );
    assert.match(inspect(warning), /the index did not close/);
  } finally {
    process.off('warning', warned.resolve);
  }
});

void test('OnWorkers, on an abort while one of two workers still builds, rejects once the built one has disposed of its scope', async (t) => {
  await using folder = await new TemporaryFiles().directory('capricious-run-');
  using builds = new Builds(folder.path, t.signal);
  using listening = new DisposableStack();
  const controller = new AbortController();
  const reason = new Error('stopped by the test');
  // The tests of this file run at the same time: a worker is told in the async
  // context that started it, so only this test's workers are counted.
  const own = new AsyncLocalStorage<true>();
  let exits = 0;
  const countExit = (worker: Worker) => {
    if (own.getStore())
      worker.once('exit', () => {
        exits++;
      });
  };
  process.on('worker', countExit);
  listening.defer(() => {
    process.off('worker', countExit);
  });
  const answering = new OnWorkers(
    heldBuildSystemModule({
      ...words,
      folder: folder.path,
      first: 'at once',
      others: 'on finish',
    }),
    {
      workers: 2,
      runner: new Runner({ depth: 10, concurrency: 1, clock: globalThis }),
    },
  );

  const answered = own.run(true, () =>
    answering.answer(wordTopics(words), { signal: controller.signal }),
  );
  await builds.said('building', 2);
  await builds.said('built', 1);
  // The build that the worker sent is read in the turns after its word.
  await setImmediate();
  await setImmediate();
  controller.abort(reason);

  await assert.rejects(
    untilAborted(answered, t.signal),
    (error) => error === reason,
  );
  // Before the folder is read: the worker could end in that time.
  assert.equal(exits, 1);
  assert.deepEqual(await disposals(folder.path), ['after an abort']);
  builds.finish();
  await builds.said('disposed', 2);
  assert.deepEqual(await disposals(folder.path), [
    'after an abort',
    'after an abort',
  ]);
});

void test('OnWorkers rejects with the error of a build while the build of another worker never settles', async (t) => {
  await using folder = await new TemporaryFiles().directory('capricious-run-');
  using builds = new Builds(folder.path, t.signal);

  const answered = new OnWorkers(
    heldBuildSystemModule({
      ...words,
      folder: folder.path,
      first: 'on finish, with an error',
      others: 'never',
    }),
    {
      workers: 2,
      runner: new Runner({ depth: 10, concurrency: 1, clock: globalThis }),
    },
  ).answer(wordTopics(words), { signal: new AbortController().signal });
  await builds.said('building', 2);
  builds.finish();

  await assert.rejects(untilAborted(answered, t.signal), {
    name: 'Error',
    message: 'the index is corrupt',
  });
  assert.equal((await disposals(folder.path)).length, 1);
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
  test(`${kind} rejects with the error of a progress that rejects the first outcome, and leaves the later queries unasked`, async (t) => {
    const full = new Error('the disk is full');
    const told: string[] = [];

    await assert.rejects(
      answering(
        words,
        1,
        new Runner({ depth: 10, concurrency: 1, clock: globalThis }),
      ).answer(wordTopics(words), {
        signal: t.signal,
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

    // The one slot waits for the progress before it takes its next query.
    assert.deepEqual(told, ['apple']);
  }),
);

void test.each(strategies, ({ kind, answering }) =>
  test(`${kind} waits for the progress of the last outcome, and rejects with the error it ends with`, async (t) => {
    const last: Words = { documents: ['apple'], queries: ['apple'] };
    const full = new Error('the disk is full');

    await assert.rejects(
      answering(
        last,
        1,
        new Runner({ depth: 10, concurrency: 1, clock: globalThis }),
      ).answer(wordTopics(last), {
        signal: t.signal,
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

void test.each(strategies, ({ kind, answering }) =>
  test(`${kind} asks no query until the progress has kept the process, and counts no wall time before that`, async (t) => {
    const runner = new Runner({ depth: 10, concurrency: 2, clock: globalThis });
    const begun: PromiseWithResolvers<void> = Promise.withResolvers();
    const held: PromiseWithResolvers<void> = Promise.withResolvers();
    const told: { readonly wallMs: number; readonly sinceKept: number }[] = [];
    let keptAt = Infinity;

    const running = answering(words, 2, runner).answer(wordTopics(words), {
      signal: t.signal,
      progress: {
        began: async () => {
          begun.resolve();
          await held.promise;
          keptAt = performance.now();
        },
        answered: async (_outcome, _calls, wallMs) => {
          told.push({ wallMs, sinceKept: performance.now() - keptAt });
        },
      },
    });

    try {
      await untilAborted(begun.promise, t.signal);
      // A whole other run ends in the meantime, so a strategy that does not
      // wait has the time to tell an answer.
      await answering(words, 2, runner).answer(wordTopics(words), {
        signal: t.signal,
      });
      assert.equal(told.length, 0);
    } finally {
      held.resolve();
      await Promise.allSettled([running]);
    }
    assert.equal(told.length, words.queries.length);
    for (const { wallMs, sinceKept } of told)
      assert.ok(wallMs <= sinceKept, `${wallMs} ms, kept ${sinceKept} ms ago`);
  }),
);

void test.each(strategies, ({ kind, answering }) =>
  test(`${kind} tells one answer of each slot, and no more until the progress has kept it`, async (t) => {
    const many: Words = {
      documents: ['apple', 'pear'],
      queries: Array.from({ length: 12 }, (_, at) => `q${at}`),
    };
    const runner = new Runner({ depth: 10, concurrency: 2, clock: globalThis });
    const full: PromiseWithResolvers<void> = Promise.withResolvers();
    const held: PromiseWithResolvers<void> = Promise.withResolvers();
    const told: string[] = [];
    let slots = 0;

    const running = answering(many, 2, runner).answer(wordTopics(many), {
      signal: t.signal,
      progress: {
        began: async ({ workers, concurrency }) => {
          slots = workers * concurrency;
        },
        answered: async ({ query }) => {
          told.push(query);
          if (told.length === slots) full.resolve();
          await held.promise;
        },
      },
    });

    try {
      await untilAborted(full.promise, t.signal);
      // A whole other run ends in the meantime, so a strategy that does not
      // wait has the time to tell another answer.
      await answering(many, 2, runner).answer(wordTopics(many), {
        signal: t.signal,
      });
      assert.equal(told.length, slots);
    } finally {
      held.resolve();
      await Promise.allSettled([running]);
    }
    assert.deepEqual(told.toSorted(), many.queries.toSorted());
  }),
);

void test.each(strategies, ({ kind, answering }) =>
  test(`${kind} tells no answer when the progress rejects the process, and rejects with its error`, async (t) => {
    const full = new Error('the disk is full');
    const told: string[] = [];

    await assert.rejects(
      answering(
        words,
        2,
        new Runner({ depth: 10, concurrency: 2, clock: globalThis }),
      ).answer(wordTopics(words), {
        signal: t.signal,
        progress: {
          began: async () => {
            await setImmediate();
            throw full;
          },
          answered: async ({ query }) => {
            told.push(query);
          },
        },
      }),
      (error) => error === full,
    );

    assert.deepEqual(told, []);
  }),
);

void test.each(strategies, ({ kind, answering }) =>
  test(`${kind} has at most one answer of each slot that its journal does not hold, at every answer, so a kill loses no more`, async (t) => {
    await using folder = await new TemporaryFiles().directory(
      'capricious-run-',
    );
    const many: Words = {
      documents: ['apple', 'pear'],
      queries: Array.from({ length: 500 }, (_, at) => `q${at}`),
    };
    const journal = await new RunJournals({
      folder: folder.path,
      system: 'words',
    }).open(`sha256:${'a'.repeat(64)}`);
    const file = join(folder.path, `words.${'a'.repeat(12)}.jsonl`);
    let slots = 0;
    let told = 0;
    let most = 0;

    await answering(
      many,
      2,
      new Runner({ depth: 10, concurrency: 2, clock: globalThis }),
    ).answer(wordTopics(many), {
      signal: t.signal,
      progress: {
        began: async (process) => {
          slots = process.workers * process.concurrency;
          await journal.began(process);
        },
        answered: async (outcome, calls, wallMs) => {
          told++;
          // What a kill at this answer leaves: whole lines, the first of them
          // the process's.
          const kept = readFileSync(file, 'utf8').split('\n').length - 2;
          most = Math.max(most, told - kept);
          await journal.answered(outcome, calls, wallMs);
        },
      },
    });

    assert.equal(told, many.queries.length);
    assert.ok(most <= slots, `${most} answers not in the journal`);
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
    unavailable: [],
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
