import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  type BatchApi,
  Failover,
  LocalBatch,
  NoNewCompletedFor,
  Route,
  type RoutedResult,
  WaitForEnd,
} from '@zukhruf/batch';
import { TemporaryFiles } from '@zukhruf/fs';

import {
  type Judgments,
  JudgmentsJournal,
  type Prompt,
  RoutedJudge,
  type Sampling,
  UmbrelaJudge,
} from '../index.ts';

// A batch API that this test never reaches: RoutedJudge holds no batch.
function unsent(): Promise<never> {
  return Promise.reject(new Error('this test sends no batch'));
}

const api: BatchApi = {
  specificationVersion: 'v4',
  provider: 'none',
  supportedUrls: {},
  doStartBatch: unsent,
  doGetBatchStatus: unsent,
  doGetBatchResults: unsent,
};

function sending(): Failover {
  return new Failover(
    [
      new Route({
        api,
        model: 'a-model',
        providerOptions: { anthropic: { effort: 'low' } },
      }),
      new Route({ api, model: 'b-model' }),
    ],
    new NoNewCompletedFor(60_000),
  );
}

test('the model of each route holds the provider options and the most output tokens only where the route and the judge declare them, and the sampling as declared', () => {
  // Arrange
  const sampling: Sampling = { kind: 'temperature', temperature: 0, seed: 7 };

  // Act
  const unbounded = new RoutedJudge({
    prompt: new UmbrelaJudge(),
    sending: sending(),
    sampling,
  });
  const bounded = new RoutedJudge({
    prompt: new UmbrelaJudge(),
    sending: sending(),
    sampling,
    maxOutputTokens: 512,
  });

  // Assert
  assert.deepEqual(unbounded.models, [
    {
      model: 'a-model',
      sampling,
      settings: { providerOptions: { anthropic: { effort: 'low' } } },
    },
    { model: 'b-model', sampling, settings: {} },
  ]);
  assert.deepEqual(bounded.models, [
    {
      model: 'a-model',
      sampling,
      settings: {
        providerOptions: { anthropic: { effort: 'low' } },
        maxOutputTokens: 512,
      },
    },
    { model: 'b-model', sampling, settings: { maxOutputTokens: 512 } },
  ]);
  assert.equal(unbounded.models[0].sampling, sampling);
});

test('a judge that sends one call for each request is the judge of its batch: the same model and settings, and each reply keeps the request of its pair', async () => {
  // Arrange
  const options = {
    model: 'a-model',
    providerOptions: { anthropic: { effort: 'low' } },
  };
  const calls = new LocalBatch({
    provider: {
      languageModel() {
        throw new Error('this test calls no model');
      },
    },
    concurrency: 8,
    ...options,
  });
  const judge = {
    prompt: new UmbrelaJudge(),
    sampling: { kind: 'fixed' },
    maxOutputTokens: 512,
  } as const;
  const prompt = promptAt(0);
  const failed = { type: 'text', id: prompt.id, status: 'cancelled' } as const;

  // Act
  const byCalls = new RoutedJudge({ ...judge, sending: calls });
  const byBatch = new RoutedJudge({
    ...judge,
    sending: new WaitForEnd(new Route({ api, ...options })),
  });
  const replies = await Array.fromAsync(
    byCalls.judged(
      [prompt],
      ReadableStream.from([{ ...failed, route: calls }]),
    ),
  );

  // Assert
  assert.deepEqual(byCalls.judges, byBatch.judges);
  assert.deepEqual(byCalls.models, byBatch.models);
  assert.deepEqual(replies, [
    {
      kind: 'failed',
      reason: 'cancelled',
      route: 0,
      query: prompt.query,
      document: prompt.document,
      request: prompt.requests[0],
    },
  ]);
});

test('a fixed sampling sends no temperature and no seed, and a temperature sends both', () => {
  // Arrange
  const prompts = [
    {
      id: '0',
      query: 'q1',
      document: 'd1',
      prompt: 'a prompt',
      requests: ['sha256:a'] as const,
    },
  ];
  const fixed = new RoutedJudge({
    prompt: new UmbrelaJudge(),
    sending: sending(),
    sampling: { kind: 'fixed' },
    maxOutputTokens: 512,
  });
  const drawn = new RoutedJudge({
    prompt: new UmbrelaJudge(),
    sending: sending(),
    sampling: { kind: 'temperature', temperature: 0, seed: 7 },
  });

  // Act
  const fixedOptions = fixed.options(prompts, undefined);
  const drawnOptions = drawn.options(prompts, undefined);

  // Assert
  assert.deepEqual(fixedOptions.requests, [
    { id: '0', type: 'text', prompt: 'a prompt', maxOutputTokens: 512 },
  ]);
  assert.deepEqual(drawnOptions.requests, [
    {
      id: '0',
      type: 'text',
      prompt: 'a prompt',
      maxOutputTokens: undefined,
      temperature: 0,
      seed: 7,
    },
  ]);
  assert.equal(fixedOptions.output, fixed.prompt.output);
});

// The prompt at index of a batch, for its own document of q1.
function promptAt(index: number): Prompt {
  const requestOn = (route: string) =>
    `sha256:${hash('sha256', `${index} on ${route}`, 'hex')}`;
  return {
    id: String(index),
    query: 'q1',
    document: `d${index}`,
    prompt: `prompt ${index}`,
    requests: [requestOn('a-model'), requestOn('b-model')],
  };
}

// A reply that route gave to prompt, whose tokens were counted, or not.
function replied(
  { id }: Prompt,
  route: Route,
  inputTokens: number | undefined,
  answer:
    | { readonly output: unknown }
    | { readonly outputError: { readonly message: string } },
): RoutedResult {
  return {
    type: 'text',
    id,
    status: 'succeeded',
    content: [],
    text: '',
    finishReason: 'stop',
    usage: {
      inputTokens,
      inputTokenDetails: {
        noCacheTokens: undefined,
        cacheReadTokens: undefined,
        cacheWriteTokens: undefined,
      },
      outputTokens: 4,
      outputTokenDetails: { textTokens: undefined, reasoningTokens: undefined },
      totalTokens: undefined,
    },
    ...(inputTokens === undefined
      ? { costError: { message: 'no count of the input', type: 'Error' } }
      : { cost: { input_price: 0.25, output_price: 0.25, total_price: 0.5 } }),
    route,
    model: route.model,
    ...answer,
  };
}

async function* arriving(
  ...results: readonly RoutedResult[]
): AsyncGenerator<RoutedResult> {
  yield* results;
}

test('the results of a batch give one judgments of each route that answered, the first to answer first: each grade with its rationale trimmed and the request of its route, and each pair with no grade by its reason, whose reply counts where one was paid for, and is out of a sum of its route where it has no count or no cost', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('routed-judge-');
  const routes = sending();
  const [a, b] = routes.routes;
  const judge = new RoutedJudge({
    prompt: new UmbrelaJudge(),
    sending: routes,
    sampling: { kind: 'fixed' },
  });
  const [zero, one, two] = [promptAt(0), promptAt(1), promptAt(2)];
  const [three, four, five] = [promptAt(3), promptAt(4), promptAt(5)];
  const prompts = [zero, one, two, three, four, five];
  const results = arriving(
    replied(one, b, 10, {
      output: { rationale: ' it says so \n', score: 3 },
    }),
    replied(zero, a, 10, { output: { rationale: 'off topic', score: 0 } }),
    replied(two, a, 10, { output: { rationale: ' ', score: 2 } }),
    replied(three, a, undefined, {
      outputError: { message: 'the score is not one of the grades' },
    }),
    {
      type: 'text',
      id: four.id,
      status: 'failed',
      error: { message: 'overloaded' },
      route: a,
      model: a.model,
    },
    {
      type: 'text',
      id: five.id,
      status: 'expired',
      route: b,
      model: b.model,
    },
  );
  const journal = new JudgmentsJournal(join(folder.path, 'judge.jsonl'));

  // Act
  await journal.keep({
    prompts,
    judges: judge.judges,
    replies: judge.judged(prompts, results),
  });
  const earlier = await journal.earlier();

  // Assert
  const named = { sampling: { kind: 'fixed' }, prompt: judge.prompt.prompt };
  const expected = [
    {
      judge: { model: 'b-model', settings: {}, ...named },
      qrels: new Map([
        [
          'q1',
          new Map([
            [
              'd1',
              { grade: 3, request: one.requests[1], rationale: 'it says so' },
            ],
          ]),
        ],
      ]),
      failed: [
        {
          query: 'q1',
          document: 'd5',
          request: five.requests[1],
          reason: 'expired',
        },
      ],
      usage: { calls: 1, inputTokens: 10, outputTokens: 4, cost: 0.5 },
    },
    {
      judge: {
        model: 'a-model',
        settings: { providerOptions: { anthropic: { effort: 'low' } } },
        ...named,
      },
      qrels: new Map([
        [
          'q1',
          new Map([
            [
              'd0',
              { grade: 0, request: zero.requests[0], rationale: 'off topic' },
            ],
          ]),
        ],
      ]),
      failed: [
        {
          query: 'q1',
          document: 'd2',
          request: two.requests[0],
          reason: 'the reply gives no rationale',
        },
        {
          query: 'q1',
          document: 'd3',
          request: three.requests[0],
          reason: 'the score is not one of the grades',
        },
        {
          query: 'q1',
          document: 'd4',
          request: four.requests[0],
          reason: 'overloaded',
        },
      ],
      usage: {
        calls: 3,
        inputTokens: 20,
        outputTokens: 12,
        cost: 1,
        unknown: { inputTokens: 1, cost: 1 },
      },
    },
  ];
  assert.deepEqual(
    earlier?.judgments.map(
      ({ id: _, ...judgments }: Judgments<number>) => judgments,
    ),
    expected,
  );
});

test('a result of a request that the judge did not send, or of a route it does not have, is refused', async () => {
  // Arrange
  const routes = sending();
  const [a] = routes.routes;
  const [foreign] = sending().routes;
  const judge = new RoutedJudge({
    prompt: new UmbrelaJudge(),
    sending: routes,
    sampling: { kind: 'fixed' },
  });
  const answer = { output: { rationale: 'because', score: 1 } };

  // Act
  const unsentId = () =>
    Array.fromAsync(
      judge.judged(
        [promptAt(0)],
        arriving(replied(promptAt(1), a, 10, answer)),
      ),
    );
  const unknownRoute = () =>
    Array.fromAsync(
      judge.judged(
        [promptAt(0)],
        arriving(replied(promptAt(0), foreign, 10, answer)),
      ),
    );

  // Assert
  await assert.rejects(unsentId, {
    name: 'TypeError',
    message: 'No pair has the request id 1',
  });
  await assert.rejects(unknownRoute, {
    name: 'TypeError',
    message:
      'The request id 0 was answered on a route of a-model that the prompts were not rendered for',
  });
});
