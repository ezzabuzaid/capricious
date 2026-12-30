import assert from 'node:assert/strict';
import { glob, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { test } from '@testrig/parameterized';
import { z } from 'zod';

import { type Judgments, JudgmentsFile } from '@capricious/assessor';

import { capricious } from './testing/capricious.ts';
import type { FakeBatchesOptions } from './testing/fake-batches.ts';
import { judgedRoot } from './testing/judged-root.ts';

// A provider whose model logs the pair of each call to calls.log and gives it a
// grade of 1, but for the pairs of ends.json: an HTTP status fails the call,
// and a signal is sent to the process, which the call then outlives only until
// it is aborted.
const model = `import { once } from 'node:events';
import { appendFileSync, readFileSync } from 'node:fs';
import { APICallError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';

const file = (name) => new URL(name, import.meta.url);

async function doGenerate({ prompt, abortSignal }) {
  const [, pair] = /pair: ([\\w ]+ of \\w+)/.exec(JSON.stringify(prompt));
  appendFileSync(file('calls.log'), \`\${pair}\\n\`);
  const end = JSON.parse(readFileSync(file('ends.json'), 'utf8'))[pair];
  if (typeof end === 'string') {
    process.kill(process.pid, end);
    await once(abortSignal, 'abort');
    abortSignal.throwIfAborted();
  }
  if (typeof end === 'number')
    throw new APICallError({
      message: 'no grade',
      url: 'https://provider.test',
      requestBodyValues: {},
      statusCode: end,
      isRetryable: false,
    });
  return {
    content: [{ type: 'text', text: '{"rationale":"On the topic.","score":1}' }],
    finishReason: { unified: 'stop', raw: 'stop' },
    usage: {
      inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 1, text: 1, reasoning: 0 },
    },
    warnings: [],
  };
}

export const provider = {
  languageModel: (modelId) =>
    new MockLanguageModelV4({ provider: 'anthropic', modelId, doGenerate }),
};
`;

// A judge of one model and one rubric, whichever way it sends.
function judge(sending: string): string {
  return `import { fileURLToPath } from 'node:url';
import { LocalBatch, Route, WaitForEnd } from '@zukhruf/batch';
import { RubricJudge } from '@capricious/assessor';
import { FakeBatches } from '../../fake-batches.ts';
import { provider } from '../../model.js';

globalThis.fetch = async (url) => {
  throw new TypeError(\`this test reaches no network: \${url}\`);
};

const counter = {
  count: async ({ requests }) =>
    new Map(requests.map(({ id }) => [id, { inputTokens: 1000, maxOutputTokens: 100 }])),
};
const folder = fileURLToPath(new URL('../../provider', import.meta.url));

export default {
  prompt: new RubricJudge({ template: 'pair: {passage} of {query}', grades: [0, 1, 2] }),
  sending: ${sending},
  sampling: { kind: 'fixed' },
};
`;
}

function calls(options = 'concurrency: 1'): string {
  return judge(
    `new LocalBatch({ provider, model: 'claude-haiku-5-5', ${options} })`,
  );
}

function batch(options: Omit<FakeBatchesOptions, 'folder'>): string {
  return judge(
    `new WaitForEnd(new Route({ api: new FakeBatches({ folder, ...${JSON.stringify(options)} }), model: 'claude-haiku-5-5' }))`,
  );
}

function evaluation(budget = ''): string {
  return `import { NormalizedDcg } from '@zukhruf/evals/ranking';
import tiny from '../collections/tiny.ts';
import judge from '../judges/judge.ts';
import every from '../systems/every.ts';

export default {
  collection: tiny,
  systems: { every },
  depth: 3,
  pool: { depth: 3 },
  judge,
  measures: [new NormalizedDcg({ k: 10 })],${budget}
};
`;
}

// People graded one document of each query, and the one system returns all
// three, so six pairs are holes, in this order.
const holes = [
  'banana bread of apple',
  'cherry tart of apple',
  'apple pie of banana',
  'cherry tart of banana',
  'apple pie of cherry',
  'banana bread of cherry',
] as const;

type Ends = Partial<Record<(typeof holes)[number], number | NodeJS.Signals>>;

async function root(
  judgeFile: string,
  {
    ends = {},
    budget,
  }: { readonly ends?: Ends; readonly budget?: string } = {},
) {
  return judgedRoot({
    'model.js': model,
    'calls.log': '',
    'ends.json': JSON.stringify(ends),
    'data/qrels.json': '{"q1":{"d1":2},"q2":{"d2":0},"q3":{"d3":1}}\n',
    'src/collections/tiny.ts': `import { fileURLToPath } from 'node:url';
import { JsonQrelsLayout } from '@capricious/collections';
import { DirFileSystem } from '@zukhruf/fs';
import { CollectionLoader, HumanGrades } from '@capricious/cli/collection';

export default new CollectionLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  () => new JsonQrelsLayout(),
  new HumanGrades({ relevance: 'graded' }),
  { ignoreIdenticalIds: false, splits: ['test'] },
);
`,
    'src/judges/judge.ts': judgeFile,
    'src/systems/every.ts': `export default async function every() {
  return {
    unavailable: [],
    retrieve: async () => ({
      passages: ['d1', 'd2', 'd3'].map((id) => ({ passage: { id, source: id, content: '' } })),
      failures: new Map(),
    }),
  };
}
`,
    'src/evaluations/tiny-eval.ts': evaluation(budget),
  });
}

// The pair of each call that the model got, in order.
async function called(folder: string): Promise<string[]> {
  const log = await readFile(join(folder, 'calls.log'), 'utf8');
  return log.split('\n').slice(0, -1);
}

// The folder of the grades that judge gives, and of those of judge-check.
type Grades = 'judgments' | 'judge-checks';

async function judgings(
  folder: string,
  grades: Grades = 'judgments',
): Promise<Judgments<number>[]> {
  const paths = await Array.fromAsync(
    glob(join(folder, 'output', grades, 'tiny/test/judge/*.json')),
  );
  return Promise.all(paths.map((path) => new JudgmentsFile(path).read()));
}

// Every grade of the judgments, as "<query> <document>", so a pair with two
// grades is there twice.
async function gradedPairs(folder: string, grades?: Grades): Promise<string[]> {
  return (await judgings(folder, grades))
    .flatMap(({ qrels }) =>
      [...qrels].flatMap(([query, documents]) =>
        [...documents.keys()].map((document) => `${query} ${document}`),
      ),
    )
    .toSorted();
}

const judgeStage = 'judge:tiny@test/judge';

const everyHole = ['q1 d2', 'q1 d3', 'q2 d1', 'q2 d3', 'q3 d1', 'q3 d2'];

void test('judge of a judge that sends one call for each request calls the model once for each hole, says when the calls start and end, and the next judge calls nothing', async () => {
  // Arrange
  await using folder = await root(calls('concurrency: 2'));

  // Act
  const first = await capricious('judge', 'tiny-eval', '--root', folder.path);
  const second = await capricious('judge', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(first.exitCode, 0, first.stderr);
  assert.deepEqual(
    first.lines.filter((line) => line.startsWith('one call each')),
    [
      'one call each to claude-haiku-5-5 started: 6 requests, 2 at once',
      'one call each to claude-haiku-5-5 ended: 6 of 6 completed, 0 failed',
    ],
  );
  assert.deepEqual(await gradedPairs(folder.path), everyHole);
  assert.equal(second.exitCode, 0, second.stderr);
  assert.ok(
    second.lines.includes('judge:tiny@test/judge: up to date'),
    second.stdout,
  );
  assert.deepEqual((await called(folder.path)).toSorted(), holes.toSorted());
});

void test('a judge writes the same judgments file whether it sends a batch or one call for each request, but for the id and the price', async () => {
  // Arrange
  await using batched = await root(batch({ batches: [[1]] }));
  await using called = await root(calls());

  // Act
  const files = await Promise.all(
    [batched, called].map(async ({ path }) => {
      await capricious('judge', 'tiny-eval', '--root', path);
      return judgings(path);
    }),
  );

  // Assert
  const [ofBatch, ofCalls] = files.map(([file, ...more]) => {
    if (file === undefined) throw new Error('The judging wrote no file');
    assert.deepEqual(more, []);
    const { judge, failed, usage } = file;
    return {
      judge,
      failed,
      calls: usage.calls,
      requests: [...file.qrels].map(([query, documents]) => [
        query,
        [...documents].map(([document, { grade, request }]) => [
          document,
          grade,
          request,
        ]),
      ]),
      cost: usage.cost ?? 0,
    };
  });
  if (ofBatch === undefined || ofCalls === undefined)
    throw new Error('A judging wrote no file');
  assert.deepEqual({ ...ofCalls, cost: 0 }, { ...ofBatch, cost: 0 });
  // A batch costs half as much as the calls.
  assert.ok(ofBatch.cost > 0);
  assert.ok(ofCalls.cost > ofBatch.cost);
});

void test('a judge that moves from a batch to one call for each request keeps every grade and calls nothing', async () => {
  // Arrange
  await using folder = await root(batch({ batches: [[1]] }));
  await capricious('judge', 'tiny-eval', '--root', folder.path);
  await writeFile(join(folder.path, 'src/judges/judge.ts'), calls());

  // Act
  const result = await capricious('judge', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.lines.includes('0 pairs to grade'), result.stdout);
  assert.deepEqual(await called(folder.path), []);
  assert.deepEqual(await gradedPairs(folder.path), everyHole);
});

void test.each<{ readonly signal: NodeJS.Signals }>(
  [{ signal: 'SIGKILL' }, { signal: 'SIGINT' }],
  ({ signal }) =>
    test(`judge that ${signal} stops during its third call keeps the replies of the first two, and the next judge says so and sends the other four alone`, async () => {
      // Arrange
      await using folder = await root(calls(), {
        ends: { [holes[2]]: signal },
      });
      const stopped = await capricious(
        'judge',
        'tiny-eval',
        '--root',
        folder.path,
      );
      assert.equal(stopped.signal, signal, stopped.stderr);
      await writeFile(join(folder.path, 'ends.json'), '{}');
      const before = await called(folder.path);

      // Act
      const result = await capricious(
        'judge',
        'tiny-eval',
        '--root',
        folder.path,
      );

      // Assert
      assert.equal(result.exitCode, 0, result.stderr);
      assert.ok(
        result.lines.includes('judge: resumed with 2 of 6 requests answered'),
        result.stdout,
      );
      assert.deepEqual(before, holes.slice(0, 3));
      assert.deepEqual(await called(folder.path), [
        ...before,
        ...holes.slice(2),
      ]);
      assert.deepEqual(await gradedPairs(folder.path), everyHole);
    }),
);

void test('judge whose provider refuses its key during the send exits 1, keeps the replies that it got, and the next judge sends the rest', async () => {
  // Arrange
  await using folder = await root(calls(), { ends: { [holes[2]]: 401 } });

  // Act
  const refused = await capricious('judge', 'tiny-eval', '--root', folder.path);
  await writeFile(join(folder.path, 'ends.json'), '{}');
  const next = await capricious('judge', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(refused.exitCode, 1, refused.stdout);
  assert.match(refused.stderr, /HTTP 401/);
  assert.equal(next.exitCode, 0, next.stderr);
  assert.ok(
    next.lines.includes('judge: resumed with 2 of 6 requests answered'),
    next.stdout,
  );
  assert.deepEqual(await called(folder.path), [
    ...holes.slice(0, 3),
    ...holes.slice(2),
  ]);
  assert.deepEqual(await gradedPairs(folder.path), everyHole);
});

void test('judge exits 1 for a pair whose call failed, grades the others, and the next judge sends that pair alone', async () => {
  // Arrange
  await using folder = await root(calls(), { ends: { [holes[1]]: 400 } });

  // Act
  const first = await capricious('judge', 'tiny-eval', '--root', folder.path);
  await writeFile(join(folder.path, 'ends.json'), '{}');
  const second = await capricious('judge', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(first.exitCode, 1, first.stdout);
  assert.match(first.stderr, /1 of the 6 pairs sent got no grade/);
  assert.ok(
    first.lines.includes(
      'one call each to claude-haiku-5-5 ended: 5 of 6 completed, 1 failed',
    ),
    first.stdout,
  );
  assert.equal(second.exitCode, 0, second.stderr);
  assert.deepEqual(await called(folder.path), [...holes, holes[1]]);
  assert.deepEqual(await gradedPairs(folder.path), everyHole);
});

void test.each(
  [
    {
      name: 'with no counter, says that the cost is unknown',
      options: 'concurrency: 8',
      budget: undefined,
      line: "6 pairs in one call each, 8 at once, cost unknown: the judge's LocalBatch has no counter",
      status: 'uncounted',
    },
    {
      name: 'with a counter and a budget, says what they cost',
      options: 'concurrency: 8, counter',
      budget: '\n  budget: 5,',
      line: '6 pairs, 6000 input tokens, $0.0006 to $0.0009 in one call each, 8 at once, budget $5.0000',
      status: 'counted',
    },
  ],
  ({ name, options, budget, line, status }) =>
    test(`plan of a judge that sends one call for each request says how many calls it would make, and ${name}, and calls nothing`, async () => {
      // Arrange
      await using folder = await root(
        calls(options),
        budget === undefined ? {} : { budget },
      );
      await capricious('run', 'tiny-eval', '--root', folder.path);

      // Act
      const plan = await capricious('plan', '--root', folder.path);
      const json = await capricious('plan', '--json', '--root', folder.path);

      // Assert
      assert.equal(plan.exitCode, 0, plan.stderr);
      assert.ok(plan.stdout.includes(`; ${line}\n`), plan.stdout);
      const { steps } = z
        .object({
          steps: z.array(
            z.object({
              stage: z.string(),
              estimate: z.looseObject({}).optional(),
            }),
          ),
        })
        .parse(JSON.parse(json.stdout));
      const estimate = steps.find(
        ({ stage }) => stage === judgeStage,
      )?.estimate;
      if (estimate === undefined) throw new Error(json.stdout);
      assert.partialDeepStrictEqual(estimate, {
        status,
        pairs: 6,
        concurrency: 8,
      });
      assert.ok(!('attempts' in estimate), json.stdout);
      assert.deepEqual(await called(folder.path), []);
    }),
);

void test('score, plan --check and repro call nothing while a judge has calls to make', async () => {
  // Arrange
  await using folder = await root(calls());

  // Act
  const score = await capricious('score', 'tiny-eval', '--root', folder.path);
  const all = await capricious('repro', '--root', folder.path);
  const one = await capricious('repro', judgeStage, '--root', folder.path);
  const check = await capricious('plan', '--check', '--root', folder.path);

  // Assert
  assert.equal(score.exitCode, 0, score.stderr);
  assert.equal(all.exitCode, 0, all.stderr);
  assert.ok(
    all.lines.includes(
      `manual stages held: ${judgeStage}, judge-check:tiny@test/judge`,
    ),
    all.stdout,
  );
  assert.equal(
    one.stderr,
    `capricious: ${judgeStage} would send 6 requests, which repro never does; run capricious judge tiny-eval\n`,
  );
  assert.equal(check.exitCode, 0, check.stderr);
  assert.deepEqual(await called(folder.path), []);
});

void test('repro of a judge that sends one call for each request, before its runs, says that it sends paid calls', async () => {
  // Arrange
  await using folder = await root(calls());

  // Act
  const result = await capricious('repro', judgeStage, '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(
    result.stderr,
    'capricious: judge:tiny@test/judge sends paid calls, which repro never does; run capricious judge tiny-eval\n',
  );
});

void test('judge whose calls would cost more than the budget calls nothing', async () => {
  // Arrange
  await using folder = await root(calls('concurrency: 8, counter'), {
    budget: '\n  budget: 0.0001,',
  });

  // Act
  const result = await capricious('judge', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.match(
    result.stderr,
    /above the budget of \$0\.0001 .*; nothing was sent\n$/,
  );
  assert.deepEqual(await called(folder.path), []);
});

void test.each<{
  readonly command: 'judge' | 'judge-check';
  readonly grades: Grades;
  readonly pairs: readonly string[];
}>(
  [
    { command: 'judge', grades: 'judgments', pairs: everyHole },
    {
      command: 'judge-check',
      grades: 'judge-checks',
      pairs: ['q1 d1', 'q2 d2', 'q3 d3'],
    },
  ],
  ({ command, grades, pairs }) =>
    test(`a judge that moves to one call for each request while its batch of ${command} is recorded is refused by ${command}, repro and plan with the way out, and its batch sending then gets every answer with no new batch`, async () => {
      // Arrange
      const batches = [[1]] as const;
      const stage = `${command}:tiny@test/judge`;
      await using folder = await root(batch({ batches, killedAfter: 2 }));
      const journals = join(folder.path, 'output/.journal/tiny/test', grades);
      const recorded = join(journals, 'judge.batch.json');
      const journal = join(journals, 'judge.jsonl');
      const judgeFile = join(folder.path, 'src/judges/judge.ts');
      const killed = await capricious(
        command,
        'tiny-eval',
        '--root',
        folder.path,
      );
      assert.equal(killed.signal, 'SIGKILL', killed.stderr);
      const kept = await readFile(journal, 'utf8');
      const record = await readFile(recorded, 'utf8');
      await writeFile(judgeFile, calls());

      // Act
      const plan = await capricious('plan', '--root', folder.path);
      const refused = await capricious(
        command,
        'tiny-eval',
        '--root',
        folder.path,
      );
      const repro = await capricious('repro', stage, '--root', folder.path);
      const after = {
        kept: await readFile(journal, 'utf8'),
        record: await readFile(recorded, 'utf8'),
      };
      await writeFile(judgeFile, batch({ batches }));
      const back = await capricious(
        command,
        'tiny-eval',
        '--root',
        folder.path,
      );

      // Assert
      const refusal = new RegExp(
        `judge\\.batch\\.json records a provider batch, or a start of one, that was not settled, and \\S*src/judges/judge\\.ts now sends one call for each request, which could pay for the same pairs again; give that judge its batch sending back and run capricious ${command} tiny-eval to settle it, or delete the record once the provider's list shows no such batch$`,
        'm',
      );
      assert.equal(plan.exitCode, 0, plan.stderr);
      const planned = plan.lines
        .filter((line) => line.startsWith(`${stage}: `))
        .join('\n');
      assert.ok(
        planned.includes(`; ${pairs.length} pairs, not counted: `),
        plan.stdout,
      );
      assert.match(planned, refusal);
      assert.equal(refused.exitCode, 1, refused.stdout);
      assert.match(refused.stderr, refusal);
      assert.equal(repro.exitCode, 1, repro.stdout);
      assert.match(repro.stderr, refusal);
      assert.deepEqual(after, { kept, record });
      assert.equal(back.exitCode, 0, back.stderr);
      assert.deepEqual(await called(folder.path), []);
      assert.deepEqual(await gradedPairs(folder.path, grades), pairs);
    }),
);
