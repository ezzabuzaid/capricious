import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { test } from '@zukhruf/parameterized-test';

import { capricious } from './testing/capricious.ts';
import type { FakeBatchesOptions } from './testing/fake-batches.ts';
import { temporaryRoot } from './testing/temporary-root.ts';

// The judge of the root, on a FakeBatches whose batches are in provider/ at
// the root. Each batch is of one split, its answers in the order of the
// split's qrels.
function judge(batches: FakeBatchesOptions['batches']): string {
  return `import { fileURLToPath } from 'node:url';
import { Route, WaitForEnd } from '@zukhruf/batch';
import { UmbrelaJudge } from '@capricious/assessor';
import { FakeBatches } from '../../fake-batches.ts';

globalThis.fetch = async (url) => {
  throw new TypeError(\`this test reaches no network: \${url}\`);
};

const api = new FakeBatches({
  folder: fileURLToPath(new URL('../../provider', import.meta.url)),
  batches: ${JSON.stringify(batches)},
});

export default {
  prompt: new UmbrelaJudge(),
  sending: new WaitForEnd(new Route({ api, model: 'claude-haiku-5-5' })),
  sampling: { kind: 'fixed' },
};
`;
}

function collection(grades: string): string {
  return `import { fileURLToPath } from 'node:url';
import { BeirLayout } from '@zukhruf/evals/ranking';
import { DirFileSystem } from '@zukhruf/fs';
import { CollectionLoader, HumanGrades, NoGrades } from '@capricious/cli/collection';

export default new CollectionLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  (split) => new BeirLayout({ split }),
  ${grades},
  { ignoreIdenticalIds: false, splits: ['dev', 'test'] },
);
`;
}

// The check of tiny by the judge, with parts as TypeScript source.
function check(parts: string, rest = ''): string {
  return `import tiny from '../collections/tiny.ts';
import other from '../collections/other.ts';
import judge from '../judges/judge.ts';

export default { judge, parts: [${parts}]${rest} };
`;
}

function devPart(falsePositives: number, falseNegatives: number): string {
  return `{
  collection: tiny,
  split: 'dev',
  pass: {
    falsePositives: { atMost: ${falsePositives}, of: 3 },
    falseNegatives: { atMost: ${falseNegatives}, of: 2 },
  },
}`;
}

// Three known 0 and two known 1 on dev, of which devAnswers gets two of the
// known 0 and one of the known 1 wrong at the relevance level 2.
const qrels = {
  dev: 'query-id\tcorpus-id\tscore\nq1\td2\t0\nq1\td1\t1\nq2\td1\t0\nq2\td3\t0\nq3\td3\t1\n',
  test: 'query-id\tcorpus-id\tscore\nq2\td2\t1\nq3\td1\t0\n',
};
const devAnswers = [2, 3, 3, 1, 1];

const scale = "new HumanGrades({ relevance: 'binary', relevanceLevel: 2 })";

// A root that declares a check and no evaluation.
async function root(files: Readonly<Record<string, string>>) {
  return temporaryRoot({
    'package.json': '{"type":"module","private":true}\n',
    'fake-batches.ts': await readFile(
      new URL('./testing/fake-batches.ts', import.meta.url),
      'utf8',
    ),
    'data/corpus.jsonl': [
      '{"_id":"d1","title":"","text":"apple pie"}',
      '{"_id":"d2","title":"","text":"banana bread"}',
      '{"_id":"d3","title":"","text":"cherry tart"}',
      '',
    ].join('\n'),
    'data/queries.jsonl': [
      '{"_id":"q1","text":"apple"}',
      '{"_id":"q2","text":"banana"}',
      '{"_id":"q3","text":"cherry"}',
      '',
    ].join('\n'),
    'data/qrels/dev.tsv': qrels.dev,
    'data/qrels/test.tsv': qrels.test,
    'src/collections/tiny.ts': collection(scale),
    'src/collections/other.ts': collection('new NoGrades()'),
    'src/judges/judge.ts': judge([devAnswers]),
    ...files,
  });
}

// An evaluation of tiny by the judge, and a decision that holds test out, its
// change set.
const evaluationFiles = {
  'src/systems/only.ts': `export default async function only() {
  return {
    retrieve: async () => ({
      passages: [{ passage: { id: 'd1', source: 'd1', content: '' } }],
      failures: new Map(),
    }),
  };
}
`,
  'src/evaluations/tiny-eval.ts': `import { NormalizedDcg } from '@zukhruf/evals/ranking';
import tiny from '../collections/tiny.ts';
import judge from '../judges/judge.ts';
import only from '../systems/only.ts';

export default {
  collection: tiny,
  systems: { only, again: only },
  depth: 3,
  pool: { depth: 3 },
  judge,
  measures: [new NormalizedDcg({ k: 10 })],
};
`,
};
const decisionFile = {
  'src/decisions/pick.ts': `import evaluation from '../evaluations/tiny-eval.ts';

export default {
  evaluation,
  selection: 'dev',
  confirm: {
    splits: ['test'],
    baseline: 'only',
    change: 'again',
    rule: { success: ['nDCG@10'], guardrails: [], secondaries: [] },
  },
  test: { resamples: 200, seed: 1 },
};
`,
};

// The batches that the provider was asked to start, none before the first.
async function startedBatches(root: string): Promise<number> {
  return (await readdir(root)).includes('provider')
    ? (await readdir(join(root, 'provider'))).length
    : 0;
}

const failedLines = [
  'tiny@dev: fail, false positives 2 of 3, at most 1; false negatives 1 of 2, at most 1',
  'same-work: fail',
];

function assertLines(
  result: Awaited<ReturnType<typeof capricious>>,
  lines: readonly string[],
): void {
  assert.deepEqual(
    lines.filter((line) => !result.lines.includes(line)),
    [],
    result.stdout + result.stderr,
  );
}

void test('judge-check of a check whose judge makes as many mistakes as each mark allows prints the pass, writes it and exits 0, on a root with no evaluation', async () => {
  // Arrange
  await using folder = await root({
    'src/checks/same-work.ts': check(devPart(2, 1)),
  });

  // Act
  const result = await capricious(
    'judge-check',
    'same-work',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, '');
  assertLines(result, [
    '5 graded pairs: 0 checked with the same request, 5 to check',
    'tiny@dev: pass, false positives 2 of 3, at most 2; false negatives 1 of 2, at most 1',
    'same-work: pass',
  ]);
  const written: unknown = JSON.parse(
    await readFile(join(folder.path, 'output/checks/same-work.json'), 'utf8'),
  );
  assert.partialDeepStrictEqual(written, {
    kind: 'decided',
    passes: true,
    parts: [
      {
        collection: 'tiny',
        split: 'dev',
        marks: [
          { mistake: 'falsePositives', wrong: 2, atMost: 2, of: 3 },
          { mistake: 'falseNegatives', wrong: 1, atMost: 1, of: 2 },
        ],
      },
    ],
  });
});

void test('judge-check of a check exits 3 when one part is over its mark and a later part is within its own, and the next one sends nothing and gives the same verdict once', async () => {
  // Arrange
  await using folder = await root({
    'src/checks/same-work.ts': check(
      `${devPart(1, 1)}, { collection: tiny, split: 'test', pass: { falsePositives: { atMost: 0, of: 1 } } }`,
    ),
    'src/judges/judge.ts': judge([devAnswers, [2, 0]]),
  });
  const lines = [
    ...failedLines,
    'tiny@test: pass, false positives 0 of 1, at most 0',
  ];

  // Act
  const first = await capricious(
    'judge-check',
    'same-work',
    '--root',
    folder.path,
  );
  const started = await startedBatches(folder.path);
  const second = await capricious(
    'judge-check',
    'same-work',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(first.exitCode, 3, first.stderr);
  assert.equal(first.stderr, '');
  assertLines(first, lines);
  assert.equal(second.exitCode, 3, second.stderr);
  assertLines(second, lines);
  assert.equal(
    second.lines.filter((line) => line === 'same-work: fail').length,
    1,
  );
  assert.deepEqual([started, await startedBatches(folder.path)], [2, 2]);
});

void test('judge-check of a check one of whose pairs failed has no verdict, says how many pairs hold a grade and exits 1', async () => {
  // Arrange
  await using folder = await root({
    'src/checks/same-work.ts': check(devPart(2, 1)),
    'src/judges/judge.ts': judge([[2, 3, 3, 1, 'failed']]),
  });

  // Act
  const result = await capricious(
    'judge-check',
    'same-work',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(
    result.stderr,
    'capricious: same-work has no verdict: 4 of its 5 pairs hold a grade of the judge\n',
  );
  assert.doesNotMatch(result.stdout, /^same-work: (pass|fail)$/m);
});

void test('judge-check of a check one of whose pairs failed in a part before the last has no verdict, and counts the pairs of each part', async () => {
  // Arrange
  await using folder = await root({
    'src/checks/same-work.ts': check(
      `${devPart(2, 1)}, { collection: tiny, split: 'test', pass: { falsePositives: { atMost: 0, of: 1 } } }`,
    ),
    'src/judges/judge.ts': judge([
      [2, 3, 3, 1, 'failed'],
      [2, 0],
    ]),
  });

  // Act
  const result = await capricious(
    'judge-check',
    'same-work',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(
    result.stderr,
    'capricious: same-work has no verdict: 6 of its 7 pairs hold a grade of the judge\n',
  );
  assert.doesNotMatch(result.stdout, /^same-work: (pass|fail)$/m);
});

void test('judge-check of a check whose second mark on its second part does not fit the data is refused, names that mark, and sends nothing', async () => {
  // Arrange
  await using folder = await root({
    'src/checks/same-work.ts': check(
      `${devPart(2, 1)}, { collection: tiny, split: 'test', pass: { falsePositives: { atMost: 0, of: 1 }, falseNegatives: { atMost: 1, of: 2 } } }`,
    ),
    'src/judges/judge.ts': judge([devAnswers, [2, 0]]),
  });

  // Act
  const result = await capricious(
    'judge-check',
    'same-work',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(
    result.stderr,
    `capricious: ${join(folder.path, 'src/checks/same-work.ts')} has 1 problem:\n- parts.1.pass.falseNegatives.of: is 2, and tiny@test holds 1 pairs that people graded 1\n`,
  );
  assert.equal(await startedBatches(folder.path), 0);
});

void test('judge-check of a check whose mark is of another number of pairs than the data holds is refused, names the mark, and sends nothing', async () => {
  // Arrange
  await using folder = await root({
    'src/checks/same-work.ts': check(devPart(2, 1)),
    'data/qrels/dev.tsv': `${qrels.dev}q3\td1\t0\n`,
  });

  // Act
  const result = await capricious(
    'judge-check',
    'same-work',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(result.stdout, '');
  assert.equal(
    result.stderr,
    `capricious: ${join(folder.path, 'src/checks/same-work.ts')} has 1 problem:\n- parts.0.pass.falsePositives.of: is 3, and tiny@dev holds 4 pairs that people graded 0\n`,
  );
  assert.equal(await startedBatches(folder.path), 0);
});

void test('a mark that changes after the check decides again on the grades that are paid already, and sends nothing', async () => {
  // Arrange
  await using folder = await root({
    'src/checks/same-work.ts': check(devPart(1, 1)),
  });
  const failed = await capricious(
    'judge-check',
    'same-work',
    '--root',
    folder.path,
  );
  assert.equal(failed.exitCode, 3, failed.stderr);
  await writeFile(
    join(folder.path, 'src/checks/same-work.ts'),
    check(devPart(2, 1)),
  );

  // Act
  const result = await capricious(
    'judge-check',
    'same-work',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assertLines(result, [
    'judge-check:tiny@dev/judge: up to date',
    'check:same-work: done',
    'same-work: pass',
  ]);
  assert.equal(await startedBatches(folder.path), 1);
});

void test('a query against itself, graded before its collection ignored identical ids, counts in neither the verdict nor the agreement', async () => {
  // Arrange: the judge gets the known 0 of d1 against itself wrong, and every
  // other pair right.
  await using folder = await root({
    ...evaluationFiles,
    'data/queries.jsonl': [
      '{"_id":"d1","text":"apple"}',
      '{"_id":"q2","text":"banana"}',
      '',
    ].join('\n'),
    'data/qrels/dev.tsv':
      'query-id\tcorpus-id\tscore\nd1\td1\t0\nd1\td2\t0\nq2\td2\t1\n',
    'data/qrels/test.tsv': 'query-id\tcorpus-id\tscore\nq2\td2\t1\n',
    'src/judges/judge.ts': judge([[3, 0, 3]]),
    'src/checks/same-work.ts': check(
      "{ collection: tiny, split: 'dev', pass: { falsePositives: { atMost: 0, of: 2 } } }",
    ),
  });
  const before = await capricious(
    'judge-check',
    'same-work',
    '--root',
    folder.path,
  );
  assert.equal(before.exitCode, 3, before.stderr);
  await writeFile(
    join(folder.path, 'src/collections/tiny.ts'),
    collection(scale).replace(
      'ignoreIdenticalIds: false',
      'ignoreIdenticalIds: true',
    ),
  );
  await writeFile(
    join(folder.path, 'src/checks/same-work.ts'),
    check(
      "{ collection: tiny, split: 'dev', pass: { falsePositives: { atMost: 0, of: 1 } } }",
    ),
  );

  // Act
  const result = await capricious(
    'judge-check',
    'same-work',
    '--root',
    folder.path,
  );
  const agreed = await capricious(
    'repro',
    'agreement:tiny@dev/judge',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  assertLines(result, [
    '2 graded pairs: 2 checked with the same request, 0 to check',
    'tiny@dev: pass, false positives 0 of 1, at most 0',
    'same-work: pass',
  ]);
  assert.equal(agreed.exitCode, 0, agreed.stderr);
  const agreement: unknown = JSON.parse(
    await readFile(
      join(folder.path, 'output/agreements/tiny/dev/judge.json'),
      'utf8',
    ),
  );
  assert.partialDeepStrictEqual(agreement, { pairs: 2 });
  assert.equal(await startedBatches(folder.path), 1);
});

void test('a part with no mark is reported and decides nothing: the check passes although the judge gets each of its pairs wrong', async () => {
  // Arrange
  await using folder = await root({
    'src/checks/same-work.ts': check(
      `${devPart(2, 1)}, { collection: tiny, split: 'test' }`,
    ),
    'src/judges/judge.ts': judge([devAnswers, [0, 3]]),
  });

  // Act
  const result = await capricious(
    'judge-check',
    'same-work',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assertLines(result, ['tiny@test: no pass mark', 'same-work: pass']);
  assert.match(
    result.stdout,
    /^tiny@test: no pass mark\n {2}2 pairs, .*\n {2}true positive rate .* 2 0\.0%.*; false positive rate .* 2 100\.0%/m,
  );
});

void test('a check with a part on a split that a decision holds out does not load, and names the part and the decision', async () => {
  // Arrange
  await using folder = await root({
    ...evaluationFiles,
    ...decisionFile,
    'src/checks/same-work.ts': check(
      `${devPart(2, 1)}, { collection: tiny, split: 'test' }`,
    ),
  });

  // Act
  const result = await capricious(
    'judge-check',
    'same-work',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(
    result.stderr,
    `${join(folder.path, 'src/checks/same-work.ts')} has 1 problem:\n- parts.1.split: test is held out by decision pick, ${join(folder.path, 'src/decisions/pick.ts')}: a judge is checked on a split that no decision holds out\ncapricious: 1 of 1 checks do not load\n`,
  );
  assert.equal(await startedBatches(folder.path), 0);
});

void test('judge-check of an evaluation whose decision has set its change sends the pairs of the selection split and none of the held-out split', async () => {
  // Arrange
  await using folder = await root({ ...evaluationFiles, ...decisionFile });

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
    await readdir(join(folder.path, 'output/judge-checks/tiny')),
    ['dev'],
  );
  assert.equal(await startedBatches(folder.path), 1);
});

void test('a split that was checked before a decision held it out keeps the check that was paid, and has no judge-check and no agreement stage once the change is set', async () => {
  // Arrange: people graded one more pair of the split since, so a judge check
  // of it would send that pair.
  await using folder = await root({
    ...evaluationFiles,
    'src/judges/judge.ts': judge([devAnswers, [2, 0], [1]]),
  });
  const paid = await capricious(
    'judge-check',
    'tiny-eval',
    '--root',
    folder.path,
  );
  assert.equal(paid.exitCode, 0, paid.stderr);
  const checks = join(folder.path, 'output/judge-checks/tiny/test/judge');
  const kept = async () =>
    Promise.all(
      (await readdir(checks)).map(async (name) => ({
        name,
        text: await readFile(join(checks, name), 'utf8'),
      })),
    );
  const before = await kept();
  assert.equal(before.length, 1);
  await mkdir(join(folder.path, 'src/decisions'));
  await writeFile(
    join(folder.path, 'src/decisions/pick.ts'),
    decisionFile['src/decisions/pick.ts'],
  );
  await writeFile(
    join(folder.path, 'data/qrels/test.tsv'),
    `${qrels.test}q1\td3\t0\n`,
  );

  // Act
  const planned = await capricious('plan', '--root', folder.path);
  const drawn = await capricious('dag', '--root', folder.path);
  const every = await capricious('repro', '--root', folder.path);
  const checked = await capricious(
    'judge-check',
    'tiny-eval',
    '--root',
    folder.path,
  );
  const named = [
    await capricious(
      'repro',
      'judge-check:tiny@test/judge',
      '--root',
      folder.path,
    ),
    await capricious(
      'repro',
      'agreement:tiny@test/judge',
      '--root',
      folder.path,
    ),
  ];

  // Assert
  const whole = [planned, drawn, every, checked];
  for (const { exitCode, stdout, stderr } of whole) {
    assert.equal(exitCode, 0, stderr);
    assert.doesNotMatch(stdout, /(judge-check|agreement):tiny@test/);
  }
  assert.match(planned.stdout, /^judge:tiny@test\/judge: hold \(manual\): /m);
  for (const { exitCode, stderr } of named) {
    assert.equal(exitCode, 1);
    assert.match(stderr, /^capricious: no stage is named /);
  }
  for (const { stdout, stderr } of [...whole, ...named])
    assert.doesNotMatch(stdout + stderr, /run capricious judge-check/);
  assert.equal(await startedBatches(folder.path), 2);
  assert.deepEqual(await kept(), before);
});

void test('plan counts the pairs of a check, and repro brings its verdict up to date, holds its judge and sends nothing', async () => {
  // Arrange
  await using folder = await root({
    'src/checks/same-work.ts': check(devPart(2, 1)),
  });

  // Act
  const planned = await capricious('plan', 'same-work', '--root', folder.path);
  const every = await capricious('repro', '--root', folder.path);
  const verdict = await capricious(
    'repro',
    'check:same-work',
    '--root',
    folder.path,
  );
  const paid = await capricious(
    'repro',
    'judge-check:tiny@dev/judge',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(planned.exitCode, 0, planned.stderr);
  assert.match(
    planned.stdout,
    /^judge-check:tiny@dev\/judge: hold \(manual\): .*; 5 pairs .*\ncheck:same-work: run \(automatic\): /m,
  );
  assert.equal(every.exitCode, 0, every.stderr);
  assertLines(every, [
    'same-work: no verdict: 0 of 5 pairs hold a grade',
    'manual stages held: judge-check:tiny@dev/judge',
  ]);
  assert.equal(verdict.exitCode, 0, verdict.stderr);
  assert.equal(paid.exitCode, 1, paid.stdout);
  assert.equal(
    paid.stderr,
    'capricious: judge-check:tiny@dev/judge would send 5 requests, which repro never does; run capricious judge-check same-work\n',
  );
  assert.equal(await startedBatches(folder.path), 0);
});

void test('repro of a check whose judge fails exits 0 and plan --check passes after it', async () => {
  // Arrange
  await using folder = await root({
    'src/checks/same-work.ts': check(devPart(1, 1)),
  });
  const failed = await capricious(
    'judge-check',
    'same-work',
    '--root',
    folder.path,
  );
  assert.equal(failed.exitCode, 3, failed.stderr);
  await writeFile(
    join(folder.path, 'src/checks/same-work.ts'),
    check(devPart(0, 1)),
  );

  // Act
  const result = await capricious('repro', '--root', folder.path);
  const checked = await capricious('plan', '--check', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assertLines(result, ['same-work: fail']);
  assert.equal(checked.exitCode, 0, checked.stderr);
  assert.equal(await startedBatches(folder.path), 1);
});

void test('repro of a root whose check no longer fits the data exits 1 after it brought the comparison and its report up to date', async () => {
  // Arrange
  await using folder = await root({
    ...evaluationFiles,
    'src/comparisons/only-vs-again.ts': `import evaluation from '../evaluations/tiny-eval.ts';

export default {
  evaluation,
  split: 'dev',
  design: { kind: 'all-pairs', systems: ['only', 'again'], measures: ['nDCG@10'] },
  test: { resamples: 200, seed: 1 },
};
`,
    'src/checks/same-work.ts': check(devPart(2, 1)),
    'data/qrels/dev.tsv': `${qrels.dev}q3\td1\t0\n`,
  });

  // Act
  const result = await capricious('repro', '--root', folder.path);
  const compared = await capricious(
    'plan',
    'only-vs-again',
    '--check',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.match(result.stderr, /parts\.0\.pass\.falsePositives\.of: is 3, /);
  assert.equal(compared.exitCode, 0, compared.stderr);
  assertLines(compared, [
    'compare:only-vs-again: skip (automatic): up to date',
    'report:only-vs-again: skip (automatic): up to date',
  ]);
});

void test.each(
  [
    { of: 'the root', args: ['repro'] },
    { of: 'the check', args: ['repro', 'check:same-work'] },
  ] as const,
  ({ of, args }) =>
    test(`one repro of ${of} after a kill that left every paid reply in the journal and no recorded batch ends with the verdict of those replies, and plan --check passes after it`, async () => {
      // Arrange
      await using folder = await root({
        'src/checks/same-work.ts': check(devPart(2, 1)),
        'src/judges/judge.ts': judge([devAnswers]).replace(
          'batches: ',
          'killedAfter: 5,\n  batches: ',
        ),
      });
      const killed = await capricious(
        'judge-check',
        'same-work',
        '--root',
        folder.path,
      );
      assert.equal(killed.signal, 'SIGKILL', killed.stderr);
      await rm(
        join(
          folder.path,
          'output/.journal/tiny/dev/judge-checks/judge.batch.json',
        ),
      );
      await writeFile(
        join(folder.path, 'src/judges/judge.ts'),
        judge([devAnswers]),
      );

      // Act
      const result = await capricious(...args, '--root', folder.path);
      const checked = await capricious(
        'plan',
        '--check',
        '--root',
        folder.path,
      );

      // Assert
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(
        result.lines.findLast((line) => line.startsWith('same-work: ')),
        'same-work: pass',
        result.stdout,
      );
      assert.equal(checked.exitCode, 0, checked.stderr);
      assert.equal(await startedBatches(folder.path), 1);
    }),
);

void test('repro after a comment in the judge file brings the judge check up to date without a send, and says once that a run is up to date', async () => {
  // Arrange
  await using folder = await root({
    ...evaluationFiles,
    'src/checks/same-work.ts': check(devPart(2, 1)),
  });
  const checked = await capricious(
    'judge-check',
    'same-work',
    '--root',
    folder.path,
  );
  assert.equal(checked.exitCode, 0, checked.stderr);
  const first = await capricious('repro', '--root', folder.path);
  assert.equal(first.exitCode, 0, first.stderr);
  await writeFile(
    join(folder.path, 'src/judges/judge.ts'),
    `${judge([devAnswers])}// a comment\n`,
  );

  // Act
  const result = await capricious('repro', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assertLines(result, ['judge-check:tiny@dev/judge: done']);
  assert.equal(
    result.lines.filter((line) => line === 'run:tiny@dev/only: up to date')
      .length,
    1,
    result.stdout,
  );
  assert.equal(await startedBatches(folder.path), 1);
});

void test('a check and an evaluation that ask one judge for one split send its pairs once', async () => {
  // Arrange
  await using folder = await root({
    ...evaluationFiles,
    'src/checks/same-work.ts': check(devPart(2, 1)),
    'src/judges/judge.ts': judge([devAnswers, [2, 0]]),
  });

  // Act
  const checked = await capricious(
    'judge-check',
    'same-work',
    '--root',
    folder.path,
  );
  const reported = await capricious(
    'judge-check',
    'tiny-eval',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(checked.exitCode, 0, checked.stderr);
  assert.equal(reported.exitCode, 0, reported.stderr);
  assertLines(reported, [
    'judge-check:tiny@dev/judge: up to date',
    '2 graded pairs: 0 checked with the same request, 2 to check',
  ]);
  assert.equal(await startedBatches(folder.path), 2);
});

void test('the lower budget of a check stops the batch of a split that it shares with an evaluation of no budget', async () => {
  // Arrange
  await using folder = await root({
    ...evaluationFiles,
    'src/judges/judge.ts': judge([devAnswers]).replace(
      "model: 'claude-haiku-5-5'",
      "model: 'claude-haiku-5-5', counter: { count: async ({ requests }) => new Map(requests.map(({ id }) => [id, { inputTokens: 1_000_000, maxOutputTokens: 1 }])) }",
    ),
    'src/checks/same-work.ts': check(devPart(2, 1), ', budget: 0.0001'),
  });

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
    /above the budget of \$0\.0001 that \S*src\/checks\/same-work\.ts declares; nothing was sent\n$/,
  );
  assert.equal(await startedBatches(folder.path), 0);
});

void test.each(
  [
    ['run', 'evaluation'],
    ['score', 'evaluation'],
    ['judge', 'evaluation'],
    ['compare', 'comparison'],
    ['confirm', 'decision'],
  ] as const,
  ([command, noun]) =>
    test(`${command} of a check is refused, as it is no ${noun}`, async () => {
      // Arrange
      await using folder = await root({
        'src/checks/same-work.ts': check(devPart(2, 1)),
      });

      // Act
      const result = await capricious(
        command,
        'same-work',
        '--root',
        folder.path,
      );

      // Assert
      assert.equal(result.exitCode, 1, result.stdout);
      assert.match(
        result.stderr,
        new RegExp(
          `^capricious: \\S+ has no ${noun} "same-work"; it has: none`,
        ),
      );
      assert.equal(await startedBatches(folder.path), 0);
    }),
);

void test('judge-check of a name that is no evaluation and no check lists the names of both', async () => {
  // Arrange
  await using folder = await root({
    ...evaluationFiles,
    'src/checks/same-work.ts': check(devPart(2, 1)),
  });

  // Act
  const result = await capricious(
    'judge-check',
    'same-wrok',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(
    result.stderr,
    `capricious: ${join(folder.path, 'src')} has no evaluation and no check "same-wrok"; it has: tiny-eval, same-work\n`,
  );
});

void test('list shows the judge, the parts and the marks of a check', async () => {
  // Arrange
  await using folder = await root({
    'src/checks/same-work.ts': check(
      `${devPart(2, 1)}, { collection: tiny, split: 'test' }`,
    ),
  });

  // Act
  const result = await capricious('list', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assertLines(result, [
    'same-work  judge judge  parts tiny@dev (false positives at most 2 of 3; false negatives at most 1 of 2), tiny@test (no pass mark)',
  ]);
});

void test.each<{
  readonly name: string;
  readonly source: string;
  readonly problem: string;
  readonly files?: Readonly<Record<string, string>>;
}>(
  [
    {
      name: 'a part on a split that its collection does not have',
      source: check(`${devPart(2, 1)}, { collection: tiny, split: 'train' }`),
      problem:
        'parts.1.split: the collection has no split "train"; it has: dev, test',
    },
    {
      name: 'a part on a collection that no one graded',
      source: check(`${devPart(2, 1)}, { collection: other, split: 'dev' }`),
      problem:
        'parts.1.collection: has NoGrades, so it holds no known answer to check a judge on',
    },
    {
      name: 'a mark on a graded collection',
      source: check(devPart(2, 1)),
      files: {
        'src/collections/tiny.ts': collection(
          "new HumanGrades({ relevance: 'graded' })",
        ),
      },
      problem:
        'parts.0.pass: counts wrong answers, and the collection is graded, so no one level says which answers are wrong: a mark needs a binary collection',
    },
    {
      name: 'a mark with no count',
      source: check(
        "{ collection: tiny, split: 'dev', pass: { falsePositives: { atMost: 1 } } }",
      ),
      problem:
        'parts.0.pass.falsePositives.of: Invalid input: expected number, received undefined',
    },
    {
      name: 'a pass that names no mark',
      source: check("{ collection: tiny, split: 'dev', pass: {} }"),
      problem:
        'parts.0.pass: names no mark: declare falsePositives, falseNegatives or both, or leave pass out of a part that is only reported',
    },
    {
      name: 'a mark that no judge could fail',
      source: check(devPart(3, 1)),
      problem:
        'parts.0.pass.falsePositives.atMost: is not below of, so the judge could never fail it',
    },
    {
      name: 'no mark at all',
      source: check("{ collection: tiny, split: 'dev' }"),
      problem:
        'parts: none has a pass mark, so the check could never fail: capricious judge-check <evaluation> reports on a judge with no mark',
    },
    {
      name: 'one split twice',
      source: check(`${devPart(2, 1)}, { collection: tiny, split: 'dev' }`),
      problem: 'parts: names tiny@dev twice',
    },
    {
      name: 'a system',
      source: check(devPart(2, 1), ', systems: {}'),
      problem: 'the default export: Unrecognized key: "systems"',
    },
    {
      name: 'a budget and a judge that counts nothing',
      source: check(devPart(2, 1), ', budget: 1'),
      problem:
        'budget: needs a judge whose every route has a counter, such as AnthropicTokenCounter of @zukhruf/batch/anthropic: without one the cost of a batch is not known before it is paid, so the budget cannot be kept',
    },
    {
      name: 'a judge that no file of judges/ exports',
      source: check(devPart(2, 1)).replace(
        '{ judge,',
        '{ judge: { ...judge },',
      ),
      problem: 'judge: is not the default export of a file in judges/',
    },
    {
      name: 'a relevance level that the judge cannot give',
      source: check(devPart(2, 1)),
      files: {
        'src/collections/tiny.ts': collection(
          "new HumanGrades({ relevance: 'binary', relevanceLevel: 9 })",
        ),
      },
      problem:
        'parts.0.collection.grades.scale.relevanceLevel: is 9, not a grade of the judge above its least: 1, 2, 3',
    },
  ],
  ({ name, source, problem, files }) =>
    test(`a check with ${name} does not load, and the problem names its field`, async () => {
      // Arrange
      await using folder = await root({
        ...files,
        'src/checks/same-work.ts': source,
      });

      // Act
      const result = await capricious('list', '--root', folder.path);

      // Assert
      assert.equal(result.exitCode, 1, result.stdout);
      assert.equal(
        result.stderr,
        `${join(folder.path, 'src/checks/same-work.ts')} has 1 problem:\n- ${problem}\ncapricious: 1 of 1 checks do not load\n`,
      );
    }),
);

void test('a check with the name of an evaluation does not load, and names the file of the evaluation', async () => {
  // Arrange
  await using folder = await root({
    ...evaluationFiles,
    'src/checks/tiny-eval.ts': check(devPart(2, 1)),
  });

  // Act
  const result = await capricious('list', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(
    result.stderr,
    `${join(folder.path, 'src/checks/tiny-eval.ts')} has 1 problem:\n- the file's name: is the name of an evaluation too, ${join(folder.path, 'src/evaluations/tiny-eval.ts')}\ncapricious: 1 of 1 checks do not load\n`,
  );
});
