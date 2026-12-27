import assert from 'node:assert/strict';
import { symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { TemporaryFiles } from '@zukhruf/fs';
import { test } from '@zukhruf/parameterized-test';

import { type CallsProgress, openRoot } from './index.ts';

const nodeModules = fileURLToPath(
  new URL('../../../node_modules', import.meta.url),
);

// One query, whose one document is graded, so a judge check makes one call.
// The model answers it once the file named answer is there.
const files = {
  'package.json': '{"type":"module","private":true}\n',
  'data/corpus.jsonl': '{"_id":"d1","title":"","text":"apple pie"}\n',
  'data/queries.jsonl': '{"_id":"q1","text":"apple"}\n',
  'data/qrels.json': '{"q1":{"d1":1}}\n',
  'src/collections/tiny.ts': `import { fileURLToPath } from 'node:url';
import { JsonQrelsLayout } from '@capricious/collections';
import { DirFileSystem } from '@zukhruf/fs';
import { CollectionLoader, HumanGrades } from '@capricious/declarations/collection';

export default new CollectionLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  () => new JsonQrelsLayout(),
  new HumanGrades({ relevance: 'graded' }),
  { ignoreIdenticalIds: false, splits: ['test'] },
);
`,
  'src/judges/judge.ts': `import { existsSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
import { LocalBatch } from '@zukhruf/batch';
import { UmbrelaJudge } from '@capricious/assessor';
import { MockLanguageModelV4 } from 'ai/test';

const languageModel = (modelId) => new MockLanguageModelV4({
  provider: 'anthropic',
  modelId,
  doGenerate: async () => {
    while (!existsSync(new URL('../../answer', import.meta.url))) await setTimeout(5);
    return {
      content: [{ type: 'text', text: '{"rationale":"On the topic.","score":1}' }],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: {
        inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 1, text: 1, reasoning: 0 },
      },
      warnings: [],
    };
  },
});

export default {
  prompt: new UmbrelaJudge(),
  sending: new LocalBatch({
    provider: { languageModel },
    model: 'claude-haiku-5-5',
    concurrency: 4,
  }),
  sampling: { kind: 'fixed' },
};
`,
  'src/evaluations/tiny-eval.ts': `import { NormalizedDcg } from '@zukhruf/evals/ranking';
import collection from '../collections/tiny.ts';
import judge from '../judges/judge.ts';

export default {
  collection,
  systems: { only: async () => { throw new Error('a judge check runs no system'); } },
  depth: 1,
  pool: { depth: 1 },
  judge,
  measures: [new NormalizedDcg({ k: 10 })],
};
`,
};

void test('a judge that sends one call for each request tells its counts every 30 seconds while no answer comes', async (t) => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('one-call-each-', {
    files,
  });
  await symlink(nodeModules, join(folder.path, 'node_modules'), 'junction');
  const root = await openRoot(folder.path);
  const told: { readonly model: string; readonly progress: CallsProgress }[] =
    [];

  // Act
  t.mock.timers.enable({ apis: ['setInterval'] });
  try {
    for await (const event of root.run(
      { stage: 'judge-check', name: 'tiny-eval' },
      { workers: 1, concurrency: 1 },
      new AbortController().signal,
    )) {
      if (event.type !== 'calls') continue;
      const { model, progress } = event;
      told.push({ model, progress });
      if (progress.kind === 'started') t.mock.timers.tick(30_000);
      else await writeFile(join(folder.path, 'answer'), '');
    }
  } finally {
    t.mock.timers.reset();
  }

  // Assert
  assert.deepEqual(
    told.map(({ model, progress }) => ({
      model,
      ...progress,
      ...('sinceProgress' in progress ? { sinceProgress: 0 } : {}),
    })),
    [
      {
        model: 'claude-haiku-5-5',
        kind: 'started',
        requests: 1,
        concurrency: 4,
      },
      {
        model: 'claude-haiku-5-5',
        kind: 'status',
        counts: { total: 1, pending: 1, completed: 0, failed: 0 },
        sinceProgress: 0,
      },
      {
        model: 'claude-haiku-5-5',
        kind: 'ended',
        counts: { total: 1, pending: 0, completed: 1, failed: 0 },
      },
    ],
  );
});
