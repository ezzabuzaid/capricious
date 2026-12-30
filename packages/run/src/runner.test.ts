import assert from 'node:assert/strict';

import {
  GatewayAuthenticationError,
  GatewayInternalServerError,
  GatewayRateLimitError,
  GatewayResponseError,
} from '@ai-sdk/gateway';
import { test } from '@testrig/parameterized';
import type { Clock } from '@zukhruf/async';
import { report } from '@zukhruf/errors';
import { JsonQrels, TrecRun } from '@zukhruf/evals/ranking';
import {
  FusionRetriever,
  NoRetrieverAnsweredError,
  type Passage,
  type RankedPassage,
  type RetrieveOptions,
  type ScoredPassage,
} from '@zukhruf/retrieval';
import { APICallError, LoadAPIKeyError, RetryError } from 'ai';

import { MemoryCorpus, TestCollection, Topics } from '@capricious/collections';

import { InThread, OwnDocumentError, RunError, Runner } from './index.ts';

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

// q1 is also a document of the corpus, under the same id.
function ownDocumentTopics(options: {
  readonly ignoreIdenticalIds: boolean;
}): Topics {
  return new Topics({
    ...options,
    corpus: new MemoryCorpus(
      new Map(
        ['q1', 'd1', 'd2', 'd3'].map((id) => [id, { title: '', text: id }]),
      ),
    ),
    queries: new Map([['q1', 'the query']]),
  });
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

// The kind of error that the system of `flaky` declares.
class SourceDownError extends Error {
  override readonly name = 'SourceDownError';
}

// A retriever that throws or answers with each of `attempts` in turn, and
// counts its calls.
function flaky(
  attempts: readonly (Error | ReadonlyMap<string, SourceDownError>)[],
) {
  const retriever = {
    calls: 0,
    unavailable: [SourceDownError],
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
  readonly failure: () => Error | ReadonlyMap<string, SourceDownError>;
}>(
  [
    {
      kind: 'a thrown error of a class that the system declares',
      failure: () => new SourceDownError('503'),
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
      kind: "a thrown rate limit of the AI SDK's gateway (429)",
      failure: () => new GatewayRateLimitError({ message: 'slow down' }),
    },
    {
      kind: "a thrown server error of the AI SDK's gateway (500)",
      failure: () => new GatewayInternalServerError({ message: 'try later' }),
    },
    {
      kind: "the AI SDK's RetryError whose last error is a rate limit of its gateway",
      failure: () =>
        new RetryError({
          message: 'Failed after 3 attempts',
          reason: 'maxRetriesExceeded',
          errors: [new GatewayRateLimitError({ message: 'slow down' })],
        }),
    },
    {
      kind: 'a gateway response error whose cause is a retryable call (502)',
      failure: () => new GatewayResponseError({ cause: apiCallError(502) }),
    },
    {
      kind: 'an answer whose failures name an unavailable retriever',
      failure: () => new Map([['dense', new SourceDownError('timeout')]]),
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
      assert.ok(first >= 0, `first wait ${first}`);
      assert.ok(first <= 10_000, `first wait ${first}`);
      assert.ok(second >= 0, `second wait ${second}`);
      assert.ok(second <= 20_000, `second wait ${second}`);
    }),
);

test('a third thrown transient failure fails the query with that error, after 3 retrieves', async () => {
  const last = apiCallError(503);
  const retriever = flaky([apiCallError(429), apiCallError(502), last]);

  await assert.rejects(
    new Runner({ depth: 10, concurrency: 1, clock: instantClock() }).answer(
      collection(),
      retriever,
      ['q1', 'the query'],
    ),
    (error) => error === last,
  );
  assert.equal(retriever.calls, 3);
});

test('a third answer with failures is the failed outcome of that answer, with 2 retries, and the run a RunError', async () => {
  const failures = (message: string) =>
    new Map([['dense', new SourceDownError(message)]]);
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
  assert.throws(() => runner.assemble('flaky', [outcome], 0), {
    name: 'RunError',
    message: 'flaky failed on 1 query:\n- q1: dense: third',
  });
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
      kind: "the AI SDK's RetryError whose retries ran out on a TypeError",
      failure: () =>
        new RetryError({
          message: 'Failed after 3 attempts',
          reason: 'maxRetriesExceeded',
          errors: [
            apiCallError(429),
            apiCallError(429),
            new TypeError('a bug in the system'),
          ],
        }),
    },
    {
      kind: "the AI SDK's RetryError whose retries ran out on a non-retryable call (400)",
      failure: () =>
        new RetryError({
          message: 'Failed after 3 attempts',
          reason: 'maxRetriesExceeded',
          errors: [apiCallError(429), apiCallError(429), apiCallError(400)],
        }),
    },
    {
      kind: "a refused key of the AI SDK's gateway (401)",
      failure: () => new GatewayAuthenticationError({ message: 'bad key' }),
    },
    {
      kind: 'a gateway response error whose cause is a TypeError in fetch',
      failure: () =>
        new GatewayResponseError({
          statusCode: 500,
          cause: new TypeError('a bug in fetch'),
        }),
    },
    {
      kind: 'an error of a class that the system does not declare',
      failure: () => new NoRetrieverAnsweredError(new Map()),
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
    unavailable: [],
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
    unavailable: [],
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
  const waiting: PromiseWithResolvers<void> = Promise.withResolvers();
  const cleared: unknown[] = [];
  // A clock whose timer never fires: only the abort ends the wait.
  const clock: Clock = {
    setTimeout: () => {
      waiting.resolve();
      return 'timer';
    },
    clearTimeout: (timer) => {
      cleared.push(timer);
    },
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

test('a scored answer with tied scores keeps its order in the run file, each document scored by its place from the last', async () => {
  // d2 before d3 under one score: trec_eval would put the greater id, d3, first.
  const passages: ScoredPassage[] = [
    { passage: passage('d1#1', 'd1'), score: 2.5 },
    { passage: passage('d2#1', 'd2'), score: 1 },
    { passage: passage('d3#1', 'd3'), score: 1 },
  ];
  const scored = {
    unavailable: [],
    retrieve: async () => ({ passages, failures: new Map() }),
  };

  const runner = new Runner({ depth: 10, concurrency: 1, clock: globalThis });

  const { run } = runner.assemble(
    'scored',
    [await runner.answer(collection(), scored, ['q1', 'the query'])],
    0,
  );

  assert.equal(
    new TrecRun().stringify(run),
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
    unavailable: [],
    retrieve: async () => ({ passages, failures: new Map() }),
  };

  const runner = new Runner({ depth: 10, concurrency: 1, clock: globalThis });

  const { run } = runner.assemble(
    'ranked',
    [await runner.answer(collection(), ranked, ['q1', 'the query'])],
    0,
  );

  assert.equal(
    new TrecRun().stringify(run),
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
    unavailable: [],
    retrieve: async () => ({ passages, failures: new Map() }),
  };

  const runner = new Runner({ depth: 10, concurrency: 1, clock: globalThis });

  const { run } = runner.assemble(
    'ranked',
    [await runner.answer(collection(), ranked, ['q1', 'the query'])],
    0,
  );

  assert.equal(
    new TrecRun().stringify(run),
    'q1 Q0 d2 1 3 ranked\nq1 Q0 d1 2 2 ranked\nq1 Q0 d3 3 1 ranked\n',
  );
});

test('a query whose answer has no passages has no line in the run file, and the other queries keep theirs', async (t) => {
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
    unavailable: [],
    retrieve: async (query: string) => ({
      passages: answers.get(query) ?? [],
      failures: new Map(),
    }),
  };

  const runner = new Runner({ depth: 10, concurrency: 1, clock: globalThis });

  const { run } = runner.assemble(
    'sparse',
    await new InThread(async () => sparse, runner).answer(topics, {
      signal: t.signal,
    }),
    0,
  );

  assert.equal(
    new TrecRun().stringify(run),
    'q1 Q0 d1 1 1 sparse\nq3 Q0 d3 1 1 sparse\n',
  );
});

test("under ignoreIdenticalIds the query's own document takes no place of the run, nor of a fusion's window", async () => {
  // Arrange
  const leg = {
    unavailable: [],
    retrieve: async (
      _query: string,
      { topK, filter }: RetrieveOptions = {},
    ) => {
      if (filter !== undefined)
        assert.deepEqual(filter, {
          field: 'source',
          operator: '!=',
          value: 'q1',
        });
      return {
        passages: ['q1', 'd1', 'd2', 'd3']
          .filter((id) => filter === undefined || id !== 'q1')
          .slice(0, topK)
          .map((id) => ({ passage: passage(id, id) })),
        failures: new Map(),
      };
    },
  };
  const fused = new FusionRetriever({
    retrievers: { words: { retriever: leg }, vectors: { retriever: leg } },
  });

  // Act
  const outcome = await new Runner({
    depth: 2,
    concurrency: 1,
    clock: globalThis,
  }).answer(ownDocumentTopics({ ignoreIdenticalIds: true }), fused, [
    'q1',
    'the query',
  ]);

  // Assert
  assert.ok('documents' in outcome);
  assert.deepEqual(
    outcome.documents.map(({ id }) => id),
    ['d1', 'd2'],
  );
});

test("under ignoreIdenticalIds a system that answers with the query's own document fails the query at once, and its run is an OwnDocumentError that names the system, the query and the document", async () => {
  // Arrange
  const clock = instantClock();
  const retriever = {
    calls: 0,
    unavailable: [],
    retrieve: async () => {
      retriever.calls++;
      return {
        passages: ['d1', 'q1'].map((id) => ({ passage: passage(id, id) })),
        failures: new Map(),
      };
    },
  };
  const runner = new Runner({ depth: 2, concurrency: 1, clock });

  // Act
  const outcome = await runner.answer(
    ownDocumentTopics({ ignoreIdenticalIds: true }),
    retriever,
    ['q1', 'the query'],
  );

  // Assert
  assert.equal(retriever.calls, 1);
  assert.deepEqual(clock.waits, []);
  assert.throws(() => runner.assemble('unfiltered', [outcome], 0), {
    name: 'OwnDocumentError',
    message:
      'unfiltered failed on 1 query:\n- q1: the answer holds the query\'s own document "q1", which the filter of the retrieve options leaves out: give the filter to each retriever, or leave the document out before any cut, fusion or rerank',
  });
});

void test.each<{
  readonly answer: string;
  readonly source: string;
  readonly thrown: typeof OwnDocumentError | typeof RunError;
  readonly sibling: typeof OwnDocumentError | typeof RunError;
  readonly message: string;
}>(
  [
    {
      answer: "with the query's own document",
      source: 'q1',
      thrown: OwnDocumentError,
      sibling: RunError,
      message:
        'sys failed on 1 query:\n- q1: the answer holds the query\'s own document "q1", which the filter of the retrieve options leaves out: give the filter to each retriever, or leave the document out before any cut, fusion or rerank',
    },
    {
      answer: 'with a document the corpus does not hold',
      source: 'x',
      thrown: RunError,
      sibling: OwnDocumentError,
      message:
        'sys failed on 1 query:\n- q1: 1 of 1 passages come from documents the corpus does not hold, the first "x": a run ranks documents of the corpus, so give each passage the id of its document as its source',
    },
  ],
  ({ answer, source, thrown, sibling, message }) =>
    test(`an answer ${answer} ends the run in an error of ${thrown.name} and not of ${sibling.name}, and report gives its message`, async () => {
      // Arrange
      const runner = new Runner({
        depth: 2,
        concurrency: 1,
        clock: instantClock(),
      });
      const outcome = await runner.answer(
        ownDocumentTopics({ ignoreIdenticalIds: true }),
        {
          unavailable: [],
          retrieve: async () => ({
            passages: [{ passage: passage(source, source) }],
            failures: new Map(),
          }),
        },
        ['q1', 'the query'],
      );

      // Act
      const assemble = () => runner.assemble('sys', [outcome], 0);

      // Assert
      assert.throws(assemble, (error) => {
        assert.ok(error instanceof thrown);
        assert.ok(!(error instanceof sibling));
        assert.deepEqual(report(error), { kind: 'operational', message });
        return true;
      });
    }),
);

void test.each<{
  readonly failed: number;
  readonly unlisted: number;
  readonly last: string;
}>(
  [
    { failed: 20, unlisted: 0, last: '- q20: dense: down' },
    { failed: 21, unlisted: 1, last: '... and 1 more' },
    { failed: 300, unlisted: 280, last: '... and 280 more' },
  ],
  ({ failed, unlisted, last }) =>
    test(`a run with ${failed} failed queries lists the first 20, ends its message with "${last}" and keeps all ${failed} in failures`, () => {
      // Arrange
      const runner = new Runner({
        depth: 10,
        concurrency: 1,
        clock: instantClock(),
      });
      const reasons = new Map(
        Array.from({ length: failed }, (_, at) => [
          `q${at + 1}`,
          'dense: down',
        ]),
      );
      const outcomes = [...reasons].map(([query, failure]) => ({
        query,
        latencyMs: 0,
        retries: 0,
        failure,
      }));
      const first = outcomes
        .slice(0, 20)
        .map(({ query }) => `- ${query}: dense: down`);

      // Act
      const assemble = () => runner.assemble('sys', outcomes, 0);

      // Assert
      assert.throws(assemble, (error) => {
        assert.ok(error instanceof RunError);
        const lines = error.message.split('\n');
        assert.equal(lines[0], `sys failed on ${failed} queries:`);
        assert.deepEqual(lines.slice(1, 21), first);
        assert.equal(lines.length, unlisted === 0 ? 21 : 22);
        assert.equal(lines.at(-1), last);
        assert.deepEqual(error.failures, new Map([['sys', reasons]]));
        assert.equal(error.unlisted, unlisted);
        return true;
      });
    }),
);

test('an OwnDocumentError of 21 queries lists the first 20 and counts the rest, and keeps all 21 in failures', () => {
  // Arrange
  const runner = new Runner({
    depth: 10,
    concurrency: 1,
    clock: instantClock(),
  });
  const outcomes = Array.from({ length: 21 }, (_, at) => ({
    query: `q${at + 1}`,
    latencyMs: 0,
    retries: 0,
    failure: 'its own document',
    ownDocument: true as const,
  }));

  // Act
  const assemble = () => runner.assemble('sys', outcomes, 0);

  // Assert
  assert.throws(assemble, (error) => {
    assert.ok(error instanceof OwnDocumentError);
    assert.ok(
      error.message.endsWith('\n- q20: its own document\n... and 1 more'),
      error.message,
    );
    assert.equal(error.failures.get('sys')?.size, 21);
    assert.equal(error.unlisted, 1);
    return true;
  });
});

test("without ignoreIdenticalIds a system gets no filter, and the document of the query's id keeps its place", async () => {
  // Arrange
  const asked: RetrieveOptions[] = [];
  const retriever = {
    unavailable: [],
    retrieve: async (_query: string, options: RetrieveOptions = {}) => {
      asked.push(options);
      return {
        passages: ['q1', 'd1'].map((id) => ({ passage: passage(id, id) })),
        failures: new Map(),
      };
    },
  };

  // Act
  const outcome = await new Runner({
    depth: 2,
    concurrency: 1,
    clock: globalThis,
  }).answer(ownDocumentTopics({ ignoreIdenticalIds: false }), retriever, [
    'q1',
    'the query',
  ]);

  // Assert
  assert.deepEqual(asked, [{ topK: 2, signal: undefined }]);
  assert.ok('documents' in outcome);
  assert.deepEqual(
    outcome.documents.map(({ id }) => id),
    ['q1', 'd1'],
  );
});
