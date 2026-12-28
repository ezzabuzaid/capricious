import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import { DirFileSystem } from '@zukhruf/fs';
import { test } from '@zukhruf/parameterized-test';
import { z } from 'zod';

import { capricious } from './testing/capricious.ts';
import { DecisionRecords } from './testing/decision-records.ts';
import { git } from './testing/git.ts';
import { lockedStages } from './testing/lock.ts';
import {
  finds,
  provenSlice,
  slicedEvaluation,
  slicedRoot,
} from './testing/sliced-root.ts';

const evaluationFile = 'src/evaluations/tiny-eval.ts';
const slicedFiles = (slices = provenSlice) => ({
  [evaluationFile]: slicedEvaluation(slices),
});
const declare = (root: string, slices?: string) =>
  writeFile(join(root, evaluationFile), slicedEvaluation(slices));

// With no judge, the grades are those of people alone.
const withoutJudge = (slices: string) => ({
  [evaluationFile]: slicedEvaluation(slices).replace(
    '  pool: { depth: 3 },\n  judge,\n',
    '',
  ),
});

const slice = (
  document: string,
  { name = 'proven', query = '{ proven: true }' } = {},
) =>
  `[new PairSlice({ name: '${name}', query: ${query}, document: ${document} })]`;
const emptySlice = slice('{ proven: false }', { query: '{ proven: false }' });

async function run(root: string, ...command: readonly string[]) {
  const { stdout, stderr, exitCode } = await capricious(
    ...command,
    '--root',
    root,
  );
  // The table has colours with FORCE_COLOR set, as under Nx.
  const plain = (text: string) =>
    stripVTControlCharacters(text)
      .replaceAll(relative(process.cwd(), root), '<root>')
      .replaceAll(root, '<root>');
  return { exitCode, stdout: plain(stdout), stderr: plain(stderr) };
}

// Every command must end well (3 is a decision that does not ship), so a test
// reads what the last one printed.
async function runAll(
  root: string,
  ...commands: readonly (readonly string[])[]
): Promise<string> {
  let printed = '';
  for (const command of commands) {
    const { stdout, stderr, exitCode } = await run(root, ...command);
    assert.ok(
      exitCode === 0 || exitCode === 3,
      `${command.join(' ')}: ${stderr}`,
    );
    printed = stdout;
  }
  return printed;
}

const judged = [
  ['judge', 'tiny-eval'],
  ['judge-check', 'tiny-eval'],
] as const;
// The report runs the score and the comparison first.
const everyStage = [...judged, ['report', 'pair']] as const;

const plan = z.object({
  steps: z.array(
    z.object({
      stage: z.string(),
      action: z.string(),
      status: z.object({ state: z.string() }).optional(),
    }),
  ),
});

async function staleStages(root: string): Promise<string[]> {
  const { stdout } = await run(root, 'plan', '--json');
  return plan
    .parse(JSON.parse(stdout))
    .steps.filter(
      ({ action, status }) => action === 'run' || status?.state === 'stale',
    )
    .map(({ stage }) => stage)
    .toSorted();
}

async function filesUnder(folder: string): Promise<Record<string, string>> {
  const entries = await readdir(folder, {
    recursive: true,
    withFileTypes: true,
  });
  const paths = entries
    .filter((entry) => entry.isFile())
    .map(({ parentPath, name }) => join(parentPath, name))
    .toSorted();
  return Object.fromEntries(
    await Promise.all(
      paths.map(
        async (path) =>
          [relative(folder, path), await readFile(path, 'utf8')] as const,
      ),
    ),
  );
}

const json = async (path: string): Promise<unknown> =>
  JSON.parse(await readFile(path, 'utf8'));

const scoresFile = (
  system: string,
  measures: Readonly<Record<string, readonly number[]>>,
  queries: readonly string[],
) =>
  [
    `runid\tall\t${system}`,
    ...Object.entries(measures).flatMap(([measure, values]) => [
      ...values.map(
        (value, at) => `${measure}\t${String(queries[at])}\t${value}`,
      ),
      `${measure}\tall\t${values.reduce((sum, value) => sum + value, 0) / values.length}`,
    ]),
    '',
  ].join('\n');

// What the code before slices wrote and printed on the root of slicedRoot: the
// stages' definitions, the scores files and the lines of the score stage.
const definitionsBefore = {
  'agreement:tiny@dev/judge':
    'sha256:ebbab5d7fbf174a3b645661a8e85a95101c564b0b6891aaa3d305c15e395b9d1',
  'compare:pair':
    'sha256:f0a479e8a923dfc67f9b092462c6336ce30fa8b064b0014cea2ba76eb004cead',
  'confirm:pick@test':
    'sha256:5b32792dc0d0c3c5f0cc2abff84b2ae0cc1164bb4c50cee789c7c0a5780d9bac',
  'judge-check:tiny@dev/judge':
    'sha256:2553d72db4088ac51198ebba5a845421c8f885247a3551ecda5a9478d0aa1190',
  'judge:tiny@dev/judge':
    'sha256:55331a9cd93d50d659e6599009532e9e7127c1860c4620460615ae5369626ea4',
  'judge:tiny@test/judge':
    'sha256:e671e4c5d5aade75b92b8721bffaa5245a787e44e1c3d96d6a64525afd89f7f9',
  'report:pair':
    'sha256:e693581d79c760cee40a7975dc1e39c1cfaa8ece0204c15f45182de02eaa621f',
  'run:tiny@dev/first':
    'sha256:9ef1ac67e529ff5fcd85079e9c8aec398054bb0d0ea29f3ea21f2e853804bf11',
  'run:tiny@dev/second':
    'sha256:9ef1ac67e529ff5fcd85079e9c8aec398054bb0d0ea29f3ea21f2e853804bf11',
  'run:tiny@test/first':
    'sha256:5bf7c369471be294203ea74af0e8e87d712a4185f64b2302f29806dd6864db84',
  'run:tiny@test/second':
    'sha256:5bf7c369471be294203ea74af0e8e87d712a4185f64b2302f29806dd6864db84',
  'score:tiny-eval@dev':
    'sha256:5593c6045244192d4873f3acef4f813fe1557b5e4f15552daa8b8a2b5d79a21c',
};
const devQueries = ['q1', 'q2', 'q3', 'q4'];
const allGraded = { 'Unjudged@3': [0, 0, 0, 0] };
const scoresBefore = {
  'first.txt': scoresFile(
    'first',
    {
      'nDCG@10': [0.9197207891481876, 1, 0.6309297535714575, 0.5],
      'Success@1': [1, 1, 0, 0],
    },
    devQueries,
  ),
  'second.txt': scoresFile(
    'second',
    {
      'nDCG@10': [1, 0.6309297535714575, 0, 1],
      'Success@1': [1, 0, 0, 1],
    },
    devQueries,
  ),
  'unjudged/first.txt': scoresFile('first', allGraded, devQueries),
  'unjudged/second.txt': scoresFile('second', allGraded, devQueries),
};
const printedBefore = `score:tiny-eval@dev: running
┌─────────┬─────────┬───────────┐
│ (index) │ nDCG@10 │ Success@1 │
├─────────┼─────────┼───────────┤
│ first   │ 0.7627  │ 0.5       │
│ second  │ 0.6577  │ 0.5       │
└─────────┴─────────┴───────────┘
<root>/output/scores/tiny-eval/dev/first.txt: 2 measures
<root>/output/scores/tiny-eval/dev/second.txt: 2 measures
<root>/output/scores/tiny-eval/dev/unjudged/first.txt: Unjudged@3
<root>/output/scores/tiny-eval/dev/unjudged/second.txt: Unjudged@3
`;

const counts =
  '1 of 4 queries, 3 of 16 judged pairs, 1 relevant; 1 proven query has no relevant pair in it; a null leaves 1 query and 1 document unknown';
const sliceCounts = {
  queries: { scored: 1, of: 4, withoutRelevant: 1, unknown: 1 },
  pairs: { judged: 3, of: 16, relevant: 1 },
  documents: { matching: 3, of: 5, unknown: 1 },
};

void test.each(
  [
    {
      refused: 'a value that is not a PairSlice',
      slices: "[{ name: 'proven' }]",
      problem: /^- slices\.0: is not a PairSlice /m,
    },
    {
      refused: 'two slices of one name',
      slices: `[...${slice('{ proven: true }')}, ...${slice('{ proven: false }')}]`,
      problem: /^- slices: names proven twice: /m,
    },
    {
      refused: 'a name that no system could have',
      slices: slice('{ proven: true }', { name: 'a b' }),
      problem: /^- slices\.0\.name: is "a b", /m,
    },
  ],
  ({ refused, slices, problem }) =>
    test(`an evaluation with ${refused} does not load, and one line names it`, async () => {
      // Arrange
      await using folder = await slicedRoot(slicedFiles(slices));

      // Act
      const { exitCode, stderr } = await run(folder.path, 'plan');

      // Assert
      assert.equal(exitCode, 1);
      assert.match(stderr, /src\/evaluations\/tiny-eval\.ts has 1 problem:/);
      assert.match(stderr, problem);
    }),
);

void test.each(
  [
    { declared: 'no slices', slices: undefined },
    { declared: 'an empty list of slices', slices: '[]' },
  ],
  ({ declared, slices }) =>
    test(`an evaluation with ${declared} has the definitions, the scores files and the printed table that it had before slices`, async () => {
      // Arrange
      await using folder = await slicedRoot({
        [evaluationFile]: slicedEvaluation(slices),
      });

      // Act
      await runAll(folder.path, ...judged);
      const scored = await runAll(folder.path, ['score', 'tiny-eval']);
      await runAll(folder.path, ['report', 'pair'], ['confirm', 'pick']);

      // Assert
      const stages = await lockedStages(folder.path);
      assert.deepEqual(
        Object.fromEntries(
          Object.entries(stages).map(([stage, { definition }]) => [
            stage,
            definition,
          ]),
        ),
        definitionsBefore,
      );
      assert.deepEqual(
        await filesUnder(join(folder.path, 'output/scores/tiny-eval/dev')),
        scoresBefore,
      );
      assert.ok(
        scored.endsWith(`${printedBefore}score:tiny-eval@dev: done\n`),
        scored,
      );
      for (const file of [
        'output/verdicts/pair.json',
        'output/agreements/tiny/dev/judge.json',
        await new DecisionRecords(folder.path).only('pick'),
      ])
        assert.doesNotMatch(
          await readFile(join(folder.path, file), 'utf8'),
          /"slices"/,
          file,
        );
    }),
);

const readers = [
  'agreement:tiny@dev/judge',
  'compare:pair',
  'report:pair',
  'score:tiny-eval@dev',
];
const neverRun = 'confirm:pick@test';

void test.each(
  [
    // The comparison's definition names its slices, and a score of a slice that
    // keeps its name is an input.
    {
      change: 'added',
      before: undefined,
      after: provenSlice,
      redefined: [
        'agreement:tiny@dev/judge',
        'compare:pair',
        'score:tiny-eval@dev',
      ],
    },
    {
      change: 'changed',
      before: provenSlice,
      after: slice('{ proven: false }'),
      redefined: ['agreement:tiny@dev/judge', 'score:tiny-eval@dev'],
    },
    {
      change: 'removed',
      before: provenSlice,
      after: undefined,
      redefined: [
        'agreement:tiny@dev/judge',
        'compare:pair',
        'score:tiny-eval@dev',
      ],
    },
  ],
  ({ change, before, after, redefined }) =>
    test(`a slice that is ${change} makes stale the score, the comparison, the report and the agreement, and no run, judge or judge check, and the judge is asked nothing`, async () => {
      // Arrange
      await using folder = await slicedRoot({
        [evaluationFile]: slicedEvaluation(before),
      });
      await runAll(folder.path, ...everyStage);
      const lockedBefore = await lockedStages(folder.path);
      const staleBefore = await staleStages(folder.path);

      // Act
      await declare(folder.path, after);

      // Assert
      assert.deepEqual(staleBefore, [neverRun]);
      assert.deepEqual(
        await staleStages(folder.path),
        [...readers, neverRun].toSorted(),
      );
      // The provider of the root has no batch left, so a request would fail.
      await runAll(folder.path, ...everyStage);
      const lockedAfter = await lockedStages(folder.path);
      assert.deepEqual(
        Object.keys(lockedAfter)
          .filter(
            (stage) =>
              lockedAfter[stage]?.definition !==
              lockedBefore[stage]?.definition,
          )
          .toSorted(),
        redefined,
      );
    }),
);

void test('the definition of the score stage holds each slice as its declaration, so an equal declaration in other words is the same definition', async () => {
  // Arrange
  const two = `[
    new PairSlice({ name: 'proven', query: { proven: true }, document: { text: 'the text of d1', proven: true } }),
  ]`;
  const reordered = `[
    new PairSlice({ document: { proven: true, text: 'the text of d1' }, query: { proven: true }, name: 'proven' }),
  ]`;
  await using one = await slicedRoot(withoutJudge(two));
  await using other = await slicedRoot(withoutJudge(reordered));

  // Act
  await run(one.path, 'score', 'tiny-eval');
  await run(other.path, 'score', 'tiny-eval');

  // Assert
  const definition = {
    collection: {
      layout: { format: 'beir', split: 'dev' },
      snapshot: await new DirFileSystem(join(one.path, 'data')).snapshot(),
    },
    depth: 3,
    ignoreIdenticalIds: false,
    measures: ['nDCG@10', 'Success@1'],
    scale: { relevance: 'binary', relevanceLevel: 2 },
    slices: [
      {
        document: { proven: true, text: 'the text of d1' },
        name: 'proven',
        query: { proven: true },
      },
    ],
  };
  const expected = `sha256:${hash('sha256', JSON.stringify(definition), 'hex')}`;
  for (const { path } of [one, other]) {
    const stages = await lockedStages(path);
    assert.equal(stages['score:tiny-eval@dev']?.definition, expected);
  }
});

void test('score writes and prints the whole split as with no slice, then the slice: its counts, that so few queries rank no systems, and its table', async () => {
  // Arrange
  await using folder = await slicedRoot(slicedFiles());
  await runAll(folder.path, ...judged);

  // Act
  const printed = await runAll(folder.path, ['score', 'tiny-eval']);

  // Assert
  assert.ok(
    printed.endsWith(`${printedBefore}proven: ${counts}
proven: no two systems can be told apart at 0.05 on 1 query: a two-sided sign-flip test gives no p below 1
┌─────────┬─────────┬───────────┬────────────┐
│ (index) │ nDCG@10 │ Success@1 │ Unjudged@3 │
├─────────┼─────────┼───────────┼────────────┤
│ first   │ 0.6309  │ 0         │ 0          │
│ second  │ 1       │ 1         │ 0          │
└─────────┴─────────┴───────────┴────────────┘
<root>/output/scores/tiny-eval/dev/slices/proven
score:tiny-eval@dev: done
`),
    printed,
  );
  const files = await filesUnder(
    join(folder.path, 'output/scores/tiny-eval/dev'),
  );
  assert.deepEqual(files, {
    ...scoresBefore,
    'slices/proven/counts.json': `${JSON.stringify({ kind: 'scored', counts: sliceCounts }, null, 2)}\n`,
    'slices/proven/first.txt': scoresFile(
      'first',
      { 'nDCG@10': [0.6309297535714575], 'Success@1': [0] },
      ['q1'],
    ),
    'slices/proven/second.txt': scoresFile(
      'second',
      { 'nDCG@10': [1], 'Success@1': [1] },
      ['q1'],
    ),
    'slices/proven/unjudged/first.txt': scoresFile(
      'first',
      { 'Unjudged@3': [0] },
      ['q1'],
    ),
    'slices/proven/unjudged/second.txt': scoresFile(
      'second',
      { 'Unjudged@3': [0] },
      ['q1'],
    ),
  });
  const { 'score:tiny-eval@dev': locked } = await lockedStages(folder.path);
  assert.deepEqual(
    Object.keys(locked?.outputs ?? {}).toSorted(),
    Object.keys(files)
      .map((file) => `output/scores/tiny-eval/dev/${file}`)
      .toSorted(),
  );
});

const lines = (rows: readonly object[]) =>
  rows.map((row) => `${JSON.stringify(row)}\n`).join('');

void test.each(
  [
    {
      queries: ['s1', 's2', 's3', 's4', 's5'],
      says: 'the line on too few of them',
      line: 'proven: no two systems can be told apart at 0.05 on 5 queries: a two-sided sign-flip test gives no p below 0.0625\n',
    },
    {
      queries: ['s1', 's2', 's3', 's4', 's5', 's6'],
      says: 'no line on too few of them',
      line: '',
    },
  ],
  ({ queries, says, line }) =>
    test(`a slice of ${queries.length} queries has ${says}, and its table shows the share of each top that no one graded`, async () => {
      // Arrange
      const count = queries.length;
      await using folder = await slicedRoot({
        ...withoutJudge(provenSlice),
        'data/queries.jsonl': lines(
          [...queries, 't1', 't2'].map((_id) => ({
            _id,
            text: _id,
            proven: true,
          })),
        ),
        'data/qrels/dev.tsv': `query-id\tcorpus-id\tscore\n${queries.map((query) => `${query}\td1\t1\n`).join('')}`,
      });

      // Act
      const printed = await runAll(folder.path, ['score', 'tiny-eval']);

      // Assert
      assert.ok(
        printed.includes(
          `\nproven: ${count} of ${count} queries, ${count} of ${count} judged pairs, ${count} relevant; a null leaves 1 document unknown\n${line}┌`,
        ),
        printed,
      );
      // Each list keeps d1 and one more document of the 3 of the depth.
      assert.match(printed, /│ first {3}│ 0\.6309 {2}│ 0 {9}│ 0\.3333 {5}│/);
      assert.match(printed, /│ second {2}│ 1 {7}│ 1 {9}│ 0\.3333 {5}│/);
    }),
);

void test('a slice with no relevant pair is a line that counts what matches, and hides neither the scores nor the comparison of the whole split', async () => {
  // Arrange
  await using whole = await slicedRoot(withoutJudge('[]'));
  await using folder = await slicedRoot(withoutJudge(emptySlice));
  const before = await runAll(whole.path, ['compare', 'pair']);

  // Act
  const printed = await runAll(folder.path, ['compare', 'pair']);

  // Assert
  const noScore =
    'proven: no score: no query of the slice "proven" has a relevant pair in it, so no measure has a value: 1 of 4 queries match, and 1 of 5 documents\n';
  assert.equal(printed.split(noScore).length, 3, printed);
  const withoutTimes = (text: string) =>
    text.replaceAll(/indexed in \d+ ms/g, 'indexed');
  assert.equal(
    withoutTimes(
      printed
        .replaceAll(noScore, '')
        .replace('<root>/output/scores/tiny-eval/dev/slices/proven\n', ''),
    ),
    withoutTimes(before),
  );
  assert.equal(
    await readFile(
      join(folder.path, 'output/scores/tiny-eval/dev/slices/proven/first.txt'),
      'utf8',
    ),
    'runid\tall\tfirst\n',
  );
});

void test.each(
  [
    {
      wrong: 'a column that the files lack',
      slices: slice('{ provn: true }'),
      named: /corpus\.jsonl: the file has no column "provn"/,
    },
    {
      wrong: 'a value that no row has',
      slices: slice("{ text: 'the txt of d1' }"),
      named:
        /the string "the txt of d1" for the column "text" of the document, and 0 of 5 rows have it/,
    },
    {
      wrong: 'a value of another type than the column has',
      slices: slice("{ proven: 'true' }"),
      named: /the string "true" for the column "proven" of the document/,
    },
    {
      wrong:
        'a value that one row has in another type, where no pair of the slice is relevant,',
      slices: emptySlice,
      corpus: lines([
        { _id: 'd1', text: 'the text of d1', proven: true },
        { _id: 'd2', text: 'the text of d2', proven: false },
        { _id: 'd3', text: 'the text of d3', proven: true },
        { _id: 'd4', text: 'the text of d4', proven: null },
        { _id: 'd5', text: 'the text of d5', proven: true },
        { _id: 'd6', text: 'the text of d6', proven: 'false' },
      ]),
      named: /the row "d6" holds the string "false"/,
    },
  ],
  ({ wrong, slices, named, corpus }) =>
    test(`a slice that names ${wrong} fails the score stage and a confirm in one line that names the evaluation and the slice, after the whole split is written and shown, and no record is written`, async () => {
      // Arrange
      await using folder = await slicedRoot({
        ...slicedFiles(slices),
        ...(corpus === undefined ? {} : { 'data/corpus.jsonl': corpus }),
      });
      await runAll(folder.path, ...judged.slice(0, 1));

      // Act
      const scored = await run(folder.path, 'score', 'tiny-eval');
      const confirmed = await run(folder.path, 'confirm', 'pick');

      // Assert
      for (const { exitCode, stderr } of [scored, confirmed]) {
        assert.equal(exitCode, 1);
        assert.match(
          stderr,
          /^- the slice proven of the evaluation tiny-eval, on the split (dev|test): /m,
        );
        assert.match(stderr, named);
      }
      assert.ok(scored.stdout.includes(printedBefore), scored.stdout);
      assert.deepEqual(
        await filesUnder(join(folder.path, 'output/scores/tiny-eval/dev')),
        scoresBefore,
      );
      await assert.rejects(
        readdir(join(folder.path, 'output/decisions/pick')),
        { code: 'ENOENT' },
      );
    }),
);

void test('a slice reads its columns from the layout that systems read, so a judge layout over other files need not have them', async () => {
  // Arrange
  await using folder = await slicedRoot({
    ...slicedFiles(),
    'data/filed/corpus.jsonl': lines(
      ['d1', 'd2', 'd3', 'd4', 'd5'].map((_id) => ({ _id, text: _id })),
    ),
    'data/filed/queries.jsonl': lines(
      ['q1', 'q2', 'q3', 'q4', 't1', 't2'].map((_id) => ({ _id, text: _id })),
    ),
    'src/collections/tiny.ts': `import { fileURLToPath } from 'node:url';
import { BeirLayout } from '@capricious/collections';
import { DirFileSystem } from '@zukhruf/fs';
import { CollectionLoader, HumanGrades } from '@capricious/cli/collection';

const data = (path) =>
  new DirFileSystem(fileURLToPath(new URL('../../data' + path, import.meta.url)));

class FiledLayout extends BeirLayout {
  readTopics() {
    return super.readTopics(data('/filed'));
  }
  readColumns(_, names) {
    return super.readColumns(data('/filed'), names);
  }
}

export default new CollectionLoader(
  data(''),
  (split) => new BeirLayout({ split }),
  new HumanGrades({ relevance: 'binary', relevanceLevel: 2 }),
  {
    ignoreIdenticalIds: false,
    splits: ['dev', 'test'],
    judgeLayout: (split) => new FiledLayout({ split }),
  },
);
`,
  });
  await runAll(folder.path, ['judge', 'tiny-eval']);

  // Act
  const printed = await runAll(folder.path, ['score', 'tiny-eval']);

  // Assert
  assert.ok(printed.includes(`\nproven: ${counts}\n`), printed);
});

// The judge's grades are not among the pairs.
const sliceDifferences = `proven: 1 of 4 queries, 2 of 6 judged pairs, 1 relevant; 1 proven query has no relevant pair in it; a null leaves 1 query and 1 document unknown
  second against first, no test: nDCG@10 difference 0.3691, Success@1 difference 1.0000
`;

void test('compare prints the verdicts of the whole split as with no slice, then the differences on the slice with no test, also when it is up to date, and the verdicts file and the page hold them', async () => {
  // Arrange
  await using whole = await slicedRoot(withoutJudge('[]'));
  await using folder = await slicedRoot(withoutJudge(provenSlice));
  await runAll(whole.path, ['score', 'tiny-eval']);
  await runAll(folder.path, ['score', 'tiny-eval']);
  const before = await runAll(whole.path, ['compare', 'pair']);
  await runAll(whole.path, ['report', 'pair']);

  // Act
  const printed = await runAll(folder.path, ['compare', 'pair']);
  const again = await runAll(
    folder.path,
    ['report', 'pair'],
    ['compare', 'pair'],
  );

  // Assert
  assert.equal(printed.replace(sliceDifferences, ''), before);
  assert.notEqual(printed, before);
  assert.ok(again.includes('compare:pair: up to date\n'), again);
  assert.ok(again.includes(sliceDifferences), again);
  const verdicts = z
    .looseObject({ slices: z.unknown() })
    .parse(await json(join(folder.path, 'output/verdicts/pair.json')));
  const { slices, ...rest } = verdicts;
  assert.deepEqual(slices, [
    {
      name: 'proven',
      kind: 'scored',
      counts: { ...sliceCounts, pairs: { judged: 2, of: 6, relevant: 1 } },
      differences: [
        {
          baseline: 'first',
          change: 'second',
          measure: 'nDCG@10',
          difference: 1 - 0.6309297535714575,
        },
        {
          baseline: 'first',
          change: 'second',
          measure: 'Success@1',
          difference: 1,
        },
      ],
    },
  ]);
  assert.deepEqual(
    rest,
    await json(join(whole.path, 'output/verdicts/pair.json')),
  );
  const page = await readFile(
    join(folder.path, 'output/reports/pair.html'),
    'utf8',
  );
  assert.match(
    page,
    /Slice proven: 1 of 4 queries, 2 of 6 judged pairs, no test/,
  );
  assert.match(page, /0\.3691/);
  assert.doesNotMatch(
    await readFile(join(whole.path, 'output/reports/pair.html'), 'utf8'),
    /Slice /,
  );
});

void test('a comparison of every pair gives the difference of each pair on the slice', async () => {
  // Arrange
  await using folder = await slicedRoot({
    ...withoutJudge(provenSlice),
    'src/comparisons/pair.ts': `import evaluation from '../evaluations/tiny-eval.ts';

export default {
  evaluation,
  split: 'dev',
  design: {
    kind: 'all-pairs',
    systems: ['first', 'second'],
    measures: ['nDCG@10'],
  },
  test: { resamples: 200, seed: 1 },
};
`,
  });

  // Act
  const { stdout } = await run(folder.path, 'compare', 'pair');

  // Assert
  assert.match(
    stdout,
    /^ {2}second against first, no test: nDCG@10 difference 0\.3691$/m,
  );
});

void test('a past run is scored on the slice as it was, beside the run of now, by a stage of its comparison and by diff', async () => {
  // Arrange
  await using folder = await slicedRoot(slicedFiles());
  await runAll(folder.path, ...judged);
  await git(folder.path, 'add', '--force', 'output/runs');
  await git(folder.path, 'commit', '--quiet', '--message', 'runs');
  await git(folder.path, 'tag', 'v1');
  const comparison = join(folder.path, 'src/comparisons/pair.ts');
  await writeFile(
    comparison,
    (await readFile(comparison, 'utf8'))
      .replace("baseline: 'first'", "baseline: { system: 'first', at: 'v1' }")
      .replace("changes: ['second']", "changes: ['first', 'second']"),
  );
  // On the slice d1 is third now, and was second.
  await writeFile(
    join(folder.path, 'src/systems/first.ts'),
    finds('d3', 'd5', 'd1'),
  );

  // Act
  const compared = await runAll(folder.path, ['compare', 'pair']);
  const diffed = await runAll(folder.path, ['diff', 'pair']);

  // Assert
  assert.ok(
    compared.includes(
      `  first against first@v1, no test: nDCG@10 difference -0.1309, Success@1 difference 0.0000
  second against first@v1, no test: nDCG@10 difference 0.3691, Success@1 difference 1.0000
`,
    ),
    compared,
  );
  for (const line of [
    '  first against first@HEAD, no test: nDCG@10 difference -0.1309, Success@1 difference 0.0000\n',
    '  second against second@HEAD, no test: nDCG@10 difference 0.0000, Success@1 difference 0.0000\n',
  ])
    assert.ok(diffed.includes(line), diffed);
  const past = await filesUnder(
    join(folder.path, 'output/diffs/pair/scores/slices/proven'),
  );
  assert.deepEqual(
    Object.values(past).map((text) => text.split('\n')[0]),
    [
      'runid\tall\tfirst',
      'runid\tall\tsecond',
      'runid\tall\tfirst',
      'runid\tall\tsecond',
    ],
  );
});

void test("the judge's agreement says how many known pairs it graded as people did, in the slice, outside it and where a null leaves the pair unknown", async () => {
  // Arrange
  await using folder = await slicedRoot(slicedFiles());

  // Act
  const printed = await runAll(folder.path, ...judged);

  // Assert
  assert.ok(
    printed.includes(
      `<root>/output/agreements/tiny/dev/judge.json
proven: the judge agrees with people on 2 of 2 pairs in it and 1 of 3 outside it, and on 1 of 1 that a null leaves unknown
`,
    ),
    printed,
  );
  const { slices } = z
    .looseObject({ slices: z.unknown() })
    .parse(
      await json(join(folder.path, 'output/agreements/tiny/dev/judge.json')),
    );
  assert.deepEqual(slices, [
    {
      name: 'proven',
      inside: { pairs: 2, agreed: 2 },
      outside: { pairs: 3, agreed: 1 },
      unknown: { pairs: 1, agreed: 1 },
    },
  ]);
});

void test.each(
  [
    { wrong: 'a column that the files lack', slices: slice('{ provn: true }') },
    {
      wrong: 'a value that no document has',
      slices: slice("{ text: 'the txt of d1' }"),
    },
    {
      wrong: 'a value that no query has',
      slices: slice('{ proven: true }', { query: "{ text: 'the txt of q1' }" }),
    },
    {
      wrong: 'a value of another type than the column has',
      slices: slice("{ proven: 'true' }"),
    },
  ],
  ({ wrong, slices }) =>
    test(`a slice that names ${wrong} fails the judge's agreement in the line that the score stage gives, after the agreement of every pair is written, and no count of the slice is written or shown`, async () => {
      // Arrange
      await using folder = await slicedRoot(slicedFiles(slices));
      await runAll(folder.path, ['judge', 'tiny-eval']);
      const refusal =
        /^- the slice proven of the evaluation tiny-eval, on the split dev: .+$/m;

      // Act
      const checked = await run(folder.path, 'judge-check', 'tiny-eval');
      const scored = await run(folder.path, 'score', 'tiny-eval');

      // Assert
      assert.equal(checked.exitCode, 1, checked.stdout);
      assert.match(scored.stderr, refusal);
      assert.equal(
        refusal.exec(checked.stderr)?.[0],
        refusal.exec(scored.stderr)?.[0],
      );
      assert.doesNotMatch(checked.stdout, /^proven: /m);
      const agreement = z
        .looseObject({ gradedPairs: z.number() })
        .parse(
          await json(
            join(folder.path, 'output/agreements/tiny/dev/judge.json'),
          ),
        );
      assert.equal(agreement.gradedPairs, 6);
      assert.ok(!('slices' in agreement));
    }),
);

void test("a slice that some rows match and no known pair is in has its counts in the judge's agreement", async () => {
  // Arrange
  await using folder = await slicedRoot(slicedFiles(emptySlice));

  // Act
  const printed = await runAll(folder.path, ...judged);

  // Assert
  assert.ok(
    printed.includes(
      '\nproven: the judge agrees with people on 0 of 0 pairs in it and 4 of 6 outside it\n',
    ),
    printed,
  );
});

void test('two evaluations that share a judge and give one name to two slices each have a line of the agreement that names the evaluation, and an equal slice has one', async () => {
  // Arrange
  await using folder = await slicedRoot({
    ...slicedFiles(),
    'src/evaluations/twin-eval.ts': slicedEvaluation(
      `[...${slice('{ proven: false }')}]`,
    ),
    'src/evaluations/same-eval.ts': slicedEvaluation(provenSlice),
  });

  // Act
  const printed = await runAll(folder.path, ...judged);

  // Assert
  assert.deepEqual(
    printed
      .match(/^proven of \S+: the judge agrees .* outside it/gm)
      ?.toSorted(),
    [
      'proven of same-eval: the judge agrees with people on 2 of 2 pairs in it and 1 of 3 outside it',
      'proven of twin-eval: the judge agrees with people on 1 of 2 pairs in it and 3 of 4 outside it',
    ],
  );
});

void test('confirm writes the slice into the record as it was declared, with its counts and the means of the rule alone, and prints it with no test', async () => {
  // Arrange
  await using folder = await slicedRoot(slicedFiles());
  await runAll(folder.path, ['judge', 'tiny-eval']);

  // Act
  const confirmed = await run(folder.path, 'confirm', 'pick');

  // Assert
  assert.equal(confirmed.exitCode, 3, confirmed.stderr);
  const described = `  proven: 1 of 2 queries, 3 of 8 judged pairs, 1 relevant; a null leaves 1 document unknown
    nDCG@10: 0.6309 to 1.0000, difference 0.3691, no test
`;
  assert.ok(confirmed.stdout.endsWith(described), confirmed.stdout);
  const path = join(
    folder.path,
    await new DecisionRecords(folder.path).only('pick'),
  );
  const { decision, confirmation } = z
    .looseObject({
      decision: z.string(),
      confirmation: z.looseObject({ slices: z.unknown() }),
    })
    .parse(await json(path));
  assert.equal(decision, 'dont-ship');
  assert.deepEqual(confirmation.slices, [
    {
      name: 'proven',
      query: { proven: true },
      document: { proven: true },
      kind: 'scored',
      counts: {
        queries: { scored: 1, of: 2, withoutRelevant: 0, unknown: 0 },
        pairs: { judged: 3, of: 8, relevant: 1 },
        documents: { matching: 3, of: 5, unknown: 1 },
      },
      measures: [
        {
          measure: 'nDCG@10',
          baseline: 0.6309297535714575,
          change: 1,
          difference: 1 - 0.6309297535714575,
        },
      ],
    },
  ]);
  // Whole by its digest: the next confirm reads it, runs nothing and prints
  // the same.
  const again = await run(folder.path, 'confirm', 'pick');
  assert.equal(again.exitCode, 3, again.stderr);
  assert.doesNotMatch(again.stdout, /running/);
  assert.ok(again.stdout.endsWith(described), again.stdout);
});

void test('a held-out split where the slice has no relevant pair is confirmed all the same, and the record says why the slice has no score', async () => {
  // Arrange
  await using folder = await slicedRoot(slicedFiles(emptySlice));
  await runAll(folder.path, ['judge', 'tiny-eval']);
  // t2 is not proven, and neither is the document that answers it.
  await declare(
    folder.path,
    slice('{ proven: true }', { query: '{ proven: false }' }),
  );

  // Act
  const confirmed = await run(folder.path, 'confirm', 'pick');

  // Assert
  assert.equal(confirmed.exitCode, 3, confirmed.stderr);
  const reason =
    'no query of the slice "proven" has a relevant pair in it, so no measure has a value: 1 of 2 queries match, and 3 of 5 documents';
  assert.ok(
    confirmed.stdout.includes(`\n  proven: no score: ${reason}\n`),
    confirmed.stdout,
  );
  const { confirmation } = z
    .looseObject({ confirmation: z.looseObject({ slices: z.unknown() }) })
    .parse(
      await json(
        join(folder.path, await new DecisionRecords(folder.path).only('pick')),
      ),
    );
  assert.deepEqual(confirmation.slices, [
    {
      name: 'proven',
      query: { proven: false },
      document: { proven: true },
      kind: 'unscored',
      reason,
    },
  ]);
});

// The record that the code before slices wrote for the decision pick on the
// root of slicedRoot.
const recordBefore = {
  name: 'pick',
  evaluation: 'tiny-eval',
  baseline: 'first',
  change: 'second',
  rule: { success: ['nDCG@10'], guardrails: [], secondaries: [] },
  test: {
    resamples: 200,
    seed: 1,
    interval: { method: 'bca', level: 0.95, quantile: 'linear' },
  },
  decision: 'dont-ship',
  measures: [
    {
      role: 'success',
      measure: 'nDCG@10',
      higherIsBetter: true,
      paired: 2,
      ties: 0,
      baseline: 0.9598603945740938,
      change: 0.8154648767857288,
      difference: -0.144395517788365,
      status: 'neutral',
      superiority: { level: 0.95, threshold: 0, low: -0.36907024642854247 },
      deterioration: { level: 0.95, threshold: 0, high: 0.08027921085181244 },
    },
  ],
  confirmation: {
    collection: 'tiny',
    split: 'test',
    snapshot: {
      snapshot: 'h1:7KC4dHufLbR5lWC/x6o8IbkP0aW6i/wVnti4Fe/wEl4=',
      layout: { format: 'beir', split: 'test' },
    },
    declaration:
      'sha256:d19e88cd79576f5f7df5f8cc4a0ac7aaca33349c1d3b74ad3ef00e888ed44e05',
    queries: ['2a5494bac1cc6682', '458a48034df3a0c1'],
    queryIds: ['4ce6e0a412b5c4ad', '6e14051745f7649a'],
    queryColumns: null,
    commit: null,
    foreknowledge: ['dev'],
    digest:
      'sha256:17a6aecdff4705912018b7471757265893367e61fba47a61e8bdc1887f948a6f',
  },
};

void test('a split that was confirmed before its evaluation declared a slice stays confirmed by its old record: confirm runs nothing, changes no byte and names no slice', async () => {
  // Arrange
  await using folder = await slicedRoot(slicedFiles());
  const record = join(
    folder.path,
    'output/decisions/pick/test.e4e427fa845fc953.json',
  );
  const text = `${JSON.stringify(recordBefore, null, 2)}\n`;
  await mkdir(dirname(record), { recursive: true });
  await writeFile(record, text);

  // Act
  const confirmed = await run(folder.path, 'confirm', 'pick');
  const planned = await run(folder.path, 'plan');

  // Assert
  assert.equal(confirmed.exitCode, 3, confirmed.stderr);
  assert.equal(
    confirmed.stdout,
    `confirm:pick@test: confirmed in output/decisions/pick/test.e4e427fa845fc953.json
test: dont-ship, second against first
  success nDCG@10: neutral, 0.9599 to 0.8155, difference -0.1444, superiority low -0.3691 at 95% against 0.0000, deterioration high 0.0803 at 95% against 0.0000
  scored before this confirmation: dev
`,
  );
  assert.equal(await readFile(record, 'utf8'), text);
  assert.match(planned.stdout, /^confirm:pick@test: confirmed in /m);
  assert.doesNotMatch(planned.stdout, /tiny@test\//);
});

void test('prune deletes the files of a slice that is no longer declared, and leaves those of the whole split and of a slice that is', async () => {
  // Arrange
  const other = slice('{ proven: false }', { name: 'other' });
  await using folder = await slicedRoot(
    slicedFiles(`[...${provenSlice}, ...${other}]`),
  );
  await runAll(folder.path, ['judge', 'tiny-eval'], ['score', 'tiny-eval']);
  await declare(folder.path, other);
  await runAll(folder.path, ['score', 'tiny-eval']);
  const scores = join(folder.path, 'output/scores/tiny-eval/dev');
  const kept = (files: Record<string, string>) =>
    Object.fromEntries(
      Object.entries(files).filter(
        ([file]) => !file.startsWith('slices/proven/'),
      ),
    );
  const before = await filesUnder(scores);

  // Act
  const listed = await runAll(folder.path, ['prune', '--dry-run']);
  await runAll(folder.path, ['prune']);

  // Assert
  assert.deepEqual(listed.trimEnd().split('\n').toSorted(), [
    'score:tiny-eval@dev: delete "output/scores/tiny-eval/dev/slices/proven/counts.json"',
    'score:tiny-eval@dev: delete "output/scores/tiny-eval/dev/slices/proven/first.txt"',
    'score:tiny-eval@dev: delete "output/scores/tiny-eval/dev/slices/proven/second.txt"',
    'score:tiny-eval@dev: delete "output/scores/tiny-eval/dev/slices/proven/unjudged/first.txt"',
    'score:tiny-eval@dev: delete "output/scores/tiny-eval/dev/slices/proven/unjudged/second.txt"',
  ]);
  const after = await filesUnder(scores);
  assert.deepEqual(after, kept(before));
  assert.notDeepEqual(after, before);
});
