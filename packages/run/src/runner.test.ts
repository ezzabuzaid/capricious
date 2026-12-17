import assert from 'node:assert/strict';

import type { Clock } from '@zukhruf/async';
import {
  JsonQrels,
  MemoryCorpus,
  TestCollection,
  TrecRun,
} from '@zukhruf/evals/ranking';
import { test } from '@zukhruf/parameterized-test';
import {
  type Passage,
  type RankedPassage,
  type RetrieveOptions,
  RetrieverUnavailableError,
  type ScoredPassage,
} from '@zukhruf/retrieval';
import { APICallError, LoadAPIKeyError, RetryError } from 'ai';

import { Runner } from './index.ts';

// q1 over three documents, each judged.
function collection(): TestCollection {
  return new TestCollection({
    ignoreIdenticalIds: false,
    corpus: new MemoryCorpus(
      new Map(['d1', 'd2', 'd3'].map((id) => [id, { title: '', text: id }])),
    ),
    queries: new Map([['q1', 'the query']]),
    qrels: new JsonQrels().parse('{"q1":{"d1":2,"d2":1,"d3":0}}'),
  });
}

function passage(id: string, source: string): Passage {
  return { id, source, text: id, metadata: {} };
}

// A clock whose every timer fires at once and moves the time by its ms, so a
// back-off takes no real time; it keeps the ms of each wait.
function instantClock(): Clock & { readonly waits: readonly number[] } {
  const waits: number[] = [];
  let now = 0;
  return {
    waits,
    setTimeout(callback, ms) {
      waits.push(ms);
      now += ms;
      queueMicrotask(callback);
      return waits.length;
    },
    clearTimeout() {},
    performance: { now: () => now },
  };
}

function apiCallError(statusCode: number): APICallError {
  return new APICallError({
    message: `HTTP ${statusCode}`,
    url: 'https://models.example/v1',
    requestBodyValues: {},
    statusCode,
  });
}

// A retriever that throws or answers with each of `attempts` in turn, and
// counts its calls.
function flaky(
  attempts: readonly (Error | ReadonlyMap<string, RetrieverUnavailableError>)[],
) {
  const retriever = {
    calls: 0,
    retrieve: async () => {
      const attempt = attempts[retriever.calls++];
      if (attempt === undefined)
        return {
          passages: [{ passage: passage('d1#1', 'd1') }],
          failures: new Map(),
        };
      if (Error.isError(attempt)) throw attempt;
      return { passages: [], failures: attempt };
    },
  };
  return retriever;
}

void test.each<{
  readonly kind: string;
  readonly failure: () =>
    Error | ReadonlyMap<string, RetrieverUnavailableError>;
}>(
  [
    {
      kind: 'a thrown RetrieverUnavailableError',
      failure: () => new RetrieverUnavailableError('503'),
    },
    {
      kind: 'a thrown retryable APICallError (429)',
      failure: () => apiCallError(429),
    },
    {
      kind: "the AI SDK's RetryError once its retries ran out",
      failure: () =>
        new RetryError({
          message: 'Failed after 3 attempts',
          reason: 'maxRetriesExceeded',
          errors: [apiCallError(503)],
        }),
    },
    {
      kind: 'an answer whose failures name an unavailable retriever',
      failure: () =>
        new Map([['dense', new RetrieverUnavailableError('timeout')]]),
    },
  ],
  ({ kind, failure }) =>
    test(`${kind} twice, then an answer: one outcome of the answer with 2 retries, after a wait of at most 10 s and one of at most 20 s`, async () => {
      const clock = instantClock();
      const retriever = flaky([failure(), failure()]);

      const outcome = await new Runner({
        depth: 10,
        concurrency: 1,
        clock,
      }).answer(collection(), retriever, ['q1', 'the query']);

      assert.deepEqual(
        { ...outcome, latencyMs: 0 },
        {
          query: 'q1',
          latencyMs: 0,
          retries: 2,
          documents: [{ id: 'd1', score: 1 }],
        },
      );
      assert.equal(retriever.calls, 3);
      assert.equal(clock.waits.length, 2);
      const [first = -1, second = -1] = clock.waits;
      assert.ok(first >= 0 && first <= 10_000, `first wait ${first}`);
      assert.ok(second >= 0 && second <= 20_000, `second wait ${second}`);
    }),
);

test('a third thrown transient failure fails the run with that error, after 3 retrieves', async () => {
  const last = apiCallError(503);
  const retriever = flaky([apiCallError(429), apiCallError(502), last]);

  await assert.rejects(
    new Runner({ depth: 10, concurrency: 1, clock: instantClock() }).run(
      collection(),
      new Map([['flaky', retriever]]),
    ),
    (error) => error === last,
  );
  assert.equal(retriever.calls, 3);
});

test('a third answer with failures is the failed outcome of that answer, with 2 retries, and the run a RunError', async () => {
  const failures = (message: string) =>
    new Map([['dense', new RetrieverUnavailableError(message)]]);
  const runner = new Runner({
    depth: 10,
    concurrency: 1,
    clock: instantClock(),
  });

  const outcome = await runner.answer(
    collection(),
    flaky([failures('first'), failures('second'), failures('third')]),
    ['q1', 'the query'],
  );

  assert.deepEqual(
    { ...outcome, latencyMs: 0 },
    { query: 'q1', latencyMs: 0, retries: 2, failure: 'dense: third' },
  );
  await assert.rejects(
    runner.run(
      collection(),
      new Map([
        [
          'flaky',
          flaky([failures('first'), failures('second'), failures('third')]),
        ],
      ]),
    ),
    {
      name: 'RunError',
      message: 'flaky failed on 1 queries:\n- q1: dense: third',
    },
  );
});

void test.each<{ readonly kind: string; readonly failure: () => Error }>(
  [
    {
      kind: 'a non-retryable APICallError (400)',
      failure: () => apiCallError(400),
    },
    {
      kind: 'a LoadAPIKeyError',
      failure: () =>
        new LoadAPIKeyError({ message: 'OPENAI_API_KEY is not set' }),
    },
    {
      kind: "the AI SDK's RetryError whose last error was not retryable",
      failure: () =>
        new RetryError({
          message: 'Failed after 2 attempts with non-retryable error',
          reason: 'errorNotRetryable',
          errors: [apiCallError(429), apiCallError(400)],
        }),
    },
    {
      kind: 'any other error',
      failure: () => new TypeError('a bug in the system'),
    },
  ],
  ({ kind, failure }) =>
    test(`${kind} fails the query at once, with no wait`, async () => {
      const clock = instantClock();
      const error = failure();
      const retriever = flaky([error]);

      await assert.rejects(
        new Runner({ depth: 10, concurrency: 1, clock }).answer(
          collection(),
          retriever,
          ['q1', 'the query'],
        ),
        (thrown) => thrown === error,
      );
      assert.equal(retriever.calls, 1);
      assert.deepEqual(clock.waits, []);
    }),
);

test('a passage from a document the corpus does not hold fails the query at once, with no wait', async () => {
  const clock = instantClock();
  const retriever = {
    calls: 0,
    retrieve: async () => {
      retriever.calls++;
      return {
        passages: [{ passage: passage('x#1', 'x') }],
        failures: new Map(),
      };
    },
  };

  const outcome = await new Runner({ depth: 10, concurrency: 1, clock }).answer(
    collection(),
    retriever,
    ['q1', 'the query'],
  );

  assert.equal(outcome.retries, 0);
  assert.ok('failure' in outcome);
  assert.equal(retriever.calls, 1);
  assert.deepEqual(clock.waits, []);
});

test('a transient failure after the signal aborted fails the query at once, with no wait', async () => {
  const clock = instantClock();
  const controller = new AbortController();
  const error = apiCallError(503);
  const retriever = {
    calls: 0,
    retrieve: async () => {
      retriever.calls++;
      controller.abort(new Error('stopped'));
      throw error;
    },
  };

  await assert.rejects(
    new Runner({ depth: 10, concurrency: 1, clock }).answer(
      collection(),
      retriever,
      ['q1', 'the query'],
      { signal: controller.signal },
    ),
    (thrown) => thrown === error,
  );
  assert.equal(retriever.calls, 1);
  assert.deepEqual(clock.waits, []);
});

test('an abort during the wait before a retry stops the wait at once and rejects with the reason', async () => {
  const waiting = Promise.withResolvers<void>();
  const cleared: unknown[] = [];
  // A clock whose timer never fires: only the abort ends the wait.
  const clock: Clock = {
    setTimeout: () => {
      waiting.resolve();
      return 'timer';
    },
    clearTimeout: (timer) => cleared.push(timer),
    performance: { now: () => 0 },
  };
  const controller = new AbortController();
  const reason = new Error('stopped');
  const retriever = flaky([apiCallError(429)]);

  const answering = new Runner({ depth: 10, concurrency: 1, clock }).answer(
    collection(),
    retriever,
    ['q1', 'the query'],
    { signal: controller.signal },
  );
  await waiting.promise;
  controller.abort(reason);

  await assert.rejects(answering, (thrown) => thrown === reason);
  assert.equal(retriever.calls, 1);
  assert.deepEqual(cleared, ['timer']);
});

test("an abort while queries remain starts no further retrieve, gives the retrieval in flight the abort, and rejects with the signal's reason once it settles", async () => {
  const topics = new TestCollection({
    ignoreIdenticalIds: false,
    corpus: new MemoryCorpus(new Map([['d1', { title: '', text: 'd1' }]])),
    queries: new Map([
      ['q1', 'first'],
      ['q2', 'second'],
      ['q3', 'third'],
    ]),
    qrels: new JsonQrels().parse('{"q1":{"d1":1},"q2":{"d1":1},"q3":{"d1":1}}'),
  });
  const asked = Promise.withResolvers<void>();
  const events: string[] = [];
  // A retrieval that settles only once its signal aborts, a step later, with
  // the answer it already had: the reason comes from the runner, not from it.
  const slow = {
    retrieve: async (query: string, options?: RetrieveOptions) => {
      events.push(`retrieve ${query}`);
      asked.resolve();
      const signal = options?.signal;
      if (signal === undefined) throw new Error('the retrieval got no signal');
      signal.throwIfAborted();
      await new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => {
          events.push(`abort ${query}`);
          setTimeout(() => {
            events.push(`settled ${query}`);
            resolve();
          }, 0);
        });
      });
      return {
        passages: [{ passage: passage('d1#1', 'd1') }],
        failures: new Map(),
      };
    },
  };
  const controller = new AbortController();
  const reason = new Error('stopped');

  const running = new Runner({
    depth: 10,
    concurrency: 1,
    clock: instantClock(),
  }).run(topics, new Map([['slow', slow]]), { signal: controller.signal });
  await asked.promise;
  controller.abort(reason);

  await assert.rejects(running, (thrown) => {
    events.push('rejected');
    return thrown === reason;
  });
  assert.deepEqual(events, [
    'retrieve first',
    'abort first',
    'settled first',
    'rejected',
  ]);
});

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

  const [timed] = await new Runner({
    depth: 10,
    concurrency: 1,
    clock: globalThis,
  }).run(collection(), new Map([['scored', scored]]));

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

  const [timed] = await new Runner({
    depth: 10,
    concurrency: 1,
    clock: globalThis,
  }).run(collection(), new Map([['ranked', ranked]]));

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

  const [timed] = await new Runner({
    depth: 10,
    concurrency: 1,
    clock: globalThis,
  }).run(collection(), new Map([['ranked', ranked]]));

  assert.ok(timed);
  assert.equal(
    new TrecRun().stringify(timed.run),
    'q1 Q0 d2 1 3 ranked\nq1 Q0 d1 2 2 ranked\nq1 Q0 d3 3 1 ranked\n',
  );
});

test('a query whose answer has no passages has no line in the run file, and the other queries keep theirs', async () => {
  const topics = new TestCollection({
    ignoreIdenticalIds: false,
    corpus: new MemoryCorpus(
      new Map(['d1', 'd2', 'd3'].map((id) => [id, { title: '', text: id }])),
    ),
    queries: new Map([
      ['q1', 'first'],
      ['q2', 'second'],
      ['q3', 'third'],
    ]),
    qrels: new JsonQrels().parse('{"q1":{"d1":1},"q2":{"d2":1},"q3":{"d3":1}}'),
  });
  const answers = new Map<string, RankedPassage[]>([
    ['first', [{ passage: passage('d1#1', 'd1') }]],
    ['second', []],
    ['third', [{ passage: passage('d3#1', 'd3') }]],
  ]);
  const sparse = {
    retrieve: async (query: string) => ({
      passages: answers.get(query) ?? [],
      failures: new Map(),
    }),
  };

  const [timed] = await new Runner({
    depth: 10,
    concurrency: 1,
    clock: globalThis,
  }).run(topics, new Map([['sparse', sparse]]));

  assert.ok(timed);
  assert.equal(
    new TrecRun().stringify(timed.run),
    'q1 Q0 d1 1 1 sparse\nq3 Q0 d3 1 1 sparse\n',
  );
});
