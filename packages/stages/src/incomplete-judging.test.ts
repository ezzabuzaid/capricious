import assert from 'node:assert/strict';
import { readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { test } from '@testrig/parameterized';
import { TemporaryFiles } from '@zukhruf/fs';
import { StageFailedError } from '@zukhruf/incremental';
import { z } from 'zod';

import {
  IncompleteJudgingError,
  type StagesEvent,
  type Target,
  openRoot,
} from './index.ts';

const nodeModules = fileURLToPath(
  new URL('../../../node_modules', import.meta.url),
);

// Two splits of one query each, q1 of dev and q2 of test. People graded d1 and
// d2 of each, and the system returns every document, so d3 and d4 are holes.
const declared = {
  'package.json': '{"type":"module","private":true}\n',
  'data/corpus.jsonl': ['d1', 'd2', 'd3', 'd4']
    .map((id) => `{"_id":"${id}","title":"","text":"${id}"}\n`)
    .join(''),
  'data/queries.jsonl': ['q1', 'q2']
    .map((id) => `{"_id":"${id}","text":"${id}"}\n`)
    .join(''),
  'data/qrels/dev.tsv': 'query-id\tcorpus-id\tscore\nq1\td1\t1\nq1\td2\t0\n',
  'data/qrels/test.tsv': 'query-id\tcorpus-id\tscore\nq2\td1\t1\nq2\td2\t0\n',
  'src/collections/tiny.ts': `import { fileURLToPath } from 'node:url';
import { BeirLayout } from '@capricious/collections';
import { DirFileSystem } from '@zukhruf/fs';
import { CollectionLoader, HumanGrades } from '@capricious/declarations/collection';

export default new CollectionLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  (split) => new BeirLayout({ split }),
  new HumanGrades({ relevance: 'binary', relevanceLevel: 1 }),
  { ignoreIdenticalIds: false, splits: ['dev', 'test'] },
);
`,
  'src/systems/only.ts': `export default async function only() {
  return {
    unavailable: [],
    retrieve: async () => ({
      passages: ['d1', 'd2', 'd3', 'd4'].map((id) => ({ passage: { id, source: id, content: '' } })),
      failures: new Map(),
    }),
  };
}
`,
  // A provider that fails the pairs of failing.json and logs what it is sent.
  'src/judges/judge.ts': `import { appendFileSync, readFileSync } from 'node:fs';
import { Route, WaitForEnd } from '@zukhruf/batch';
import { RubricJudge } from '@capricious/assessor';

const file = (name) => new URL(\`../../\${name}\`, import.meta.url);
const pairOf = (request) => /pair (q\\d d\\d)/.exec(JSON.stringify(request))[1];
const batches = new Map();

const api = {
  specificationVersion: 'v4',
  provider: 'anthropic.batch',
  supportedUrls: {},
  async doStartBatch({ requests }) {
    const batchId = \`batch-\${batches.size + 1}\`;
    batches.set(batchId, requests);
    appendFileSync(file('sent.log'), \`\${JSON.stringify(requests.map(pairOf))}\\n\`);
    return { batchId, status: 'pending', warnings: [] };
  },
  async doGetBatchStatus() {
    return { status: 'completed' };
  },
  async doGetBatchResults({ batchId }) {
    const failing = JSON.parse(readFileSync(file('failing.json'), 'utf8'));
    return ReadableStream.from(
      batches.get(batchId).map((request) => failing.includes(pairOf(request))
        ? { type: 'text', id: request.id, status: 'failed', error: { message: 'overloaded' } }
        : {
            type: 'text',
            id: request.id,
            status: 'succeeded',
            result: {
              content: [{ type: 'text', text: '{"rationale":"On the topic.","score":1}' }],
              finishReason: { unified: 'stop', raw: 'stop' },
              usage: {
                inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 1, text: 1, reasoning: 0 },
              },
              warnings: [],
            },
          }),
    );
  },
};

export default {
  prompt: new RubricJudge({ template: 'pair {query} {passage}', grades: [0, 1] }),
  sending: new WaitForEnd(new Route({ api, model: 'claude-haiku-5-5' })),
  sampling: { kind: 'fixed' },
};
`,
  'src/evaluations/tiny-eval.ts': `import { NormalizedDcg } from '@zukhruf/evals/ranking';
import collection from '../collections/tiny.ts';
import judge from '../judges/judge.ts';
import only from '../systems/only.ts';

export default {
  collection,
  systems: { only },
  depth: 4,
  pool: { depth: 4 },
  judge,
  measures: [new NormalizedDcg({ k: 10 })],
};
`,
};

async function temporaryRoot(failing: readonly string[]) {
  await using resources = new AsyncDisposableStack();
  const folder = resources.use(
    await new TemporaryFiles().directory('incomplete-', {
      files: { ...declared, 'failing.json': JSON.stringify(failing) },
    }),
  );
  await symlink(nodeModules, join(folder.path, 'node_modules'), 'junction');
  resources.move();
  return folder;
}

// What one command gives: its events, and the error that it ends with.
async function run(folder: string, target: Target) {
  const events: StagesEvent[] = [];
  const root = await openRoot(folder);
  try {
    for await (const event of root.run(
      target,
      { workers: 1, concurrency: 1 },
      new AbortController().signal,
    ))
      events.push(event);
  } catch (error) {
    return { events, error };
  }
  return { events, error: undefined };
}

// The pairs of each batch that the provider was asked to start.
async function sentBatches(folder: string): Promise<string[][]> {
  const log = await readFile(join(folder, 'sent.log'), 'utf8');
  return log
    .trimEnd()
    .split('\n')
    .map((batch) => z.array(z.string()).parse(JSON.parse(batch)));
}

void test.each<{
  readonly target: Target;
  readonly dev: readonly [string, string];
  readonly test: readonly [string, string];
}>(
  [
    {
      target: { stage: 'judge', evaluation: 'tiny-eval' },
      dev: ['q1 d3', 'q1 d4'],
      test: ['q2 d3', 'q2 d4'],
    },
    {
      target: { stage: 'judge-check', name: 'tiny-eval' },
      dev: ['q1 d1', 'q1 d2'],
      test: ['q2 d1', 'q2 d2'],
    },
  ],
  ({ target, dev, test: ofTest }) =>
    test(`${target.stage} fails the stage of a split while a pair that it sent has no grade, judges the next split in the same command, and sends only that pair in each later one`, async () => {
      // Arrange
      const [, failing] = dev;
      await using folder = await temporaryRoot([failing]);
      const stage = `${target.stage}:tiny@dev/judge`;

      // Act
      const first = await run(folder.path, target);
      const second = await run(folder.path, target);
      await writeFile(join(folder.path, 'failing.json'), '[]');
      const third = await run(folder.path, target);
      const fourth = await run(folder.path, target);

      // Assert
      for (const [{ error }, sent] of [
        [first, 2],
        [second, 1],
      ] as const) {
        assert.ok(error instanceof StageFailedError);
        assert.equal(error.stage, stage);
        assert.ok(error.cause instanceof IncompleteJudgingError);
        assert.deepEqual(
          { sent: error.cause.sent, failed: error.cause.failed },
          { sent, failed: 1 },
        );
      }
      assert.equal(third.error, undefined);
      assert.equal(fourth.error, undefined);
      assert.ok(
        fourth.events.some(
          (event) => event.type === 'skip' && event.stage === stage,
        ),
      );
      assert.deepEqual(await sentBatches(folder.path), [
        dev,
        ofTest,
        [failing],
        [failing],
      ]);
    }),
);

void test('the agreement of each split runs after a judge-check that left a pair with no grade, on the grades there are', async () => {
  // Arrange
  await using folder = await temporaryRoot(['q1 d2']);

  // Act
  const { events, error } = await run(folder.path, {
    stage: 'judge-check',
    name: 'tiny-eval',
  });

  // Assert
  assert.ok(error instanceof StageFailedError);
  assert.ok(error.cause instanceof IncompleteJudgingError);
  assert.deepEqual(
    events.flatMap((event) =>
      event.type === 'agreement' && event.agreement.kind !== 'no-pairs'
        ? [event.agreement.pairs]
        : [],
    ),
    [1, 2],
  );
});
