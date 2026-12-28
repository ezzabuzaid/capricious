import assert from 'node:assert/strict';
import { symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  type BatchApi,
  Failover,
  type LanguageModelProvider,
  LocalBatch,
  NoNewCompletedFor,
  Route,
  type TokenCounter,
  WaitForEnd,
} from '@zukhruf/batch';
import { DirFileSystem, TemporaryFiles } from '@zukhruf/fs';
import { test } from '@zukhruf/parameterized-test';

import type { Judge } from '@capricious/assessor';
import { UmbrelaJudge } from '@capricious/assessor';
import { JsonQrelsLayout } from '@capricious/collections';

import { CollectionLoader } from './collection-loader.ts';
import type { Check, Evaluation } from './declarations.ts';
import { DeclarationError } from './errors.ts';
import { HumanGrades } from './grades.ts';
import { DeclarationLoader } from './loaders.ts';

void test('the type of a judge takes a batch sending or a LocalBatch, and no judge of both or of neither', () => {
  // Arrange, Act
  // Only the type checker reads these: nothing is built.
  const declared = (
    route: Route,
    calls: LocalBatch,
    provider: LanguageModelProvider,
    // @ts-expect-error a LocalBatch is no route of a batch sending
    ofCalls: WaitForEnd<LocalBatch>,
    // @ts-expect-error nor the route that another one fails over to
    toCalls: Failover<[Route, LocalBatch]>,
  ) => {
    const judge = {
      prompt: new UmbrelaJudge(),
      sampling: { kind: 'fixed' },
    } as const;
    const model = 'claude-haiku-5-5';
    return [
      { ...judge, sending: new WaitForEnd(route) } satisfies Judge,
      { ...judge, sending: calls } satisfies Judge,
      // @ts-expect-error a judge says how it sends
      judge satisfies Judge,
      [ofCalls, toCalls],
      {
        ...judge,
        sending: new LocalBatch({
          provider,
          model,
          concurrency: 1,
          // @ts-expect-error a LocalBatch has no routes
          routes: [route],
        }),
      } satisfies Judge,
      {
        ...judge,
        // @ts-expect-error a LocalBatch says how many calls it makes at once
        sending: new LocalBatch({ provider, model }),
      } satisfies Judge,
      {
        ...judge,
        sending: new WaitForEnd(route),
        // @ts-expect-error a batch sending has no number of calls at once
        concurrency: 1,
      } satisfies Judge,
      {
        ...judge,
        // @ts-expect-error a LocalBatch is built, not written down
        sending: { provider, model, concurrency: 1 },
      } satisfies Judge,
    ];
  };

  // Assert
  // The type checker asserts the rest: each @ts-expect-error is an error.
  assert.equal(declared.length, 5);
});

void test('the type of a budget takes a judge whose every route or whose LocalBatch has a counter, and no other', () => {
  // Arrange
  const collection = new CollectionLoader(
    new DirFileSystem('collection'),
    () => new JsonQrelsLayout(),
    new HumanGrades({ relevance: 'graded' }),
    { ignoreIdenticalIds: false, splits: ['test'] },
  );

  // Act
  // Only the type checker reads these: no judge is built.
  const declared = (
    api: BatchApi,
    provider: LanguageModelProvider,
    counter: TokenCounter,
  ) => {
    const judge = {
      prompt: new UmbrelaJudge(),
      sampling: { kind: 'fixed' },
    } as const;
    const model = 'claude-haiku-5-5';
    const counted = {
      ...judge,
      sending: new LocalBatch({ provider, model, concurrency: 1, counter }),
    } satisfies Judge;
    const uncounted = {
      ...judge,
      sending: new LocalBatch({ provider, model, concurrency: 1 }),
    } satisfies Judge;
    const countedRoute = new Route({ api, model, counter });
    const evaluation = {
      collection,
      systems: {},
      depth: 10,
      pool: { depth: 10 },
      measures: [],
      budget: 1,
    } as const;
    const halfCounted = {
      ...judge,
      sending: new Failover(
        [countedRoute, new Route({ api, model })],
        new NoNewCompletedFor(1),
      ),
    } satisfies Judge;
    return [
      { ...evaluation, judge: counted } satisfies Evaluation,
      {
        judge: counted,
        budget: 1,
        parts: [{ collection, split: 'test' }],
      } satisfies Check,
      {
        ...evaluation,
        judge: { ...judge, sending: new WaitForEnd(countedRoute) },
      } satisfies Evaluation,
      // @ts-expect-error a LocalBatch with no counter keeps no budget
      { ...evaluation, judge: uncounted } satisfies Evaluation,
      // @ts-expect-error nor a failover to a route with no counter
      { ...evaluation, judge: halfCounted } satisfies Evaluation,
    ];
  };

  // Assert
  // The type checker asserts the rest: each @ts-expect-error is an error.
  assert.equal(declared.length, 3);
});

const nodeModules = fileURLToPath(
  new URL('../../../node_modules', import.meta.url),
);

async function root(sending: string, budget = '') {
  await using resources = new AsyncDisposableStack();
  const folder = resources.use(
    await new TemporaryFiles().directory('one-call-each-', {
      files: {
        'package.json': '{ "type": "module" }',
        'collections/tiny.ts': `export default {
  load() {},
  peopleGraded() {},
  splits: ['test'],
  grades: { name: 'NoGrades', judgeProblems() { return []; } },
};
`,
        'judges/judge.ts': `import { LocalBatch, ProviderBatch, Route, WaitForEnd } from '@zukhruf/batch';

const model = 'claude-haiku-5-5';
const provider = { languageModel() {} };
const counter = { count() {} };

export default {
  prompt: { prompt: '', grades: [0, 1], output: {}, prompts() {}, judged() {} },
  sending: ${sending},
  sampling: { kind: 'fixed' },
};
`,
        'evaluations/tiny-eval.ts': `import collection from '../collections/tiny.ts';
import judge from '../judges/judge.ts';

export default {
  collection,
  systems: { only: () => {} },
  depth: 1,
  pool: { depth: 1 },
  judge,
  measures: [],${budget}
};
`,
      },
    }),
  );
  await symlink(nodeModules, join(folder.path, 'node_modules'), 'junction');
  resources.move();
  return folder;
}

void test('load gives the LocalBatch that a judge declares, and the budget of one that counts', async () => {
  // Arrange
  await using folder = await root(
    'new LocalBatch({ provider, model, concurrency: Infinity, counter })',
    ' budget: 1,',
  );

  // Act
  const { evaluation } = await new DeclarationLoader({
    srcDir: folder.path,
  }).load('evaluation', 'tiny-eval');

  // Assert
  assert.equal(evaluation.budget, 1);
  assert.ok(evaluation.judge.sending instanceof LocalBatch);
  assert.equal(evaluation.judge.sending.model, 'claude-haiku-5-5');
});

void test.each(
  [
    {
      name: 'a LocalBatch with an empty model',
      sending: "new LocalBatch({ provider, model: '', concurrency: 1 })",
      budget: '',
      problem:
        'judge.sending.model: Too small: expected string to have >=1 characters',
    },
    {
      name: 'a LocalBatch whose counter counts nothing',
      sending:
        'new LocalBatch({ provider, model, concurrency: 1, counter: {} })',
      budget: '',
      problem:
        'judge.sending.counter: is not a token counter, such as AnthropicTokenCounter of @zukhruf/batch/anthropic: it has no count method',
    },
    {
      name: 'a ProviderBatch, whose record and clock are the stage’s',
      sending:
        "new ProviderBatch({ sending: new WaitForEnd(new Route({ api: {}, model })), reference: 'batch.json', interval: 1, clock: globalThis, progress() {} })",
      budget: '',
      problem:
        'judge.sending: is not a LocalBatch of @zukhruf/batch, such as new LocalBatch({ provider, model, concurrency }): it has no model string and no concurrency number',
    },
    {
      name: 'a budget beside a LocalBatch with no counter',
      sending: 'new LocalBatch({ provider, model, concurrency: 1 })',
      budget: ' budget: 1,',
      problem:
        'budget: needs a judge whose LocalBatch has a counter, such as AnthropicTokenCounter of @zukhruf/batch/anthropic: without one the cost of a batch is not known before it is paid, so the budget cannot be kept',
    },
  ],
  ({ name, sending, budget, problem }) =>
    test(`load refuses ${name}`, async () => {
      // Arrange
      await using folder = await root(sending, budget);

      // Act
      const loaded = new DeclarationLoader({ srcDir: folder.path }).load(
        'evaluation',
        'tiny-eval',
      );

      // Assert
      await assert.rejects(loaded, (error) => {
        assert.ok(error instanceof DeclarationError);
        assert.deepEqual(error.problems, [problem]);
        return true;
      });
    }),
);
