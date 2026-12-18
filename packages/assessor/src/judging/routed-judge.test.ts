import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  type BatchApi,
  Failover,
  NoNewCompletedFor,
  Route,
} from '@zukhruf/batch';

import { RoutedJudge, type Sampling, UmbrelaJudge } from '../index.ts';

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
