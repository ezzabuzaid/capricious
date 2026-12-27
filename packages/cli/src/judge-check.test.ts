import assert from 'node:assert/strict';
import { glob, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { test } from '@zukhruf/parameterized-test';

import { JudgmentsFile } from '@capricious/assessor';

import { capricious } from './testing/capricious.ts';
import { fakeJudge as judge, judgedRoot } from './testing/judged-root.ts';

function collection(grades: string, ignoreIdenticalIds = false): string {
  return `import { fileURLToPath } from 'node:url';
import { JsonQrelsLayout } from '@capricious/collections';
import { DirFileSystem } from '@zukhruf/fs';
import { CollectionLoader, HumanGrades, NoGrades } from '@capricious/cli/collection';

export default new CollectionLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  () => new JsonQrelsLayout(),
  ${grades},
  { ignoreIdenticalIds: ${String(ignoreIdenticalIds)}, splits: ['test'] },
);
`;
}

// An evaluation of tiny by the judge, with systems as TypeScript source.
function evaluation(systems: string, depth = 3): string {
  return `import { NormalizedDcg } from '@zukhruf/evals/ranking';
import tiny from '../collections/tiny.ts';
import judge from '../judges/judge.ts';
import only from '../systems/only.ts';

export default {
  collection: tiny,
  systems: ${systems},
  depth: 3,
  pool: { depth: ${depth} },
  judge,
  measures: [new NormalizedDcg({ k: 10 })],
};
`;
}

// A system that returns one document for every query.
function returns(document: string): string {
  return `export default async function only() {
  return {
    retrieve: async () => ({
      passages: [{ passage: { id: '${document}', source: '${document}', content: '' } }],
      failures: new Map(),
    }),
  };
}
`;
}

const throws = `export default async function only() {
  throw new Error('the index is gone');
}
`;

// People graded three of the nine pairs, one of them 0, and the one system
// finds d1 alone.
const gradedPairs = ['q1 d1', 'q2 d2', 'q3 d3'];

async function root(files: Readonly<Record<string, string>> = {}) {
  return judgedRoot({
    'data/qrels.json': '{"q1":{"d1":2},"q2":{"d2":0},"q3":{"d3":1}}\n',
    'src/collections/tiny.ts': collection(
      "new HumanGrades({ relevance: 'graded' })",
    ),
    'src/judges/judge.ts': judge({ batches: [[2], [2], [2]] }),
    'src/systems/only.ts': returns('d1'),
    'src/evaluations/tiny-eval.ts': evaluation('{ only }'),
    ...files,
  });
}

const checks = 'output/judge-checks/tiny/test/judge';

// Every grade of the files of a judge's folder, as "<query> <document>", so a
// pair that was sent twice is there twice.
async function judgedPairs(root: string, folder: string): Promise<string[]> {
  const pairs: string[] = [];
  for await (const path of glob(join(root, folder, '*.json')))
    for (const [query, documents] of (await new JudgmentsFile(path).read())
      .qrels)
      for (const document of documents.keys())
        pairs.push(`${query} ${document}`);
  return pairs.toSorted();
}

// How many batches the provider was asked to start.
async function startedBatches(root: string): Promise<number> {
  return (await readdir(join(root, 'provider'))).length;
}

void test('judge-check sends every pair that the collection grades, one graded 0 and those that no system returns among them, and no pair with no grade', async () => {
  // Arrange
  await using folder = await root();

  // Act
  const result = await capricious(
    'judge-check',
    'tiny-eval',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(
    result.lines.includes(
      '3 graded pairs: 0 checked with the same request, 3 to check',
    ),
    result.stdout,
  );
  assert.deepEqual(await judgedPairs(folder.path, checks), gradedPairs);
});

void test('judge-check of a collection whose queries are documents of its corpus does not send the graded pair of a query against itself', async () => {
  // Arrange
  await using folder = await root({
    'data/queries.jsonl': '{"_id":"d1","text":"apple pie"}\n',
    'data/qrels.json': '{"d1":{"d1":3,"d2":1}}\n',
    'src/collections/tiny.ts': collection(
      "new HumanGrades({ relevance: 'graded' })",
      true,
    ),
  });

  // Act
  const result = await capricious(
    'judge-check',
    'tiny-eval',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await judgedPairs(folder.path, checks), ['d1 d2']);
});

void test('judge-check of a collection of two splits sends the graded pairs of each split, and keeps them in the folder of that split', async () => {
  // Arrange
  await using folder = await root({
    'data/qrels/dev.tsv': 'query-id\tcorpus-id\tscore\nq1\td1\t2\nq2\td2\t0\n',
    'data/qrels/test.tsv': 'query-id\tcorpus-id\tscore\nq3\td3\t1\n',
    'src/collections/tiny.ts': `import { fileURLToPath } from 'node:url';
import { BeirLayout } from '@capricious/collections';
import { DirFileSystem } from '@zukhruf/fs';
import { CollectionLoader, HumanGrades } from '@capricious/cli/collection';

export default new CollectionLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  (split) => new BeirLayout({ split }),
  new HumanGrades({ relevance: 'graded' }),
  { ignoreIdenticalIds: false, splits: ['dev', 'test'] },
);
`,
  });

  // Act
  const result = await capricious(
    'judge-check',
    'tiny-eval',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(
    {
      dev: await judgedPairs(folder.path, 'output/judge-checks/tiny/dev/judge'),
      test: await judgedPairs(folder.path, checks),
    },
    { dev: ['q1 d1', 'q2 d2'], test: ['q3 d3'] },
  );
});

// People graded q1 and q2 on dev and q3 on test. A batch of dev costs more than
// the budget of the evaluation, and one of test, whose query is cherry, does
// not.
async function dearDevRoot() {
  return root({
    'data/qrels/dev.tsv': 'query-id\tcorpus-id\tscore\nq1\td1\t2\nq2\td2\t0\n',
    'data/qrels/test.tsv': 'query-id\tcorpus-id\tscore\nq3\td3\t1\n',
    'src/collections/tiny.ts': `import { fileURLToPath } from 'node:url';
import { BeirLayout } from '@capricious/collections';
import { DirFileSystem } from '@zukhruf/fs';
import { CollectionLoader, HumanGrades } from '@capricious/cli/collection';

export default new CollectionLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  (split) => new BeirLayout({ split }),
  new HumanGrades({ relevance: 'graded' }),
  { ignoreIdenticalIds: false, splits: ['dev', 'test'] },
);
`,
    'src/judges/judge.ts': judge({ batches: [[2], [2]] }).replace(
      "model: 'claude-haiku-5-5'",
      "model: 'claude-haiku-5-5', counter: { count: async ({ requests }) => new Map(requests.map(({ id }) => [id, { inputTokens: JSON.stringify(requests).includes('cherry') ? 10 : 1_000_000, maxOutputTokens: 1 }])) }",
    ),
    'src/evaluations/tiny-eval.ts': evaluation('{ only }').replace(
      '  judge,\n',
      '  judge,\n  budget: 0.01,\n',
    ),
  });
}

void test('judge whose first split is over its budget sends the batch of the second split, within its own budget, once, and exits 1 with the one failure', async () => {
  // Arrange
  await using folder = await dearDevRoot();

  // Act
  const result = await capricious('judge', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.match(
    result.stderr,
    /^capricious: The stage "judge:tiny@dev\/judge" failed: .* above the budget of \$0\.0100 .*; nothing was sent\n$/,
  );
  assert.equal(await startedBatches(folder.path), 1);
  assert.deepEqual(
    await judgedPairs(folder.path, 'output/judgments/tiny/test/judge'),
    ['q3 d1'],
  );
});

void test('judge-check whose first split is over its budget sends the batch of the second split, within its own budget, once, writes the agreement of both splits and exits 1 with the one failure', async () => {
  // Arrange
  await using folder = await dearDevRoot();

  // Act
  const result = await capricious(
    'judge-check',
    'tiny-eval',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.match(
    result.stderr,
    /^capricious: The stage "judge-check:tiny@dev\/judge" failed: .* above the budget of \$0\.0100 .*; nothing was sent\n$/,
  );
  assert.equal(await startedBatches(folder.path), 1);
  assert.deepEqual(
    await judgedPairs(folder.path, 'output/judge-checks/tiny/test/judge'),
    ['q3 d3'],
  );
  assert.deepEqual(
    result.lines.filter((line) => /^agreement:.*: done$/.test(line)),
    ['agreement:tiny@dev/judge: done', 'agreement:tiny@test/judge: done'],
  );
});

void test('judge-check of a root whose system throws checks the judge and writes its agreement with people', async () => {
  // Arrange
  await using folder = await root({ 'src/systems/only.ts': throws });

  // Act
  const result = await capricious(
    'judge-check',
    'tiny-eval',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await judgedPairs(folder.path, checks), gradedPairs);
  const agreement: unknown = JSON.parse(
    await readFile(
      join(folder.path, 'output/agreements/tiny/test/judge.json'),
      'utf8',
    ),
  );
  assert.partialDeepStrictEqual(agreement, { kind: 'graded', pairs: 3 });
});

const fiveGradedPairs =
  '{"q1":{"d1":2,"d2":0},"q2":{"d2":0,"d3":0},"q3":{"d3":1}}\n';

async function readAgreement(root: string): Promise<unknown> {
  return JSON.parse(
    await readFile(
      join(root, 'output/agreements/tiny/test/judge.json'),
      'utf8',
    ),
  );
}

void test('the agreement after a complete judge-check says that every graded pair holds a grade', async () => {
  // Arrange
  await using folder = await root({
    'data/qrels.json': fiveGradedPairs,
    'src/judges/judge.ts': judge({ batches: [[2, 0, 0, 0, 1]] }),
  });

  // Act
  const result = await capricious(
    'judge-check',
    'tiny-eval',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(
    result.lines.includes(
      '1 check: 5 of 5 graded pairs checked with the request the judge sends now',
    ),
    result.stdout,
  );
  assert.partialDeepStrictEqual(await readAgreement(folder.path), {
    gradedPairs: 5,
    pairs: 5,
  });
});

void test('the agreement after a judge-check that was refused for its budget says how many of the graded pairs hold a grade', async () => {
  // Arrange: two pairs are checked, then people grade three more, whose batch
  // costs more than the budget.
  await using folder = await root({
    'data/qrels.json': '{"q1":{"d1":2},"q2":{"d2":0}}\n',
    'src/judges/judge.ts': judge({ batches: [[2, 0]] }),
  });
  const checked = await capricious(
    'judge-check',
    'tiny-eval',
    '--root',
    folder.path,
  );
  assert.equal(checked.exitCode, 0, checked.stderr);
  await writeFile(join(folder.path, 'data/qrels.json'), fiveGradedPairs);
  await writeFile(
    join(folder.path, 'src/judges/judge.ts'),
    judge({ batches: [[2, 0]] }).replace(
      "model: 'claude-haiku-5-5'",
      "model: 'claude-haiku-5-5', counter: { count: async ({ requests }) => new Map(requests.map(({ id }) => [id, { inputTokens: 1_000_000, maxOutputTokens: 1 }])) }",
    ),
  );
  await writeFile(
    join(folder.path, 'src/evaluations/tiny-eval.ts'),
    evaluation('{ only }').replace('  judge,\n', '  judge,\n  budget: 0.01,\n'),
  );

  // Act
  const result = await capricious(
    'judge-check',
    'tiny-eval',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.match(result.stderr, /above the budget of \$0\.0100/);
  assert.ok(
    result.lines.includes(
      '1 check: 2 of 5 graded pairs checked with the request the judge sends now',
    ),
    result.stdout,
  );
  assert.partialDeepStrictEqual(await readAgreement(folder.path), {
    gradedPairs: 5,
    pairs: 2,
  });
});

void test('judge-check of a root with five systems that throw, whose ranking the agreement needs, keeps the check before it fails, and the next one sends nothing', async () => {
  // Arrange
  await using folder = await root({
    'src/systems/only.ts': throws,
    'src/evaluations/tiny-eval.ts': evaluation(
      '{ one: only, two: only, three: only, four: only, five: only }',
    ),
  });

  // Act
  const first = await capricious(
    'judge-check',
    'tiny-eval',
    '--root',
    folder.path,
  );
  const second = await capricious(
    'judge-check',
    'tiny-eval',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(first.exitCode, 1, first.stdout);
  assert.match(first.stderr, /The stage "run:tiny@test\/one" failed/);
  assert.equal(second.exitCode, 1, second.stdout);
  assert.deepEqual(await judgedPairs(folder.path, checks), gradedPairs);
  assert.equal(await startedBatches(folder.path), 1);
});

void test.each(
  [
    {
      name: 'judge-check, whose second reply has a usage that genai-prices refuses',
      command: 'judge-check',
      folder: checks,
      answers: [2, { score: 0, usage: 'refused' }, 1],
      graded: gradedPairs,
      line: '3 calls: 30 input tokens, 3 output tokens, $0.0000015 (2 of 3 calls) at list price',
      usage: {
        calls: 3,
        inputTokens: 30,
        outputTokens: 3,
        cost: 0.0000015,
        unknown: { cost: 1 },
      },
    },
    {
      name: 'judge-check, whose replies all have such a usage',
      command: 'judge-check',
      folder: checks,
      answers: [{ score: 0, usage: 'refused' }],
      graded: gradedPairs,
      line: '3 calls: 30 input tokens, 3 output tokens, cost unknown',
      usage: {
        calls: 3,
        inputTokens: 30,
        outputTokens: 3,
        unknown: { cost: 3 },
      },
    },
    {
      name: 'judge, whose second reply has no count of its input tokens',
      command: 'judge',
      folder: 'output/judgments/tiny/test/judge',
      answers: [2, { score: 0, usage: 'uncounted' }],
      graded: ['q2 d1', 'q3 d1'],
      line: '2 calls: 10 input tokens (1 of 2 calls), 2 output tokens, $7.5e-7 (1 of 2 calls) at list price',
      usage: {
        calls: 2,
        inputTokens: 10,
        outputTokens: 2,
        cost: 7.5e-7,
        unknown: { inputTokens: 1, cost: 1 },
      },
    },
    {
      name: 'judge-check, whose counts of the input tokens are -5, 10.5 and NaN',
      command: 'judge-check',
      folder: checks,
      answers: [
        { score: 0, usage: 'negativeInput' },
        { score: 0, usage: 'fraction' },
        { score: 0, usage: 'notANumber' },
      ],
      graded: gradedPairs,
      line: '3 calls: input tokens unknown, 3 output tokens, $7.75e-7 (1 of 3 calls) at list price',
      usage: {
        calls: 3,
        outputTokens: 3,
        cost: 7.75e-7,
        unknown: { inputTokens: 3, cost: 2 },
      },
    },
    {
      name: 'judge, whose first reply has -1 output tokens and whose second has -5 input tokens',
      command: 'judge',
      folder: 'output/judgments/tiny/test/judge',
      answers: [
        { score: 0, usage: 'negativeOutput' },
        { score: 0, usage: 'negativeInput' },
      ],
      graded: ['q2 d1', 'q3 d1'],
      line: '2 calls: 10 input tokens (1 of 2 calls), 1 output token (1 of 2 calls), cost unknown',
      usage: {
        calls: 2,
        inputTokens: 10,
        outputTokens: 1,
        unknown: { inputTokens: 1, outputTokens: 1, cost: 2 },
      },
    },
  ] as const,
  ({ name, command, folder: written, answers, graded, line, usage }) =>
    test(`a paid grade whose tokens or cost are not known is kept, the line and the file say how many calls each sum covers, and the next one sends nothing: ${name}`, async () => {
      // Arrange
      await using folder = await root({
        'src/judges/judge.ts': judge({ batches: [answers, answers] }),
      });

      // Act
      const first = await capricious(
        command,
        'tiny-eval',
        '--root',
        folder.path,
      );
      // Without the lock the stage is stale, so only the grades that it holds
      // keep it from a second send.
      await rm(join(folder.path, 'capricious.lock.json'));
      const second = await capricious(
        command,
        'tiny-eval',
        '--root',
        folder.path,
      );

      // Assert
      assert.equal(first.exitCode, 0, first.stderr);
      assert.ok(first.lines.includes(line), first.stdout);
      assert.equal(second.exitCode, 0, second.stderr);
      assert.equal(await startedBatches(folder.path), 1);
      assert.deepEqual(await judgedPairs(folder.path, written), graded);
      const spent = await Array.fromAsync(
        glob(join(folder.path, written, '*.json')),
        async (path) => (await new JudgmentsFile(path).read()).usage,
      );
      assert.deepEqual(spent, [usage]);
    }),
);

void test('plan counts the pairs of a judge check before any system ran', async () => {
  // Arrange
  await using folder = await root();

  // Act
  const result = await capricious('plan', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(
    result.stdout,
    /^judge-check:tiny@test\/judge: hold \(manual\): .*; 3 pairs /m,
  );
});

void test('two evaluations that share a judge and a split: judge and judge-check of both send each pair once', async () => {
  // Arrange
  await using folder = await root({
    'src/evaluations/other-eval.ts': evaluation('{ other: only }', 2),
  });

  // Act
  const results = [];
  for (const name of ['tiny-eval', 'other-eval'])
    for (const command of ['judge-check', 'judge'])
      results.push(await capricious(command, name, '--root', folder.path));

  // Assert
  assert.deepEqual(
    results.map(({ exitCode, stderr }) => ({ exitCode, stderr })),
    results.map(() => ({ exitCode: 0, stderr: '' })),
  );
  assert.equal(await startedBatches(folder.path), 2);
  assert.deepEqual(await judgedPairs(folder.path, checks), gradedPairs);
  // The holes of the pool: d1 of the two queries that people graded another
  // document of.
  assert.deepEqual(
    await judgedPairs(folder.path, 'output/judgments/tiny/test/judge'),
    ['q2 d1', 'q3 d1'],
  );
});

void test('a judge check stays up to date and sends nothing after a system, the pool and the runs changed', async () => {
  // Arrange
  await using folder = await root();
  const checked = await capricious(
    'judge-check',
    'tiny-eval',
    '--root',
    folder.path,
  );
  assert.equal(checked.exitCode, 0, checked.stderr);
  await writeFile(join(folder.path, 'src/systems/only.ts'), returns('d2'));
  await writeFile(
    join(folder.path, 'src/evaluations/tiny-eval.ts'),
    evaluation('{ only, another: only }', 1),
  );
  const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.equal(ran.exitCode, 0, ran.stderr);

  // Act
  const planned = await capricious('plan', '--root', folder.path);
  const result = await capricious(
    'judge-check',
    'tiny-eval',
    '--root',
    folder.path,
  );

  // Assert
  assert.ok(
    planned.lines.includes(
      'judge-check:tiny@test/judge: hold (manual): up to date',
    ),
    planned.stdout,
  );
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await startedBatches(folder.path), 1);
});

void test('judge-check after people graded one more pair sends that pair alone', async () => {
  // Arrange
  await using folder = await root();
  const checked = await capricious(
    'judge-check',
    'tiny-eval',
    '--root',
    folder.path,
  );
  assert.equal(checked.exitCode, 0, checked.stderr);
  await writeFile(
    join(folder.path, 'data/qrels.json'),
    '{"q1":{"d1":2,"d3":0},"q2":{"d2":0},"q3":{"d3":1}}\n',
  );

  // Act
  const result = await capricious(
    'judge-check',
    'tiny-eval',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(
    result.lines.includes(
      '4 graded pairs: 3 checked with the same request, 1 to check',
    ),
    result.stdout,
  );
  assert.deepEqual(
    await judgedPairs(folder.path, checks),
    [...gradedPairs, 'q1 d3'].toSorted(),
  );
});

void test('judge-check after a kill in the middle of its results attaches to its batch although a system changed since, and writes one file that holds each pair once', async () => {
  // Arrange
  await using folder = await root({
    'src/judges/judge.ts': judge({ batches: [[2]], killedAfter: 2 }),
  });
  const killed = await capricious(
    'judge-check',
    'tiny-eval',
    '--root',
    folder.path,
  );
  assert.equal(killed.signal, 'SIGKILL', killed.stderr);
  await writeFile(
    join(folder.path, 'src/judges/judge.ts'),
    judge({ batches: [[2]] }),
  );
  await writeFile(join(folder.path, 'src/systems/only.ts'), returns('d3'));

  // Act
  const result = await capricious(
    'judge-check',
    'tiny-eval',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(
    result.lines.includes('judge: resumed with 2 of 3 requests answered'),
    result.stdout,
  );
  assert.equal(await startedBatches(folder.path), 1);
  const [file, ...more] = await readdir(join(folder.path, checks));
  if (file === undefined) throw new Error('The check wrote no file');
  assert.deepEqual(more, []);
  assert.deepEqual(await judgedPairs(folder.path, checks), gradedPairs);
  // A pair that is held twice has one grade in the file, and two calls.
  const { usage } = await new JudgmentsFile(
    join(folder.path, checks, file),
  ).read();
  assert.equal(usage.calls, gradedPairs.length);
});

void test('after a kill that left the answers of a judge check in its journal and no recorded batch, plan counts the failed pair alone, and judge-check keeps the answers and sends that pair', async () => {
  // Arrange
  await using folder = await root({
    'src/judges/judge.ts': judge({
      batches: [[2, 'failed', 2]],
      killedAfter: 3,
    }),
  });
  const killed = await capricious(
    'judge-check',
    'tiny-eval',
    '--root',
    folder.path,
  );
  assert.equal(killed.signal, 'SIGKILL', killed.stderr);
  await rm(
    join(
      folder.path,
      'output/.journal/tiny/test/judge-checks/judge.batch.json',
    ),
  );
  await writeFile(
    join(folder.path, 'src/judges/judge.ts'),
    judge({ batches: [[2], [1]] }),
  );

  // Act
  const planned = await capricious('plan', '--root', folder.path);
  const result = await capricious(
    'judge-check',
    'tiny-eval',
    '--root',
    folder.path,
  );

  // Assert
  assert.match(
    planned.stdout,
    /^judge-check:tiny@test\/judge: hold \(manual\): .*; 1 pairs? /m,
  );
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(
    result.lines.includes(
      '3 graded pairs: 2 checked with the same request, 1 to check',
    ),
    result.stdout,
  );
  assert.equal(await startedBatches(folder.path), 2);
  assert.deepEqual(await judgedPairs(folder.path, checks), gradedPairs);
});

void test('a collection that no one graded has no judge-check stage, and judge-check of its evaluation is refused in one line and sends nothing', async () => {
  // Arrange
  await using folder = await root({
    'src/collections/tiny.ts': collection('new NoGrades()'),
  });
  await rm(join(folder.path, 'data/qrels.json'));

  // Act
  const planned = await capricious('plan', '--root', folder.path);
  const result = await capricious(
    'judge-check',
    'tiny-eval',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(planned.exitCode, 0, planned.stderr);
  assert.match(planned.stdout, /^judge:tiny@test\/judge: /m);
  assert.doesNotMatch(planned.stdout, /^judge-check:/m);
  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(result.stdout, '');
  assert.equal(
    result.stderr,
    'capricious: no person graded a pair of the collection of tiny-eval, so judge-check has none to check its judge on\n',
  );
  await assert.rejects(readdir(join(folder.path, 'provider')), {
    code: 'ENOENT',
  });
});
