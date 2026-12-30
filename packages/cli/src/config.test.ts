import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  appendFile,
  glob,
  mkdir,
  open,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { join, relative } from 'node:path';
import { text } from 'node:stream/consumers';
import { stripVTControlCharacters } from 'node:util';

import { test } from '@testrig/parameterized';
import {
  JsonQrels,
  JsonVerdicts,
  TrecRes,
  TrecRun,
} from '@zukhruf/evals/ranking';
import { TemporaryFiles } from '@zukhruf/fs';
import { z } from 'zod';

import { blocksAsCut } from './testing/blocked-lines.ts';
import { capricious, cli } from './testing/capricious.ts';
import { git } from './testing/git.ts';
import { fakeJudge } from './testing/judged-root.ts';
import { writeJudgments } from './testing/judgments.ts';
import { lockedStages } from './testing/lock.ts';
import { temporaryRoot } from './testing/temporary-root.ts';

// A tiny collection, two systems that rank it in opposite orders, one
// evaluation and one comparison: every stage up to the report runs on it,
// with no judge call. The data stays at <root>/data, one folder above each
// declaration folder.
function declarations(srcDir: string): Record<string, string> {
  return {
    'package.json': '{"type":"module","private":true}\n',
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
    'data/qrels.json': '{"q1":{"d1":2},"q2":{"d2":2},"q3":{"d3":1}}\n',
    [`${srcDir}/collections/tiny.ts`]: `import { fileURLToPath } from 'node:url';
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
    [`${srcDir}/judges/judge.ts`]: `import { Route, WaitForEnd } from '@zukhruf/batch';
import { UmbrelaJudge } from '@capricious/assessor';

export default { prompt: new UmbrelaJudge(), sending: new WaitForEnd(new Route({ api: { provider: 'none', doStartBatch() {} }, model: 'none' })), sampling: { kind: 'fixed' } };
`,
    [`${srcDir}/systems/words.ts`]: system('words', '2 : 1'),
    [`${srcDir}/systems/reverse.ts`]: system('reverse', '1 : 2'),
    [`${srcDir}/evaluations/tiny-eval.ts`]: `import { NormalizedDcg } from '@zukhruf/evals/ranking';
import tiny from '../collections/tiny.ts';
import judge from '../judges/judge.ts';
import words from '../systems/words.ts';
import reverse from '../systems/reverse.ts';

export default {
  collection: tiny,
  systems: { words, reverse },
  depth: 3,
  pool: { depth: 2 },
  judge,
  measures: [new NormalizedDcg({ k: 10 })],
};
`,
    [`${srcDir}/comparisons/words-vs-reverse.ts`]: `import evaluation from '../evaluations/tiny-eval.ts';

export default {
  evaluation,
  design: { kind: 'many-to-one', baseline: 'words', changes: ['reverse'], primary: 'nDCG@10', secondaries: [] },
  test: { resamples: 100, seed: 1 },
};
`,
  };
}

function system(name: string, scores: string): string {
  return `export default async function ${name}(collection) {
  return {
    unavailable: [],
    retrieve: async (query) => ({
      passages: (await Array.fromAsync(collection.corpus))
        .map(([id, doc]) => ({
          passage: { id, source: id, content: doc.text },
          score: doc.text.includes(query) ? ${scores},
        }))
        .toSorted((a, b) => b.score - a.score),
      failures: new Map(),
    }),
  };
}
`;
}

// Every path the lock records as an input or an output of a stage.
async function lockedPaths(folder: string): Promise<string[]> {
  const stages = await lockedStages(folder);
  const paths = Object.values(stages).flatMap((stage) => [
    ...Object.keys(stage.inputs),
    ...Object.keys(stage.outputs),
  ]);
  return [...new Set(paths)].toSorted();
}

const outputs = [
  'reports/words-vs-reverse.html',
  'runs/tiny/test/reverse.json',
  'runs/tiny/test/reverse.txt',
  'runs/tiny/test/words.json',
  'runs/tiny/test/words.txt',
  'scores/tiny-eval/test/reverse.txt',
  'scores/tiny-eval/test/unjudged/reverse.txt',
  'scores/tiny-eval/test/unjudged/words.txt',
  'scores/tiny-eval/test/words.txt',
  'verdicts/words-vs-reverse.json',
];

void test('a root with no config reads its declarations under src/ and writes its outputs under output/', async () => {
  await using folder = await temporaryRoot(declarations('src'));

  const result = await capricious(
    'report',
    'words-vs-reverse',
    '--root',
    folder.path,
  );

  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(
    await lockedPaths(folder.path),
    outputs.map((output) => `output/${output}`),
  );
  for (const output of outputs)
    await readFile(join(folder.path, 'output', output), 'utf8');
});

void test('a config with srcDir decl and outDir out reads its declarations under decl/, writes every output under out/ and locks paths relative to the root', async () => {
  await using folder = await temporaryRoot({
    ...declarations('decl'),
    'capricious.config.ts': `import type { Config } from '@capricious/cli';

export default { srcDir: 'decl', outDir: 'out' } satisfies Config;
`,
  });

  const result = await capricious(
    'report',
    'words-vs-reverse',
    '--root',
    folder.path,
  );

  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(
    await lockedPaths(folder.path),
    outputs.map((output) => `out/${output}`),
  );
  // .journal holds the journals of runs that have not ended, and its
  // .gitignore (ADR 0009).
  assert.deepEqual((await readdir(join(folder.path, 'out'))).toSorted(), [
    '.journal',
    'reports',
    'runs',
    'scores',
    'verdicts',
  ]);
  const atRoot = await readdir(folder.path);
  for (const name of ['reports', 'runs', 'scores', 'src', 'verdicts'])
    assert.ok(!atRoot.includes(name), `${name} is at the root`);
});

type Refusal = {
  readonly name: string;
  readonly config: string;
  // The problem line, from the absolute root.
  readonly problem: (root: string) => string;
};

void test.each<Refusal>(
  [
    {
      name: 'an unknown key',
      config: "export default { srcDir: 'decl', outdir: 'out' };\n",
      problem: () => 'the default export: Unrecognized key: "outdir"',
    },
    {
      name: 'a value of the wrong type',
      config: "export default { srcDir: 1, outDir: 'out' };\n",
      problem: () => 'srcDir: Invalid input: expected string, received number',
    },
    {
      name: 'no default export',
      config: "export const srcDir = 'decl';\n",
      problem: () =>
        'the default export: Invalid input: expected object, received undefined',
    },
    {
      name: 'an outDir outside the root',
      config: "export default { srcDir: 'decl', outDir: '../elsewhere' };\n",
      problem: (root) =>
        `outDir: ${join(root, '..', 'elsewhere')} is outside the root ${root}`,
    },
  ],
  ({ name, config, problem }) =>
    test(`a config with ${name} is refused, and the config file is named`, async () => {
      await using folder = await temporaryRoot({
        ...declarations('decl'),
        'capricious.config.ts': config,
      });

      const result = await capricious('list', '--root', folder.path);

      assert.equal(result.exitCode, 1, result.stdout);
      assert.equal(
        result.stderr,
        `capricious: ${join(folder.path, 'capricious.config.ts')} has 1 problem:\n- ${problem(folder.path)}\n`,
      );
    }),
);

// tiny-eval with Unjudged@10 beside nDCG@10, as SciFact declares it.
const withUnjudged = evaluationWith(
  '[new NormalizedDcg({ k: 10 }), new Unjudged({ k: 10 })]',
);

void test('a comparison of an evaluation that declares Unjudged@10 loads when its design does not name it', async () => {
  await using folder = await temporaryRoot({
    ...declarations('src'),
    'src/evaluations/tiny-eval.ts': withUnjudged,
  });

  const result = await capricious('list', '--root', folder.path);

  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout, /words-vs-reverse/);
});

// tiny-eval with the measures given as TypeScript source.
function evaluationWith(measures: string): string {
  return `import { NormalizedDcg, RankedRecall, ReciprocalRank, Unjudged } from '@zukhruf/evals/ranking';
import tiny from '../collections/tiny.ts';
import judge from '../judges/judge.ts';
import words from '../systems/words.ts';
import reverse from '../systems/reverse.ts';

export default {
  collection: tiny,
  systems: { words, reverse },
  depth: 3,
  pool: { depth: 2 },
  judge,
  measures: ${measures},
};
`;
}

void test.each<{
  readonly name: string;
  readonly measures: string;
  readonly problem: string;
}>(
  [
    {
      name: 'two measures of one name',
      measures:
        '[new NormalizedDcg({ k: 10 }), new ReciprocalRank(), new NormalizedDcg({ k: 10 })]',
      problem:
        'measures: names nDCG@10 twice: each measure keys its own lines of a scores file',
    },
    {
      name: 'a measure named runid',
      measures: `[new NormalizedDcg({ k: 10 }), { name: 'runid', higherIsBetter: true, score: () => 0 }]`,
      problem:
        'measures.1.name: is the line of a trec_eval -q file that names the run, not a measure',
    },
    {
      name: 'a measure whose name holds white space',
      measures: `[new NormalizedDcg({ k: 10 }), { name: 'Off topic@10', higherIsBetter: false, score: () => 0 }]`,
      problem:
        'measures.1.name: names a measure of a trec_eval -q line: not empty, no white space',
    },
    {
      name: 'a scorer with no name',
      measures: `[new NormalizedDcg({ k: 10 }), { higherIsBetter: true, score: () => 0 }]`,
      problem: 'measures.1: is not a Measure: it has no name string',
    },
  ],
  ({ name, measures, problem }) =>
    test(`an evaluation with ${name} is refused`, async () => {
      await using folder = await temporaryRoot({
        ...declarations('src'),
        'src/evaluations/tiny-eval.ts': evaluationWith(measures),
      });

      const result = await capricious('list', '--root', folder.path);

      assert.equal(result.exitCode, 1, result.stdout);
      assert.ok(
        result.stderr.split('\n').includes(`- ${problem}`),
        result.stderr,
      );
    }),
);

// A comparison of tiny-eval, whose only measure is nDCG@10, with its design
// as TypeScript source and no satisfies, as a file can skip it.
function comparisonWith(design: string): string {
  return `import evaluation from '../evaluations/tiny-eval.ts';

export default {
  evaluation,
  design: ${design},
  test: { resamples: 100, seed: 1 },
};
`;
}

void test.each<{ readonly design: string; readonly problem: string }>(
  [
    {
      design: `{ kind: 'many-to-one', baseline: 'words', changes: ['reverse'], primary: 'MRR', secondaries: [] }`,
      problem: 'design.primary: MRR is not a measure of the evaluation',
    },
    {
      design: `{ kind: 'many-to-one', baseline: 'words', changes: ['reverse'], primary: 'nDCG@10', secondaries: ['RR'] }`,
      problem: 'design.secondaries: RR is not a measure of the evaluation',
    },
    {
      design: `{ kind: 'all-pairs', systems: ['words', 'reverse'], measures: ['S@5'] }`,
      problem: 'design.measures: S@5 is not a measure of the evaluation',
    },
  ],
  ({ design, problem }) =>
    test(`a comparison whose design names a measure that no measure of its evaluation gives itself is refused: ${problem}`, async () => {
      await using folder = await temporaryRoot({
        ...declarations('src'),
        'src/comparisons/words-vs-reverse.ts': comparisonWith(design),
      });

      const result = await capricious('list', '--root', folder.path);

      assert.equal(result.exitCode, 1, result.stdout);
      assert.ok(
        result.stderr.split('\n').includes(`- ${problem}`),
        result.stderr,
      );
    }),
);

void test("score writes each measure's lines under the name the measure gives itself, and the coverage under Unjudged@<pool depth>", async () => {
  await using folder = await temporaryRoot({
    ...declarations('src'),
    'src/evaluations/tiny-eval.ts': evaluationWith(
      '[new NormalizedDcg({ k: 10 }), new ReciprocalRank(), new RankedRecall({ k: 100 }), new Unjudged({ k: 10 })]',
    ),
  });

  const result = await capricious('score', 'tiny-eval', '--root', folder.path);

  assert.equal(result.exitCode, 0, result.stderr);
  const scoredMeasures = async (file: string) => {
    const text = await readFile(
      join(folder.path, 'output/scores/tiny-eval/test', file),
      'utf8',
    );
    const names = text
      .split('\n')
      .filter((line) => line !== '' && !line.startsWith('runid\t'))
      .map((line) => line.split('\t')[0]);
    return [...new Set(names.map(String))].toSorted();
  };
  assert.deepEqual(
    await scoredMeasures('words.txt'),
    ['nDCG@10', 'RR', 'R@100', 'Unjudged@10'].toSorted(),
  );
  assert.deepEqual(await scoredMeasures('unjudged/words.txt'), ['Unjudged@2']);
});

// tiny-eval with neither a pool nor a judge, and no judges/ folder: tiny's
// qrels grade every pair (ADR 0011).
function unjudgedDeclarations(): Record<string, string> {
  return {
    ...Object.fromEntries(
      Object.entries(declarations('src')).filter(
        ([path]) => !path.startsWith('src/judges/'),
      ),
    ),
    'src/evaluations/tiny-eval.ts': unjudgedEvaluation(''),
  };
}

// tiny-eval with no judge, and more keys as TypeScript source.
function unjudgedEvaluation(more: string): string {
  return `import { NormalizedDcg } from '@zukhruf/evals/ranking';
import tiny from '../collections/tiny.ts';
import words from '../systems/words.ts';
import reverse from '../systems/reverse.ts';

export default {
  collection: tiny,
  systems: { words, reverse },
  depth: 3,
  measures: [new NormalizedDcg({ k: 10 })],${more}
};
`;
}

// The name of each stage that plan prints, in its order.
function plannedStages(stdout: string): string[] {
  return stdout
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => line.slice(0, line.indexOf(': ')));
}

void test("an evaluation with neither a pool nor a judge has no judge stage, and report runs its run, score, compare and report stages on its collection's qrels", async () => {
  // Arrange
  await using folder = await temporaryRoot(unjudgedDeclarations());

  // Act
  const planned = await capricious('plan', '--root', folder.path);
  const reported = await capricious(
    'report',
    'words-vs-reverse',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(planned.exitCode, 0, planned.stderr);
  assert.deepEqual(plannedStages(planned.stdout), [
    'run:tiny@test/words',
    'run:tiny@test/reverse',
    'score:tiny-eval@test',
    'compare:words-vs-reverse',
    'report:words-vs-reverse',
  ]);
  assert.equal(reported.exitCode, 0, reported.stderr);
  assert.deepEqual(
    await lockedPaths(folder.path),
    outputs.map((output) => `output/${output}`),
  );
  const { scores } = new TrecRes().parse(
    await readFile(
      join(folder.path, 'output/scores/tiny-eval/test/words.txt'),
      'utf8',
    ),
  );
  // Each query's one relevant document is first in the run of words.
  assert.deepEqual(
    scores,
    new Map([
      [
        'nDCG@10',
        new Map([
          ['q1', 1],
          ['q2', 1],
          ['q3', 1],
        ]),
      ],
    ]),
  );
  // No pool: the coverage is of the run's whole depth.
  const coverage = new TrecRes().parse(
    await readFile(
      join(folder.path, 'output/scores/tiny-eval/test/unjudged/words.txt'),
      'utf8',
    ),
  );
  assert.deepEqual([...coverage.scores.keys()], ['Unjudged@3']);
});

void test('list names an evaluation with no judge as one with no judge, and --json gives its judge as null', async () => {
  // Arrange
  await using folder = await temporaryRoot(unjudgedDeclarations());

  // Act
  const listed = await capricious('list', '--root', folder.path);
  const json = await capricious('list', '--json', '--root', folder.path);

  // Assert
  assert.equal(listed.exitCode, 0, listed.stderr);
  assert.ok(
    listed.stdout
      .split('\n')
      .includes(
        'tiny-eval  collection tiny  splits test  no judge  systems words, reverse',
      ),
    listed.stdout,
  );
  assert.equal(json.exitCode, 0, json.stderr);
  const { evaluations } = z
    .object({
      evaluations: z.array(z.object({ name: z.string(), judge: z.null() })),
    })
    .parse(JSON.parse(json.stdout));
  assert.deepEqual(evaluations, [{ name: 'tiny-eval', judge: null }]);
});

void test.each(
  [{ command: 'judge' }, { command: 'judge-check' }],
  ({ command }) =>
    test(`${command} of an evaluation with no judge is refused in one line, and runs nothing`, async () => {
      // Arrange
      await using folder = await temporaryRoot(unjudgedDeclarations());

      // Act
      const result = await capricious(
        command,
        'tiny-eval',
        '--root',
        folder.path,
      );

      // Assert
      assert.equal(result.exitCode, 1, result.stdout);
      assert.equal(result.stderr, 'capricious: tiny-eval declares no judge\n');
      await assert.rejects(readdir(join(folder.path, 'output')), {
        code: 'ENOENT',
      });
    }),
);

void test.each<{
  readonly name: string;
  readonly files: Record<string, string>;
  readonly problem: string;
}>(
  [
    {
      name: 'a judge and no pool',
      files: {
        'src/evaluations/tiny-eval.ts': unjudgedEvaluation(
          '\n  judge,',
        ).replace(
          "import tiny from '../collections/tiny.ts';",
          "import tiny from '../collections/tiny.ts';\nimport judge from '../judges/judge.ts';",
        ),
      },
      problem:
        'pool: is missing: a judge grades the pool of the runs, so an evaluation with a judge declares its pool, as { depth }',
    },
    {
      name: 'a pool and no judge',
      files: {
        'src/evaluations/tiny-eval.ts': unjudgedEvaluation(
          '\n  pool: { depth: 2 },',
        ),
      },
      problem:
        'judge: is missing: a pool feeds only a judge, so an evaluation with a pool declares its judge; one whose qrels are complete declares neither',
    },
    {
      name: 'a budget and no judge',
      files: {
        'src/evaluations/tiny-eval.ts': unjudgedEvaluation('\n  budget: 1,'),
      },
      problem:
        'budget: is the most that a judge batch may cost, and the evaluation declares no judge',
    },
    {
      name: 'no judge, of a collection that no one graded',
      files: {
        'src/collections/tiny.ts': `import { fileURLToPath } from 'node:url';
import { JsonQrelsLayout } from '@capricious/collections';
import { DirFileSystem } from '@zukhruf/fs';
import { CollectionLoader, NoGrades } from '@capricious/cli/collection';

export default new CollectionLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  () => new JsonQrelsLayout(),
  new NoGrades(),
  { ignoreIdenticalIds: false, splits: ['test'] },
);
`,
        'src/evaluations/tiny-eval.ts': unjudgedEvaluation(''),
      },
      problem:
        'collection: has NoGrades, so it holds no grades: an evaluation with no judge scores the qrels of a collection with HumanGrades; declare a pool and a judge to grade its topics',
    },
  ],
  ({ name, files, problem }) =>
    test(`an evaluation with ${name} is refused, and the problem names the field`, async () => {
      // Arrange
      await using folder = await temporaryRoot({
        ...declarations('src'),
        ...files,
      });

      // Act
      const result = await capricious('list', '--root', folder.path);

      // Assert
      assert.equal(result.exitCode, 1, result.stdout);
      assert.ok(
        result.stderr.split('\n').includes(`- ${problem}`),
        result.stderr,
      );
    }),
);

type StageCommand = {
  readonly command: string;
  readonly name: string;
};

void test.each<StageCommand>(
  [
    { command: 'run', name: 'tiny-eval' },
    { command: 'score', name: 'tiny-eval' },
    { command: 'compare', name: 'words-vs-reverse' },
    { command: 'report', name: 'words-vs-reverse' },
    { command: 'dag', name: 'tiny-eval' },
    { command: 'qrels', name: 'tiny-eval' },
    { command: 'plan', name: 'tiny-eval' },
    { command: 'repro', name: 'run:tiny@test/words' },
  ],
  ({ command, name }) =>
    test(`${command} loads --env-file before it imports a system file that reads a key from it`, async () => {
      await using folder = await temporaryRoot({
        ...declarations('src'),
        'src/systems/words.ts': `if (process.env.WORDS_KEY !== 'from-env-file') throw new Error('WORDS_KEY is not set');
${system('words', '2 : 1')}`,
        '.env': 'WORDS_KEY=from-env-file\n',
      });

      const result = await capricious(
        command,
        name,
        '--root',
        folder.path,
        '--env-file',
        join(folder.path, '.env'),
      );

      assert.equal(result.exitCode, 0, result.stderr);
    }),
);

void test('list loads --env-file before it imports a collection file that reads a key from it, and without it the collection does not load', async () => {
  // Arrange
  const files = declarations('src');
  const collection = files['src/collections/tiny.ts'];
  if (collection === undefined)
    throw new Error('The files hold no src/collections/tiny.ts');
  await using folder = await temporaryRoot({
    ...files,
    'src/collections/tiny.ts': `if (process.env.TINY_KEY !== 'from-env-file') throw new Error('TINY_KEY is not set');
${collection}`,
    '.env': 'TINY_KEY=from-env-file\n',
  });

  // Act
  const withFile = await capricious(
    'list',
    '--root',
    folder.path,
    '--env-file',
    join(folder.path, '.env'),
  );
  const withoutFile = await capricious('list', '--root', folder.path);

  // Assert
  assert.equal(withFile.exitCode, 0, withFile.stderr);
  assert.match(withFile.stdout, /^tiny-eval /m);
  assert.equal(withoutFile.exitCode, 1, withoutFile.stdout);
  assert.match(withoutFile.stderr, /TINY_KEY is not set/);
});

// The lines of the engine's events, without the lines that a stage prints.
function eventLines(stdout: string): string[] {
  return stdout
    .split('\n')
    .filter((line) => /^[a-z-]+:\S+: (?:running|done|up to date)/.test(line));
}

void test('repro of one run stage runs only that system and locks only that stage', async () => {
  await using folder = await temporaryRoot(declarations('src'));

  const result = await capricious(
    'repro',
    'run:tiny@test/words',
    '--root',
    folder.path,
  );

  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(eventLines(result.stdout), [
    'run:tiny@test/words: running',
    'run:tiny@test/words: done',
  ]);
  assert.deepEqual(Object.keys(await lockedStages(folder.path)), [
    'run:tiny@test/words',
  ]);
  await readFile(join(folder.path, 'output/runs/tiny/test/words.txt'), 'utf8');
  await assert.rejects(
    stat(join(folder.path, 'output/runs/tiny/test/reverse.txt')),
    { code: 'ENOENT' },
  );
});

// A collection whose queries are a host's records: each row of queries.jsonl
// holds the document that its query asks for, beside its text.
const recordQueries = {
  'data/queries.jsonl': [
    '{"_id":"q1","text":"apple","target":"d3"}',
    '{"_id":"q2","text":"banana","target":"d1"}',
    '{"_id":"q3","text":"cherry","target":"d2"}',
    '',
  ].join('\n'),
  'src/collections/tiny.ts': `import { fileURLToPath } from 'node:url';
import { JsonQrelsLayout } from '@capricious/collections';
import { DirFileSystem } from '@zukhruf/fs';
import { CollectionLoader, HumanGrades } from '@capricious/cli/collection';

export default new CollectionLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  () => new JsonQrelsLayout({
    queries: {
      parse: ({ text, target }) => ({ query: text, target }),
      stringify: ({ query, target }) => ({ text: query, target }),
      fields: ['text', 'target'].map((name) => [
        {
          name,
          type: 'BYTE_ARRAY',
          converted_type: 'UTF8',
          repetition_type: 'REQUIRED',
        },
      ]),
    },
  }),
  new HumanGrades({ relevance: 'graded' }),
  { ignoreIdenticalIds: false, splits: ['test'] },
);
`,
  'src/systems/words.ts': `export default async function target(collection) {
  return {
    unavailable: [],
    retrieve: async (query) => ({
      passages: (await Array.fromAsync(collection.corpus)).map(([id]) => id)
        .map((id) => ({
          passage: { id, source: id, content: id },
          score: id === query.target ? 1 : 0,
        }))
        .toSorted((a, b) => b.score - a.score),
      failures: new Map(),
    }),
  };
}
`,
};

void test.each([{ workers: '1' }, { workers: '2' }], ({ workers }) =>
  test(`a system of a collection whose queries are records gets each record as its layout read it, with --workers ${workers}`, async () => {
    await using folder = await temporaryRoot({
      ...declarations('src'),
      ...recordQueries,
    });

    const result = await capricious(
      'repro',
      'run:tiny@test/words',
      '--workers',
      workers,
      '--root',
      folder.path,
    );

    assert.equal(result.exitCode, 0, result.stderr);
    const firsts = (
      await readFile(
        join(folder.path, 'output/runs/tiny/test/words.txt'),
        'utf8',
      )
    )
      .split('\n')
      .map((line) => line.split(' '))
      .filter(([, , , rank]) => rank === '1')
      .map(([query, , document]) => [query, document]);
    assert.deepEqual(firsts, [
      ['q1', 'd3'],
      ['q2', 'd1'],
      ['q3', 'd2'],
    ]);
  }),
);

// A system file whose retrieve runs the statements, which throw.
function failingSystem(statements: string): string {
  return `import { DirFileSystem } from '@zukhruf/fs';
import { APICallError, LoadAPIKeyError } from 'ai';

export default async function words() {
  return {
    unavailable: [],
    retrieve: async () => {
      ${statements}
    },
  };
}
`;
}

const refusedCall =
  "new APICallError({ message: 'Incorrect API key provided', url: 'https://example.com', requestBodyValues: { input: 'the request body' }, responseBody: 'the response body', statusCode: 401 })";

// The ways to run the system words, and what each says of one that fails.
const runsOfWords = [
  {
    args: ['repro', 'run:tiny@test/words', '--workers', '1'],
    failed: 'The stage "run:tiny@test/words" failed',
  },
  {
    args: ['repro', 'run:tiny@test/words', '--workers', '2'],
    failed: 'The stage "run:tiny@test/words" failed',
  },
  {
    args: ['run', 'tiny-eval', '--limit', '1'],
    failed: 'The system "words" failed on split "test"',
  },
];

void test.each<{
  readonly name: string;
  readonly words: string;
  readonly reason: string;
  readonly args: readonly string[];
  readonly failed: string;
}>(
  [
    {
      name: 'whose build gets a refused model call',
      words: `import { APICallError } from 'ai';

export default async function words() {
  throw ${refusedCall};
}
`,
      reason: 'The model call failed with HTTP 401: Incorrect API key provided',
    },
    {
      name: 'whose query gets a refused model call',
      words: failingSystem(`throw ${refusedCall};`),
      reason: 'The model call failed with HTTP 401: Incorrect API key provided',
    },
    {
      name: 'with no key',
      words: failingSystem(
        "throw new LoadAPIKeyError({ message: 'The API key is missing' });",
      ),
      reason: 'The API key is missing',
    },
    {
      name: 'with a missing file',
      words: failingSystem(
        "await new DirFileSystem('/none').open('missing.txt');",
      ),
      reason:
        '/none has no file "missing.txt": put it there, or correct the name',
    },
  ].flatMap((system) => runsOfWords.map((run) => ({ ...system, ...run }))),
  ({ name, words, reason, args, failed }) =>
    test(`${args.join(' ')} of a system ${name} prints the reason in one line`, async () => {
      // Arrange
      await using folder = await temporaryRoot({
        ...declarations('src'),
        'src/systems/words.ts': words,
      });

      // Act
      const result = await capricious(...args, '--root', folder.path);

      // Assert
      assert.equal(result.exitCode, 1, result.stderr);
      assert.equal(result.stderr, `capricious: ${failed}: ${reason}\n`);
    }),
);

void test.each(runsOfWords, ({ args, failed }) =>
  test(`${args.join(' ')} of a system with a bug over a refused model call prints the stacks without the request`, async () => {
    // Arrange
    await using folder = await temporaryRoot({
      ...declarations('src'),
      'src/systems/words.ts': failingSystem(
        `throw new TypeError('a bug', { cause: ${refusedCall} });`,
      ),
    });

    // Act
    const result = await capricious(...args, '--root', folder.path);

    // Assert
    assert.equal(result.exitCode, 1, result.stderr);
    assert.ok(result.stderr.includes(`Error: ${failed}\n`), result.stderr);
    assert.match(result.stderr, /TypeError: a bug\n\s+at .*words\.ts/);
    assert.match(
      result.stderr,
      /AI_APICallError: Incorrect API key provided\n\s+at .*words\.ts/,
    );
    for (const field of [
      'the request body',
      'requestBodyValues',
      'https://example.com',
      'the response body',
      'responseBody',
    ])
      assert.ok(!result.stderr.includes(field), result.stderr);
  }),
);

void test.each<{
  readonly name: string;
  readonly statements: string;
  readonly printed: string;
}>(
  [
    {
      name: 'an error whose cause is an AggregateError with no message',
      statements:
        "throw new TypeError('fetch failed', { cause: new AggregateError([new Error('connect ECONNREFUSED 127.0.0.1:59999')], '') });",
      printed: 'Error: connect ECONNREFUSED 127.0.0.1:59999',
    },
    {
      name: 'a number',
      statements: 'throw 42;',
      printed: 'a value of type number',
    },
    {
      name: 'null',
      statements: 'throw null;',
      printed: 'a value of type null',
    },
    {
      name: 'an error that is its own cause',
      statements:
        "const error = new Error('cyclic'); error.cause = error; throw error;",
      printed: 'Error: cyclic',
    },
  ],
  ({ name, statements, printed }) =>
    test(`a system that throws ${name} ends the bin with exit 1 and "${printed}" on stderr`, async () => {
      // Arrange
      await using folder = await temporaryRoot({
        ...declarations('src'),
        'src/systems/words.ts': failingSystem(statements),
      });

      // Act
      const result = await capricious(
        'repro',
        'run:tiny@test/words',
        '--root',
        folder.path,
      );

      // Assert
      assert.equal(result.exitCode, 1, result.stderr);
      assert.ok(
        result.stderr.split('\n').includes(`Caused by: ${printed}`),
        result.stderr,
      );
    }),
);

void test('a system that throws an error whose stack is no string prints its message and not the value of its stack', async () => {
  // Arrange
  await using folder = await temporaryRoot({
    ...declarations('src'),
    'src/systems/words.ts': failingSystem(
      "const error = new Error('odd'); error.stack = ['a secret']; throw error;",
    ),
  });

  // Act
  const result = await capricious(
    'repro',
    'run:tiny@test/words',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 1, result.stderr);
  assert.match(result.stderr, /^Caused by: Error: odd$/m);
  assert.ok(!result.stderr.includes('a secret'), result.stderr);
});

// The system words writes a line into builds at the root each time that it is
// built, and then reads a file that is not there.
const countedFailure = `import { appendFile } from 'node:fs/promises';
import { DirFileSystem } from '@zukhruf/fs';

export default async function words() {
  await appendFile(new URL('../../builds', import.meta.url), 'built\\n');
  await new DirFileSystem('/none').open('missing.txt');
}
`;

const wordsFailure =
  'capricious: The stage "run:tiny@test/words" failed: /none has no file "missing.txt": put it there, or correct the name\n';

void test('score of an evaluation with a system that cannot run runs its other system, names the score that did not run and exits 1 with one line', async () => {
  // Arrange
  await using folder = await temporaryRoot({
    ...declarations('src'),
    'src/systems/words.ts': countedFailure,
  });

  // Act
  const result = await capricious('score', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(result.stderr, wordsFailure);
  for (const line of [
    'run:tiny@test/words: failed',
    'run:tiny@test/reverse: done',
    'score:tiny-eval@test: not run, as run:tiny@test/words failed',
  ])
    assert.ok(result.lines.includes(line), result.stdout);
});

void test('run of an evaluation whose two systems cannot run prints their count, then a line for each, and exits 1', async () => {
  // Arrange
  await using folder = await temporaryRoot({
    ...declarations('src'),
    'src/systems/words.ts': countedFailure,
    'src/systems/reverse.ts': countedFailure,
  });

  // Act
  const result = await capricious('run', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(
    result.stderr,
    [
      'capricious: 2 stages failed',
      'The stage "run:tiny@test/words" failed: /none has no file "missing.txt": put it there, or correct the name',
      'The stage "run:tiny@test/reverse" failed: /none has no file "missing.txt": put it there, or correct the name',
      '',
    ].join('\n'),
  );
});

void test('repro of a root with a system that cannot run builds that system once, names the held stages and exits 1', async () => {
  // Arrange: the judge pools the system, so a repro that went on to the judge
  // stages would build it again.
  await using folder = await temporaryRoot({
    ...declarations('src'),
    'src/systems/words.ts': countedFailure,
  });

  // Act
  const result = await capricious('repro', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(result.stderr, wordsFailure);
  assert.equal(await readFile(join(folder.path, 'builds'), 'utf8'), 'built\n');
  assert.ok(
    result.lines.includes(
      'manual stages held: judge:tiny@test/judge, judge-check:tiny@test/judge',
    ),
    result.stdout,
  );
});

void test('a system that reads a missing file prints one line, as a person can put the file there', async () => {
  // Arrange
  await using folder = await temporaryRoot({
    ...declarations('src'),
    'src/systems/words.ts': failingSystem(
      "await new DirFileSystem('/none').open('missing.txt');",
    ),
  });

  // Act
  const result = await capricious(
    'repro',
    'run:tiny@test/words',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 1, result.stderr);
  assert.equal(
    result.stderr,
    'capricious: The stage "run:tiny@test/words" failed: /none has no file "missing.txt": put it there, or correct the name\n',
  );
});

void test('a system whose process fails prints every line of the stderr of that process', async () => {
  // Arrange
  await using folder = await temporaryRoot({
    ...declarations('src'),
    'src/systems/words.ts': failingSystem(
      "const { ExitError } = await import('@zukhruf/process'); throw new ExitError('hf download', { exitCode: 1, stderr: 'Hint: install the skill\\nError: offline mode is enabled\\n' });",
    ),
  });

  // Act
  const result = await capricious(
    'repro',
    'run:tiny@test/words',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 1, result.stderr);
  assert.equal(
    result.stderr,
    'capricious: The stage "run:tiny@test/words" failed: hf download ended (exit code 1): Hint: install the skill\nError: offline mode is enabled\n',
  );
});

void test("a system that answers with the query's own document prints one capricious: message and ends the bin with exit 1", async () => {
  // Arrange
  const files = declarations('src');
  const collection = files['src/collections/tiny.ts'];
  if (collection === undefined)
    throw new Error('The files hold no src/collections/tiny.ts');
  await using folder = await temporaryRoot({
    ...files,
    'data/queries.jsonl': '{"_id":"d1","text":"apple"}\n',
    'data/qrels.json': '{"d1":{"d2":2}}\n',
    'src/collections/tiny.ts': collection.replace(
      'ignoreIdenticalIds: false',
      'ignoreIdenticalIds: true',
    ),
  });

  // Act
  const result = await capricious(
    'repro',
    'run:tiny@test/words',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 1, result.stderr);
  assert.equal(
    result.stderr,
    'capricious: The stage "run:tiny@test/words" failed: words failed on 1 query:\n- d1: the answer holds the query\'s own document "d1", which the filter of the retrieve options leaves out: give the filter to each retriever, or leave the document out before any cut, fusion or rerank\n',
  );
});

// words answers each of n queries with a document that the corpus does not
// hold, a failure that no retry follows.
function failingRoot(n: number) {
  const ids = Array.from({ length: n }, (_, at) => `q${at + 1}`);
  return temporaryRoot({
    ...declarations('src'),
    'data/queries.jsonl': ids
      .map((id) => `{"_id":"${id}","text":"apple"}\n`)
      .join(''),
    // The layout leaves out a query with no grade.
    'data/qrels.json': JSON.stringify(
      Object.fromEntries(ids.map((id) => [id, { d1: 2 }])),
    ),
    'src/systems/words.ts': failingSystem(
      `return { passages: [{ passage: { id: 'x', source: '${foreignSource}', content: '' }, score: 1 }], failures: new Map() };`,
    ),
  });
}

// Long enough that the reasons of 300 queries are more than the 64 KiB that a
// pipe holds.
const foreignSource = 'x'.repeat(200);

const foreignReason = `1 of 1 passages come from documents the corpus does not hold, the first "${foreignSource}": a run ranks documents of the corpus, so give each passage the id of its document as its source`;

function foreignReasons(n: number): Record<string, string> {
  return Object.fromEntries(
    Array.from({ length: n }, (_, at) => [`q${at + 1}`, foreignReason]),
  );
}

function reasonLines(n: number): string {
  return Object.entries(foreignReasons(n))
    .map(([query, reason]) => `- ${query}: ${reason}\n`)
    .join('');
}

void test.each<{
  readonly failed: number;
  readonly before: string;
  readonly after: string;
}>(
  [
    { failed: 20, before: '', after: '' },
    {
      failed: 21,
      before:
        'run:tiny@test/words: capricious repro run:tiny@test/words --json asks the failed queries again and gives each reason\n',
      after: '... and 1 more\n',
    },
  ],
  ({ failed, before, after }) =>
    test(`run with ${failed} failed queries prints 20 reasons${after === '' ? ' and names no other command' : ', the count of the rest and the command that gives them all'}`, async () => {
      // Arrange
      await using folder = await failingRoot(failed);

      // Act
      const result = await capricious(
        'run',
        'tiny-eval',
        '--root',
        folder.path,
      );

      // Assert
      assert.equal(result.exitCode, 1, result.stderr);
      assert.equal(
        result.stderr,
        `${before}capricious: The stage "run:tiny@test/words" failed: words failed on ${failed} queries:\n${reasonLines(20)}${after}`,
      );
    }),
);

void test.each<{ readonly args: readonly string[]; readonly held: string }>(
  [
    { args: ['run', 'tiny-eval'], held: '' },
    { args: ['repro', 'run:tiny@test/words'], held: '' },
    {
      args: ['repro'],
      held: 'manual stages held: judge:tiny@test/judge, judge-check:tiny@test/judge\n',
    },
  ],
  ({ args, held }) =>
    test(`${args.join(' ')} --json with 300 failed queries prints one JSON document with every reason, the error on stderr, and exits 1`, async () => {
      // Arrange
      await using folder = await failingRoot(300);

      // Act
      const result = await capricious(...args, '--json', '--root', folder.path);

      // Assert
      assert.equal(result.exitCode, 1, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), {
        failed: [
          { stage: 'run:tiny@test/words', queries: foreignReasons(300) },
        ],
      });
      assert.equal(
        result.stderr,
        `${held}capricious: The stage "run:tiny@test/words" failed: words failed on 300 queries:\n${reasonLines(20)}... and 280 more\n`,
      );
    }),
);

void test.each<{ readonly args: readonly string[] }>(
  [
    { args: ['run', 'tiny-eval'] },
    { args: ['repro', 'run:tiny@test/words'] },
    { args: ['repro'] },
    { args: ['run', 'tiny-eval', '--limit', '2'] },
  ],
  ({ args }) =>
    test(`${args.join(' ')} --json with no failed query prints an empty list and no progress, and exits 0`, async () => {
      // Arrange
      await using folder = await temporaryRoot(declarations('src'));

      // Act
      const result = await capricious(...args, '--json', '--root', folder.path);

      // Assert
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), { failed: [] });
    }),
);

void test('run --json prints an empty list when the run ends in an error that is of no query', async () => {
  // Arrange
  await using folder = await temporaryRoot({
    ...declarations('src'),
    'src/systems/words.ts': failingSystem("throw new Error('broken');"),
  });

  // Act
  const result = await capricious(
    'run',
    'tiny-eval',
    '--json',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 1, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { failed: [] });
  assert.match(result.stderr, /Error: broken/);
});

void test('run --limit with 20 failed queries prints every reason and names no other command', async () => {
  // Arrange
  await using folder = await failingRoot(30);

  // Act
  const result = await capricious(
    'run',
    'tiny-eval',
    '--limit',
    '20',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 1, result.stderr);
  assert.equal(
    result.stderr,
    `capricious: The system "words" failed on split "test": words failed on 20 queries:\n${reasonLines(20)}`,
  );
});

void test('run --limit with 25 failed queries prints 20 reasons, the count of the rest and a command that gives all 25 as JSON', async () => {
  // Arrange
  await using folder = await failingRoot(30);

  // Act
  const cut = await capricious(
    'run',
    'tiny-eval',
    '--limit',
    '25',
    '--root',
    folder.path,
  );
  const named = cut.stderr.slice(
    'run:tiny@test/words: capricious '.length,
    cut.stderr.indexOf(' asks'),
  );
  const whole = await capricious(...named.split(' '), '--root', folder.path);

  // Assert
  assert.equal(cut.exitCode, 1, cut.stderr);
  assert.equal(named, 'run tiny-eval --limit 25 --json');
  assert.equal(
    cut.stderr,
    `run:tiny@test/words: capricious ${named} asks the first 25 queries again and gives each reason\ncapricious: The system "words" failed on split "test": words failed on 25 queries:\n${reasonLines(20)}... and 5 more\n`,
  );
  assert.equal(whole.exitCode, 1, whole.stderr);
  assert.deepEqual(JSON.parse(whole.stdout), {
    failed: [{ stage: 'run:tiny@test/words', queries: foreignReasons(25) }],
  });
  assert.equal(
    whole.stderr,
    `capricious: The system "words" failed on split "test": words failed on 25 queries:\n${reasonLines(20)}... and 5 more\n`,
  );
});

void test('repro --json of a root whose judge would send a batch warns of the unjudged pairs and names the held stages on stderr, and starts no batch', async () => {
  // Arrange
  await using folder = await temporaryRoot({
    ...declarations('src'),
    'fake-batches.ts': await readFile(
      new URL('./testing/fake-batches.ts', import.meta.url),
      'utf8',
    ),
    'src/judges/judge.ts': fakeJudge({ batches: [[2]] }),
  });

  // Act
  const result = await capricious('repro', '--json', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { failed: [] });
  assert.equal(
    result.stderr,
    [
      'words: Unjudged@2 0.5 > 0: the top holds pairs no one graded; run capricious judge tiny-eval',
      'reverse: Unjudged@2 1 > 0: the top holds pairs no one graded; run capricious judge tiny-eval',
      'manual stages held: judge:tiny@test/judge, judge-check:tiny@test/judge',
      '',
    ].join('\n'),
  );
  assert.ok(!(await readdir(folder.path)).includes('provider'));
});

void test('repro --json of a root with a blocked manual stage names the stage and the reason on stderr', async () => {
  // Arrange
  const record = 'output/decisions/pick/test.0123456789abcdef.json';
  await using folder = await temporaryRoot({
    ...decidedDeclarations(),
    [record]: '{ "name": "pick", "confirmation": { "coll',
  });

  // Act
  const result = await capricious('repro', '--json', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { failed: [] });
  assert.ok(
    result.stderr.endsWith(
      `\nconfirm:pick@test: blocked (manual): ${blocksAsCut(record)}\n`,
    ),
    result.stderr,
  );
});

void test('repro --json of a root with a blocked automatic stage names the stage and the reason once, in the error', async () => {
  // Arrange
  const files = unjudgedDeclarations();
  const comparison = files['src/comparisons/words-vs-reverse.ts'];
  if (comparison === undefined)
    throw new Error('The files hold no src/comparisons/words-vs-reverse.ts');
  await using folder = await temporaryRoot({
    ...files,
    'src/comparisons/words-vs-reverse.ts': comparison.replace(
      "baseline: 'words'",
      "baseline: { system: 'words', at: 'v1' }",
    ),
  });
  await git(folder.path, 'init', '--quiet');
  await git(folder.path, 'commit', '--quiet', '--allow-empty', '-m', 'empty');
  await git(folder.path, 'tag', 'v1');

  // Act
  const result = await capricious('repro', '--json', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { failed: [] });
  assert.equal(
    result.stderr.split('compare:words-vs-reverse: blocked (automatic): ')
      .length,
    2,
    result.stderr,
  );
});

void test('a bug in a system that left a timer running ends the bin with exit 1 before the timer fires', async () => {
  // Arrange
  await using folder = await temporaryRoot({
    ...declarations('src'),
    'src/systems/words.ts': failingSystem(
      "setTimeout(() => process.exit(9), 5_000); throw new Error('broken');",
    ),
  });

  // Act
  const result = await capricious(
    'repro',
    'run:tiny@test/words',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 1, result.stderr);
});

void test('an error that a person can fix, of a system that left a timer running, ends the bin with exit 1 before the timer fires', async () => {
  // Arrange
  await using folder = await temporaryRoot({
    ...declarations('src'),
    'src/systems/words.ts': failingSystem(
      "setTimeout(() => process.exit(9), 5_000); const { ExitError } = await import('@zukhruf/process'); throw new ExitError('hf download', { exitCode: 1, stderr: 'offline mode is enabled' });",
    ),
  });

  // Act
  const result = await capricious(
    'repro',
    'run:tiny@test/words',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 1, result.stderr);
  assert.equal(
    result.stderr,
    'capricious: The stage "run:tiny@test/words" failed: hf download ended (exit code 1): offline mode is enabled\n',
  );
});

// 720,000 characters: more than a pipe or a socket holds, so an exit that does
// not wait for the write cuts the text at any speed of the reader.
void test('a stack text longer than a pipe holds arrives whole', async () => {
  // Arrange
  await using folder = await temporaryRoot({
    ...declarations('src'),
    'src/systems/words.ts': failingSystem(
      "throw new AggregateError(Array.from({ length: 90 }, () => new Error('z'.repeat(8_000))), 'many', { cause: new Error('the last cause') });",
    ),
  });
  const child = spawn(
    process.execPath,
    [cli, 'repro', 'run:tiny@test/words', '--root', folder.path],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );

  // Act
  const closed: Promise<unknown[]> = once(child, 'close');
  const [stderr, [code]] = await Promise.all([text(child.stderr), closed]);

  // Assert
  assert.equal(code, 1);
  assert.equal(stderr.split('z'.repeat(8_000)).length - 1, 90);
  assert.match(stderr, /^Caused by: Error: the last cause$/m);
  assert.ok(stderr.endsWith('\n'));
});

void test('repro of a score stage whose runs are stale runs the runs first, then the score', async () => {
  await using folder = await temporaryRoot(declarations('src'));

  const result = await capricious(
    'repro',
    'score:tiny-eval@test',
    '--root',
    folder.path,
  );

  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(eventLines(result.stdout), [
    'run:tiny@test/words: running',
    'run:tiny@test/words: done',
    'run:tiny@test/reverse: running',
    'run:tiny@test/reverse: done',
    'score:tiny-eval@test: running',
    'score:tiny-eval@test: done',
  ]);
  assert.deepEqual(Object.keys(await lockedStages(folder.path)).toSorted(), [
    'run:tiny@test/reverse',
    'run:tiny@test/words',
    'score:tiny-eval@test',
  ]);
});

void test('repro of a score stage whose inputs did not change does not run it, and says so', async () => {
  await using folder = await temporaryRoot(declarations('src'));
  const first = await capricious(
    'repro',
    'score:tiny-eval@test',
    '--root',
    folder.path,
  );
  assert.equal(first.exitCode, 0, first.stderr);
  const scores = join(folder.path, 'output/scores/tiny-eval/test/words.txt');
  const before = await stat(scores);

  const second = await capricious(
    'repro',
    'score:tiny-eval@test',
    '--root',
    folder.path,
  );

  assert.equal(second.exitCode, 0, second.stderr);
  assert.equal(
    eventLines(second.stdout).at(-1),
    'score:tiny-eval@test: up to date',
  );
  assert.deepEqual(
    eventLines(second.stdout).filter((event) => event.endsWith(': running')),
    [],
  );
  assert.equal((await stat(scores)).mtimeMs, before.mtimeMs);
});

void test.each<{
  readonly stage: string;
  readonly command: string;
  readonly refusal: string;
}>(
  [
    // Its pairs are not known before the runs that it pools.
    {
      stage: 'judge:tiny@test/judge',
      command: 'judge',
      refusal: 'sends a paid batch',
    },
    {
      stage: 'judge-check:tiny@test/judge',
      command: 'judge-check',
      refusal: 'would send 3 requests',
    },
  ],
  ({ stage, command, refusal }) =>
    test(`repro of ${stage} before any system ran is refused with the command that sends its paid batch, and runs nothing`, async () => {
      await using folder = await temporaryRoot(declarations('src'));

      const result = await capricious('repro', stage, '--root', folder.path);

      assert.equal(result.exitCode, 1, result.stdout);
      assert.equal(result.stdout, '');
      assert.equal(
        result.stderr,
        `capricious: ${stage} ${refusal}, which repro never does; run capricious ${command} tiny-eval\n`,
      );
      await assert.rejects(stat(join(folder.path, 'capricious.lock.json')), {
        code: 'ENOENT',
      });
    }),
);

void test('repro of a name that no stage has is refused, with the command that prints every stage', async () => {
  await using folder = await temporaryRoot(declarations('src'));

  const result = await capricious(
    'repro',
    'run:tiny@test/word',
    '--root',
    folder.path,
  );

  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(
    result.stderr,
    'capricious: no stage is named "run:tiny@test/word"; capricious plan prints every stage\n',
  );
});

// The lines of plan for the run stages.
function runStepLines(stdout: string): string[] {
  return stdout.split('\n').filter((line) => line.startsWith('run:'));
}

void test('plan after a complete run shows every run stage up to date', async () => {
  await using folder = await temporaryRoot(declarations('src'));
  const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.equal(ran.exitCode, 0, ran.stderr);

  const result = await capricious('plan', '--root', folder.path);

  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(runStepLines(result.stdout), [
    'run:tiny@test/words: skip (automatic): up to date',
    'run:tiny@test/reverse: skip (automatic): up to date',
  ]);
});

void test('a system that retrieves nothing for every query writes an empty run file, and score gives it 0 on every judged query', async () => {
  await using folder = await temporaryRoot({
    ...declarations('src'),
    'src/systems/reverse.ts': `export default async function reverse() {
  return {
    unavailable: [],
    retrieve: async () => ({ passages: [], failures: new Map() }),
  };
}
`,
  });

  const result = await capricious('score', 'tiny-eval', '--root', folder.path);

  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(
    await readFile(
      join(folder.path, 'output/runs/tiny/test/reverse.txt'),
      'utf8',
    ),
    '',
  );
  const scores = await readFile(
    join(folder.path, 'output/scores/tiny-eval/test/reverse.txt'),
    'utf8',
  );
  assert.deepEqual(
    scores
      .split('\n')
      .filter((line) => /^nDCG@10\tq\d/.test(line))
      .map((line) => line.split('\t').slice(1)),
    [
      ['q1', '0'],
      ['q2', '0'],
      ['q3', '0'],
    ],
  );
});

void test('a second run of an evaluation runs none of its systems', async () => {
  await using folder = await temporaryRoot(declarations('src'));
  const first = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.equal(first.exitCode, 0, first.stderr);

  const second = await capricious('run', 'tiny-eval', '--root', folder.path);

  assert.equal(second.exitCode, 0, second.stderr);
  assert.deepEqual(eventLines(second.stdout), [
    'run:tiny@test/words: up to date',
    'run:tiny@test/reverse: up to date',
  ]);
});

void test("an edit of one system's file after a run makes only that system's run stage stale", async () => {
  await using folder = await temporaryRoot(declarations('src'));
  const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.equal(ran.exitCode, 0, ran.stderr);
  await appendFile(join(folder.path, 'src/systems/words.ts'), '// edited\n');

  const result = await capricious('plan', '--root', folder.path);

  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(runStepLines(result.stdout), [
    'run:tiny@test/words: run (automatic): module "src/systems/words.ts" modified',
    'run:tiny@test/reverse: skip (automatic): up to date',
  ]);
});

// Brings every automatic stage of tiny up to date: the report, which runs
// the runs, the scores and the comparison, and the agreement of a check.
// The judge stays stale, as it would send a paid batch; the repro of the
// agreement brings the judge check up to date, as its check holds every
// pair that people graded, so it would send none (#8387).
async function runEveryAutomaticStage(folder: string): Promise<void> {
  const reported = await capricious(
    'report',
    'words-vs-reverse',
    '--root',
    folder,
  );
  assert.equal(reported.exitCode, 0, reported.stderr);
  await writeJudgments(folder, check, everyPair2);
  const agreed = await capricious(
    'repro',
    'agreement:tiny@test/judge',
    '--root',
    folder,
  );
  assert.equal(agreed.exitCode, 0, agreed.stderr);
}

void test('plan --check after every automatic stage ran exits 0 and names the stale manual stages in its last line', async () => {
  await using folder = await temporaryRoot(declarations('src'));
  await runEveryAutomaticStage(folder.path);

  const result = await capricious('plan', '--check', '--root', folder.path);

  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.equal(
    result.stdout.trimEnd().split('\n').at(-1),
    'manual stages not checked: judge:tiny@test/judge',
  );
});

void test('repro with no stage brings every stale automatic stage up to date with the judge check that would send no request, holds and names the judge that would send, and plan --check then exits 0', async () => {
  // Arrange
  await using folder = await temporaryRoot(declarations('src'));
  await writeJudgments(folder.path, check, everyPair2);

  // Act
  const result = await capricious('repro', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  const lines = result.stdout.trimEnd().split('\n');
  for (const stage of [
    'run:tiny@test/words',
    'run:tiny@test/reverse',
    'agreement:tiny@test/judge',
    'report:words-vs-reverse',
    'judge-check:tiny@test/judge',
  ])
    assert.ok(lines.includes(`${stage}: done`), result.stdout);
  assert.equal(lines.at(-1), 'manual stages held: judge:tiny@test/judge');
  const checked = await capricious('plan', '--check', '--root', folder.path);
  assert.equal(checked.exitCode, 0, checked.stderr);
  assert.equal(
    checked.stdout.trimEnd().split('\n').at(-1),
    'manual stages not checked: judge:tiny@test/judge',
  );
});

void test('the agreement of a judge whose routes send the same request counts each check once, as SciFact fails over between three providers of one model', async () => {
  // Arrange
  await using folder = await temporaryRoot({
    ...declarations('src'),
    'src/judges/judge.ts': `import { Failover, NoNewCompletedFor, Route } from '@zukhruf/batch';
import { UmbrelaJudge } from '@capricious/assessor';

const route = () => new Route({ api: { provider: 'none', doStartBatch() {} }, model: 'none' });
export default { prompt: new UmbrelaJudge(), sending: new Failover([route(), route()], new NoNewCompletedFor(60_000)), sampling: { kind: 'fixed' } };
`,
  });
  await writeJudgments(folder.path, check, everyPair2);

  // Act
  const result = await capricious('repro', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(
    result.stdout.split('\n').includes('agreement:tiny@test/judge: done'),
    result.stdout,
  );
});

void test("plan --check after an edit of one system's file exits 1, names each stale automatic stage and the repro of the root that brings them up to date", async () => {
  await using folder = await temporaryRoot(declarations('src'));
  await runEveryAutomaticStage(folder.path);
  await appendFile(join(folder.path, 'src/systems/words.ts'), '// edited\n');

  const result = await capricious('plan', '--check', '--root', folder.path);

  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(
    result.stderr,
    `capricious: 4 stale automatic stages: run:tiny@test/words, score:tiny-eval@test, compare:words-vs-reverse, report:words-vs-reverse; run capricious repro --root ${relative(process.cwd(), folder.path)}\n`,
  );
});

// 2,000 systems with names of 200 characters: the plan is more than a pipe or
// a socket holds, so an exit that does not wait for stdout cuts it.
void test('plan --check of stale stages prints a plan longer than a pipe holds whole, then exits 1', async () => {
  // Arrange
  const files = declarations('src');
  const evaluation = files['src/evaluations/tiny-eval.ts'];
  if (evaluation === undefined)
    throw new Error('The files hold no src/evaluations/tiny-eval.ts');
  const names = Array.from({ length: 2_000 }, (_, at) =>
    `s${at}-`.padEnd(200, 'x'),
  );
  await using folder = await temporaryRoot({
    ...files,
    'src/evaluations/tiny-eval.ts': evaluation.replace(
      'systems: { words, reverse }',
      "systems: { words, reverse, ...Object.fromEntries(Array.from({ length: 2_000 }, (_, at) => [`s${at}-`.padEnd(200, 'x'), words])) }",
    ),
  });

  // Act
  const result = await capricious('plan', '--check', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stderr);
  const planned = new Set(result.lines.map((line) => line.split(': ', 1)[0]));
  assert.deepEqual(
    names.filter((name) => !planned.has(`run:tiny@test/${name}`)),
    [],
  );
  assert.ok(
    result.stdout.endsWith(
      '\nmanual stages not checked: judge:tiny@test/judge, judge-check:tiny@test/judge\n',
    ),
    result.stdout.slice(-300),
  );
});

// The tiny collection, whose layout fails to read it, as a Hub collection
// does on a runner with no cache and no network, while a file offline is in
// the root. The marker is no file of a stage, so no stage's fingerprint
// changes with it.
const offlineTiny = `import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { JsonQrelsLayout } from '@capricious/collections';
import { DirFileSystem } from '@zukhruf/fs';
import { CollectionLoader, HumanGrades } from '@capricious/cli/collection';

class OfflineLayout extends JsonQrelsLayout {
  async read(fileSystem) {
    if (existsSync(fileURLToPath(new URL('../../offline', import.meta.url))))
      throw new TypeError('fetch failed');
    return super.read(fileSystem);
  }
}

export default new CollectionLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  () => new OfflineLayout(),
  new HumanGrades({ relevance: 'graded' }),
  { ignoreIdenticalIds: false, splits: ['test'] },
);
`;

void test('plan --check reads no collection to estimate a held judge stage: on a collection that cannot be read, it exits 0 when every automatic stage is up to date', async () => {
  // Arrange
  await using folder = await temporaryRoot({
    ...declarations('src'),
    'src/collections/tiny.ts': offlineTiny,
  });
  await runEveryAutomaticStage(folder.path);
  await writeFile(join(folder.path, 'offline'), '');
  // plan estimates the held judge stages, so it reads the collection.
  const planned = await capricious('plan', '--root', folder.path);
  assert.equal(planned.exitCode, 1, planned.stdout);
  assert.match(planned.stderr, /fetch failed/);

  // Act
  const result = await capricious('plan', '--check', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.ok(
    result.stdout
      .split('\n')
      .includes('judge:tiny@test/judge: hold (manual): stale: never run'),
    result.stdout,
  );
});

void test('plan --check --json after an edit of a system prints the plan with the check: the stale automatic stages and the stale judge stage, and not the judge check, which reads no run', async () => {
  await using folder = await temporaryRoot(declarations('src'));
  await runEveryAutomaticStage(folder.path);
  await appendFile(join(folder.path, 'src/systems/words.ts'), '// edited\n');

  const result = await capricious(
    'plan',
    '--check',
    '--json',
    '--root',
    folder.path,
  );

  assert.equal(result.exitCode, 1, result.stdout);
  assert.deepEqual(
    z.object({ check: z.unknown() }).parse(JSON.parse(result.stdout)).check,
    {
      ok: false,
      stale: [
        'run:tiny@test/words',
        'score:tiny-eval@test',
        'compare:words-vs-reverse',
        'report:words-vs-reverse',
      ],
      blocked: [],
      manual: ['judge:tiny@test/judge'],
    },
  );
});

// The check file of tiny that most tests write.
const check = 'output/judge-checks/tiny/test/judge/check.json';

// A grade of 2 for each pair that people graded.
const everyPair2 = { q1: { d1: 2 }, q2: { d2: 2 }, q3: { d3: 2 } };

// The number of pairs that plan says the held judge check sends.
function checkPairs(stdout: string): string | undefined {
  return stdout
    .split('\n')
    .find((line) => line.startsWith('judge-check:tiny@test/judge: '))
    ?.split('; ')
    .at(-1)
    ?.split(',')[0];
}

void test('plan of a judge check whose every graded pair a check holds with the request the judge sends now shows 0 pairs', async () => {
  await using folder = await temporaryRoot(declarations('src'));
  const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.equal(ran.exitCode, 0, ran.stderr);
  await writeJudgments(folder.path, check, everyPair2);

  const result = await capricious('plan', '--root', folder.path);

  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(checkPairs(result.stdout), '0 pairs');
});

void test.each<{ readonly change: string; readonly judge: string }>(
  [
    {
      change: 'model',
      judge: `import { Route, WaitForEnd } from '@zukhruf/batch';
import { UmbrelaJudge } from '@capricious/assessor';

export default { prompt: new UmbrelaJudge(), sending: new WaitForEnd(new Route({ api: { provider: 'none', doStartBatch() {} }, model: 'other' })), sampling: { kind: 'fixed' } };
`,
    },
    {
      change: 'sampling',
      judge: `import { Route, WaitForEnd } from '@zukhruf/batch';
import { UmbrelaJudge } from '@capricious/assessor';

export default { prompt: new UmbrelaJudge(), sending: new WaitForEnd(new Route({ api: { provider: 'none', doStartBatch() {} }, model: 'none' })), sampling: { kind: 'temperature', temperature: 0 } };
`,
    },
    {
      change: 'prompt',
      judge: `import { Route, WaitForEnd } from '@zukhruf/batch';
import { RubricJudge } from '@capricious/assessor';

export default { prompt: new RubricJudge({ template: 'Is {passage} about {query}?', grades: [0, 1, 2, 3] }), sending: new WaitForEnd(new Route({ api: { provider: 'none', doStartBatch() {} }, model: 'none' })), sampling: { kind: 'fixed' } };
`,
    },
  ],
  ({ change, judge }) =>
    test(`plan of a judge check after a change of the judge's ${change} shows every graded pair again`, async () => {
      await using folder = await temporaryRoot({
        ...declarations('src'),
        'src/judges/judge.ts': judge,
      });
      const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
      assert.equal(ran.exitCode, 0, ran.stderr);
      await writeJudgments(folder.path, check, everyPair2);

      const result = await capricious('plan', '--root', folder.path);

      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(checkPairs(result.stdout), '3 pairs');
    }),
);

// The agreement file of tiny's check, as the agreement stage writes it.
async function readAgreement(folder: string): Promise<unknown> {
  return JSON.parse(
    await readFile(
      join(folder, 'output/agreements/tiny/test/judge.json'),
      'utf8',
    ),
  );
}

// People grade tiny's d1 2, d2 2 and d3 1 (q1, q2 and q3); this check grades
// d1 2, d2 1 and d3 1.
const gradedCheck = { q1: { d1: 2 }, q2: { d2: 1 }, q3: { d3: 1 } };

// The agreement of tiny's people with gradedCheck: rows are the people's
// grade, columns the judge's, both 0 to 3. Kappa and alpha are the values of
// scikit-learn and krippendorff for people [2, 2, 1] and judge [2, 1, 1]; at
// level 1 people found every pair relevant and at level 3 none, so each holds
// one rate and no kappa.
const gradedAgreement = {
  gradedPairs: 3,
  kind: 'graded',
  pairs: 3,
  matrix: {
    human: [0, 1, 2, 3],
    judge: [0, 1, 2, 3],
    counts: [
      [0, 0, 0, 0],
      [0, 1, 0, 0],
      [0, 1, 1, 0],
      [0, 0, 0, 0],
    ],
  },
  kappa: { quadratic: 0.3999999999999999 },
  alpha: 0.4444444444444444,
  atRelevanceLevel: {
    1: { people: 'all-relevant', truePositiveRate: 1 },
    2: {
      people: 'both',
      truePositiveRate: 0.5,
      falsePositiveRate: 0,
      kappa: 0.3999999999999999,
    },
    3: { people: 'none-relevant', falsePositiveRate: 0 },
  },
  ranking: { systems: ['words', 'reverse'], tooFew: true },
};

void test('the agreement of a check with people who gave more than one grade holds the matrix, the quadratic kappa, the kappa at each relevance level and the ordinal alpha, and no tau of fewer than 5 systems', async () => {
  // Arrange
  await using folder = await temporaryRoot(declarations('src'));
  await writeJudgments(folder.path, check, gradedCheck);

  // Act
  const result = await capricious(
    'repro',
    'agreement:tiny@test/judge',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await readAgreement(folder.path), gradedAgreement);
  const lines = result.stdout.split('\n');
  assert.ok(
    lines.includes(
      '3 pairs: quadratic kappa 0.4000, ordinal alpha 0.4444; kappa at relevance level 2 0.4000',
    ),
    result.stdout,
  );
  assert.ok(
    lines.includes(
      'true positive rate at relevance level 1 100.0%, 2 50.0%; false positive rate at relevance level 2 0.0%, 3 0.0%',
    ),
    result.stdout,
  );
  assert.ok(
    lines.includes('ranking: 2 systems, fewer than 5: no tau'),
    result.stdout,
  );
});

void test('the agreement of a check with people who gave every pair one grade holds the true positive rate of the judge at each level that their grade reaches, its false positive rate at each level above, and no kappa', async () => {
  // Arrange
  await using folder = await temporaryRoot({
    ...declarations('src'),
    'data/qrels.json': '{"q1":{"d1":1},"q2":{"d2":1},"q3":{"d3":1}}\n',
  });
  await writeJudgments(folder.path, check, {
    q1: { d1: 3 },
    q2: { d2: 1 },
    q3: { d3: 0 },
  });

  // Act
  const result = await capricious(
    'repro',
    'agreement:tiny@test/judge',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await readAgreement(folder.path), {
    gradedPairs: 3,
    kind: 'one-class',
    pairs: 3,
    humanGrade: 1,
    judgeGrades: { 0: 1, 1: 1, 2: 0, 3: 1 },
    atRelevanceLevel: {
      1: { people: 'all-relevant', truePositiveRate: 2 / 3 },
      2: { people: 'none-relevant', falsePositiveRate: 1 / 3 },
      3: { people: 'none-relevant', falsePositiveRate: 1 / 3 },
    },
    ranking: { systems: ['words', 'reverse'], tooFew: true },
  });
  const lines = result.stdout.split('\n');
  assert.ok(
    lines.includes(
      '3 pairs, people graded each 1: the judge graded 0 1, 1 1, 2 0, 3 1',
    ),
    result.stdout,
  );
  assert.ok(
    lines.includes(
      'true positive rate at relevance level 1 66.7%; false positive rate at relevance level 2 33.3%, 3 33.3%',
    ),
    result.stdout,
  );
});

void test('the agreement of a binary collection holds both rates and the kappa of the judge with the people at each relevance level, and names the level of the collection', async () => {
  // Arrange
  const files = declarations('src');
  const collection = files['src/collections/tiny.ts'];
  if (collection === undefined)
    throw new Error('The files hold no src/collections/tiny.ts');
  await using folder = await temporaryRoot({
    ...files,
    'data/qrels.json': '{"q1":{"d1":1},"q2":{"d2":1},"q3":{"d3":0}}\n',
    'src/collections/tiny.ts': collection.replace(
      "{ relevance: 'graded' }",
      "{ relevance: 'binary', relevanceLevel: 2 }",
    ),
  });
  await writeJudgments(folder.path, check, gradedCheck);

  // Act
  const result = await capricious(
    'repro',
    'agreement:tiny@test/judge',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  // People [1, 1, 0] and the judge [2, 1, 1]: at level 1 the judge says
  // relevant to all three, at 2 to d1 alone, at 3 to none.
  assert.deepEqual(await readAgreement(folder.path), {
    gradedPairs: 3,
    kind: 'binary',
    pairs: 3,
    relevanceLevel: 2,
    matrix: {
      human: [0, 1],
      judge: [0, 1, 2, 3],
      counts: [
        [0, 1, 0, 0],
        [0, 1, 1, 0],
      ],
    },
    atRelevanceLevel: {
      1: {
        people: 'both',
        truePositiveRate: 1,
        falsePositiveRate: 1,
        kappa: 0,
      },
      2: {
        people: 'both',
        truePositiveRate: 0.5,
        falsePositiveRate: 0,
        kappa: 0.3999999999999999,
      },
      3: {
        people: 'both',
        truePositiveRate: 0,
        falsePositiveRate: 0,
        kappa: 0,
      },
    },
    ranking: { systems: ['words', 'reverse'], tooFew: true },
  });
});

void test('the agreement counts only the grades of a check that the judge would send as the same request now, not those of a check with other settings', async () => {
  // Arrange
  await using folder = await temporaryRoot(declarations('src'));
  await writeJudgments(
    folder.path,
    'output/judge-checks/tiny/test/judge/shorter.json',
    { q1: { d1: 0 }, q2: { d2: 0 }, q3: { d3: 0 } },
    { maxOutputTokens: 5 },
  );
  await writeJudgments(
    folder.path,
    'output/judge-checks/tiny/test/judge/current.json',
    gradedCheck,
  );

  // Act
  const result = await capricious(
    'repro',
    'agreement:tiny@test/judge',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await readAgreement(folder.path), gradedAgreement);
  assert.ok(
    result.stdout
      .split('\n')
      .includes(
        '2 checks: 3 of 3 graded pairs checked with the request the judge sends now',
      ),
    result.stdout,
  );
});

void test('the agreement of checks that hold no grade with the request the judge sends now is of kind no-pairs, printed in one line, and the stage succeeds', async () => {
  // Arrange
  await using folder = await temporaryRoot(declarations('src'));
  await writeJudgments(folder.path, check, everyPair2, { maxOutputTokens: 5 });

  // Act
  const result = await capricious(
    'repro',
    'agreement:tiny@test/judge',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await readAgreement(folder.path), {
    gradedPairs: 3,
    kind: 'no-pairs',
  });
  assert.ok(
    result.stdout
      .split('\n')
      .includes(
        'no pair: no check holds a grade of a pair that people graded with the request the judge sends now',
      ),
    result.stdout,
  );
  assert.ok(
    result.stdout
      .split('\n')
      .includes(
        '1 check: 0 of 3 graded pairs checked with the request the judge sends now',
      ),
    result.stdout,
  );
});

void test("the agreement of a graded collection whose people gave a grade the judge cannot give is refused in one line that names the query, the document, the grade and the judge's grades", async () => {
  // Arrange
  await using folder = await temporaryRoot({
    ...declarations('src'),
    'data/qrels.json': '{"q1":{"d1":2},"q2":{"d2":2},"q3":{"d3":3}}\n',
    'src/judges/judge.ts': `import { Route, WaitForEnd } from '@zukhruf/batch';
import { RubricJudge } from '@capricious/assessor';

export default { prompt: new RubricJudge({ template: 'Is {passage} about {query}?', grades: [0, 1, 2] }), sending: new WaitForEnd(new Route({ api: { provider: 'none', doStartBatch() {} }, model: 'none' })), sampling: { kind: 'fixed' } };
`,
  });
  await writeJudgments(folder.path, check, everyPair2);

  // Act
  const result = await capricious(
    'repro',
    'agreement:tiny@test/judge',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(
    result.stderr,
    `capricious: The stage "agreement:tiny@test/judge" failed: A graded collection's people grade on its judge's grades, 0, 1, 2: the grade of "d3" for query "q3" is 3\n`,
  );
});

void test('the agreement of 5 systems holds, for each measure, the tau of their mean scores under the people grades and under the judge grades of the same pairs', async () => {
  // Arrange
  const files = declarations('src');
  const evaluation = files['src/evaluations/tiny-eval.ts'];
  if (evaluation === undefined)
    throw new Error('The files hold no src/evaluations/tiny-eval.ts');
  await using folder = await temporaryRoot({
    ...files,
    'src/evaluations/tiny-eval.ts': evaluation
      .replace(
        'systems: { words, reverse }',
        "systems: { words, reverse, 'words-2': words, 'reverse-2': reverse, 'words-3': words }",
      )
      .replace(
        'measures: [new NormalizedDcg({ k: 10 })]',
        'measures: [new NormalizedDcg({ k: 10 }), new NormalizedDcg({ k: 1 })]',
      ),
  });
  await writeJudgments(folder.path, check, gradedCheck);

  // Act
  const result = await capricious(
    'repro',
    'agreement:tiny@test/judge',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  const { ranking } = z
    .object({
      ranking: z.object({
        systems: z.array(z.string()),
        measures: z.array(
          z.object({ measure: z.string(), tau: z.number(), p: z.number() }),
        ),
      }),
    })
    .parse(await readAgreement(folder.path));
  assert.deepEqual(ranking.systems, [
    'words',
    'reverse',
    'words-2',
    'reverse-2',
    'words-3',
  ]);
  // Each system ranks the one graded document of each query first (words) or
  // last (reverse), under either grades: the two rankings agree.
  assert.deepEqual(
    ranking.measures.map(({ measure, tau }) => ({ measure, tau })),
    [
      { measure: 'nDCG@10', tau: 1 },
      { measure: 'nDCG@1', tau: 1 },
    ],
  );
});

void test('the agreement is up to date when no check changed, and stale when a check file is added', async () => {
  // Arrange
  await using folder = await temporaryRoot(declarations('src'));
  await writeJudgments(folder.path, check, gradedCheck);
  const first = await capricious(
    'repro',
    'agreement:tiny@test/judge',
    '--root',
    folder.path,
  );
  assert.equal(first.exitCode, 0, first.stderr);

  // Act
  const again = await capricious(
    'repro',
    'agreement:tiny@test/judge',
    '--root',
    folder.path,
  );
  await writeJudgments(
    folder.path,
    'output/judge-checks/tiny/test/judge/shorter.json',
    everyPair2,
    { maxOutputTokens: 5 },
  );
  const planned = await capricious('plan', '--root', folder.path);

  // Assert
  assert.equal(again.exitCode, 0, again.stderr);
  assert.deepEqual(eventLines(again.stdout), [
    'agreement:tiny@test/judge: up to date',
  ]);
  assert.equal(planned.exitCode, 0, planned.stderr);
  const step = planned.stdout
    .split('\n')
    .find((line) => line.startsWith('agreement:tiny@test/judge: '));
  assert.match(
    step ?? planned.stdout,
    /^agreement:tiny@test\/judge: run \(automatic\): /,
  );
});

// plan's line of the agreement stage of tiny's check.
function agreementStep(stdout: string): string | undefined {
  return stdout
    .split('\n')
    .find((line) => line.startsWith('agreement:tiny@test/judge: '));
}

void test('plan shows the agreement of a judge that no check ran for as a stage to run, and repro of it writes no pairs and names the judge-check command', async () => {
  // Arrange
  await using folder = await temporaryRoot(declarations('src'));

  // Act
  const planned = await capricious('plan', '--root', folder.path);
  const reproduced = await capricious(
    'repro',
    'agreement:tiny@test/judge',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(planned.exitCode, 0, planned.stderr);
  assert.match(
    agreementStep(planned.stdout) ?? planned.stdout,
    /^agreement:tiny@test\/judge: run \(automatic\): /,
  );
  assert.equal(reproduced.exitCode, 0, reproduced.stderr);
  assert.ok(
    reproduced.stdout
      .split('\n')
      .includes('no judge-check yet: run capricious judge-check tiny-eval'),
    reproduced.stdout,
  );
  assert.doesNotMatch(reproduced.stdout, /^no pair: /m);
  assert.deepEqual(await readAgreement(folder.path), {
    gradedPairs: 3,
    kind: 'no-pairs',
  });
});

void test('repro with no stage before any judge-check writes the agreement with no pairs, and plan --check then exits 0', async () => {
  // Arrange
  await using folder = await temporaryRoot(declarations('src'));

  // Act
  const reproduced = await capricious('repro', '--root', folder.path);
  const checked = await capricious('plan', '--check', '--root', folder.path);

  // Assert
  assert.equal(reproduced.exitCode, 0, reproduced.stderr);
  assert.ok(
    eventLines(reproduced.stdout).includes('agreement:tiny@test/judge: done'),
    reproduced.stdout,
  );
  assert.deepEqual(await readAgreement(folder.path), {
    gradedPairs: 3,
    kind: 'no-pairs',
  });
  assert.equal(checked.exitCode, 0, checked.stderr);
  assert.equal(checked.stderr, '');
});

void test('plan shows the agreement of a judge that a check ran for as a stage to run, also when the check folder holds no file', async () => {
  // Arrange
  await using folder = await temporaryRoot(declarations('src'));
  await mkdir(join(folder.path, 'output/judge-checks/tiny/test/judge'), {
    recursive: true,
  });

  // Act
  const planned = await capricious('plan', '--root', folder.path);

  // Assert
  assert.equal(planned.exitCode, 0, planned.stderr);
  assert.match(
    agreementStep(planned.stdout) ?? planned.stdout,
    /^agreement:tiny@test\/judge: run \(automatic\): /,
  );
});

void test("the agreement is stale when the collection's files change, as the people's grades it compares with may have", async () => {
  // Arrange
  await using folder = await temporaryRoot(declarations('src'));
  await writeJudgments(folder.path, check, gradedCheck);
  const first = await capricious(
    'repro',
    'agreement:tiny@test/judge',
    '--root',
    folder.path,
  );
  assert.equal(first.exitCode, 0, first.stderr);
  // The same grades in other bytes: a new snapshot of the collection.
  await writeFile(
    join(folder.path, 'data/qrels.json'),
    '{ "q1": { "d1": 2 }, "q2": { "d2": 2 }, "q3": { "d3": 1 } }\n',
  );

  // Act
  const planned = await capricious('plan', '--root', folder.path);

  // Assert
  assert.equal(planned.exitCode, 0, planned.stderr);
  assert.match(
    agreementStep(planned.stdout) ?? planned.stdout,
    /^agreement:tiny@test\/judge: run \(automatic\): .*definition/,
  );
});

// tiny as one collection of two splits, as BEIR keeps a folder: the corpus
// and the queries are shared, and qrels/<split>.tsv judges q1 and q2 in dev
// and q3 in test.
function twoSplits(splits: string): Record<string, string> {
  return {
    'data/qrels/dev.tsv': 'query-id\tcorpus-id\tscore\nq1\td1\t2\nq2\td2\t2\n',
    'data/qrels/test.tsv': 'query-id\tcorpus-id\tscore\nq3\td3\t1\n',
    'src/collections/tiny.ts': `import { fileURLToPath } from 'node:url';
import { BeirLayout } from '@capricious/collections';
import { DirFileSystem } from '@zukhruf/fs';
import { CollectionLoader, HumanGrades } from '@capricious/cli/collection';

export default new CollectionLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  (split) => new BeirLayout({ split }),
  new HumanGrades({ relevance: 'graded' }),
  { ignoreIdenticalIds: false, splits: ${splits} },
);
`,
  };
}

// words-vs-reverse with the split it names, or none.
function comparisonOfSplit(split: string | undefined): string {
  return `import evaluation from '../evaluations/tiny-eval.ts';

export default {
  evaluation,
  design: { kind: 'many-to-one', baseline: 'words', changes: ['reverse'], primary: 'nDCG@10', secondaries: [] },
  test: { resamples: 100, seed: 1 },${split === undefined ? '' : `\n  split: '${split}',`}
};
`;
}

// The query ids of the run file of words.
async function runQueries(path: string): Promise<string[]> {
  const run = new TrecRun().parse(await readFile(path, 'utf8'), {
    name: 'words',
  });
  return [...run.queries];
}

void test('a collection of two splits runs each split as stages of its own, each with a run file of its own queries', async () => {
  await using folder = await temporaryRoot({
    ...declarations('src'),
    ...twoSplits(`['dev', 'test']`),
    'src/comparisons/words-vs-reverse.ts': comparisonOfSplit('test'),
  });

  const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
  const planned = await capricious('plan', '--root', folder.path);

  assert.equal(ran.exitCode, 0, ran.stderr);
  assert.deepEqual(eventLines(ran.stdout).toSorted(), [
    'run:tiny@dev/reverse: done',
    'run:tiny@dev/reverse: running',
    'run:tiny@dev/words: done',
    'run:tiny@dev/words: running',
    'run:tiny@test/reverse: done',
    'run:tiny@test/reverse: running',
    'run:tiny@test/words: done',
    'run:tiny@test/words: running',
  ]);
  const runs = join(folder.path, 'output/runs/tiny');
  assert.deepEqual(await runQueries(join(runs, 'dev/words.txt')), ['q1', 'q2']);
  assert.deepEqual(await runQueries(join(runs, 'test/words.txt')), ['q3']);
  assert.equal(planned.exitCode, 0, planned.stderr);
  assert.deepEqual(
    planned.stdout
      .split('\n')
      .filter((line) => /^(?:run|score):/.test(line))
      .toSorted(),
    [
      'run:tiny@dev/reverse: skip (automatic): up to date',
      'run:tiny@dev/words: skip (automatic): up to date',
      'run:tiny@test/reverse: skip (automatic): up to date',
      'run:tiny@test/words: skip (automatic): up to date',
      'score:tiny-eval@dev: run (automatic): never run',
      'score:tiny-eval@test: run (automatic): never run',
    ],
  );
});

void test.each<{
  readonly name: string;
  readonly split: string | undefined;
  readonly problem: string;
}>(
  [
    {
      name: 'names no split',
      split: undefined,
      problem: 'split: no split is named, and the collection has 2: dev, test',
    },
    {
      name: 'names a split the collection lacks',
      split: 'train',
      problem: 'split: the collection has no split "train"; it has: dev, test',
    },
  ],
  ({ name, split, problem }) =>
    test(`a comparison of a collection of two splits that ${name} is refused, and the problem names the splits`, async () => {
      await using folder = await temporaryRoot({
        ...declarations('src'),
        ...twoSplits(`['dev', 'test']`),
        'src/comparisons/words-vs-reverse.ts': comparisonOfSplit(split),
      });

      const result = await capricious('list', '--root', folder.path);

      assert.equal(result.exitCode, 1, result.stdout);
      assert.ok(
        result.stderr.split('\n').includes(`- ${problem}`),
        result.stderr,
      );
    }),
);

void test.each<{
  readonly name: string;
  readonly splits: string;
  readonly problem: string;
}>(
  [
    {
      name: 'a split with "@"',
      splits: `['dev', 'test@1']`,
      problem:
        'collection.splits.1: names a stage, a folder and a glob: letters, digits, "_", "." and "-", not "." or ".."',
    },
    {
      name: 'a split with "/"',
      splits: `['dev/1']`,
      problem:
        'collection.splits.0: names a stage, a folder and a glob: letters, digits, "_", "." and "-", not "." or ".."',
    },
    {
      name: 'a split with a glob character',
      splits: `['dev', 'd?v']`,
      problem:
        'collection.splits.1: names a stage, a folder and a glob: letters, digits, "_", "." and "-", not "." or ".."',
    },
    {
      name: 'a split named twice',
      splits: `['dev', 'dev']`,
      problem: 'collection.splits: names dev twice',
    },
  ],
  ({ name, splits, problem }) =>
    test(`a collection with ${name} is refused, and its evaluation names the problem`, async () => {
      await using folder = await temporaryRoot({
        ...declarations('src'),
        ...twoSplits(splits),
      });

      const result = await capricious('list', '--root', folder.path);

      assert.equal(result.exitCode, 1, result.stdout);
      assert.ok(
        result.stderr.split('\n').includes(`- ${problem}`),
        result.stderr,
      );
    }),
);

void test.each(
  [
    { folder: 'evaluations', failed: '1 of 2 evaluations do not load' },
    { folder: 'comparisons', failed: '1 of 2 comparisons do not load' },
    { folder: 'decisions', failed: '1 of 1 decisions do not load' },
    { folder: 'checks', failed: '1 of 1 checks do not load' },
  ],
  ({ folder, failed }) =>
    test(`list of a root with a dangling link in ${folder} names the file that cannot be opened, and lists it as no known name`, async () => {
      // Arrange
      await using root = await temporaryRoot(declarations('src'));
      const file = join(root.path, 'src', folder, 'gone.ts');
      await mkdir(join(root.path, 'src', folder), { recursive: true });
      await symlink(join(root.path, 'no-such-file.ts'), file);

      // Act
      const result = await capricious('list', '--root', root.path);

      // Assert
      assert.equal(result.exitCode, 1, result.stdout);
      assert.equal(
        result.stderr,
        `capricious: ${failed}\n${file} has 1 problem:\n- cannot be opened: the folder lists it, but Node finds no file there, as for a symbolic link whose target is gone\n`,
      );
    }),
);

void test('list of a root with a dangling link in collections, which no evaluation imports, loads every declaration', async () => {
  // Arrange
  await using root = await temporaryRoot(declarations('src'));
  await symlink(
    join(root.path, 'no-such-file.ts'),
    join(root.path, 'src/collections/gone.ts'),
  );

  // Act
  const result = await capricious('list', '--root', root.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, '');
});

void test.each(
  [
    { command: ['list'] },
    { command: ['plan', 'words-vs-reverse'] },
    { command: ['report', 'words-vs-reverse'] },
  ],
  ({ command }) =>
    test(`${command.join(' ')} of a root whose config is a dangling link names the config that cannot be opened, and writes nothing`, async () => {
      // Arrange
      await using root = await temporaryRoot(declarations('src'));
      const file = join(root.path, 'capricious.config.ts');
      await symlink(join(root.path, 'no-such-file.ts'), file);
      const before = await readdir(root.path);

      // Act
      const result = await capricious(...command, '--root', root.path);

      // Assert
      assert.equal(result.exitCode, 1, result.stdout);
      assert.equal(result.stdout, '');
      assert.equal(
        result.stderr,
        `capricious: ${file} has 1 problem:\n- cannot be opened: the folder lists it, but Node finds no file there, as for a symbolic link whose target is gone\n`,
      );
      assert.deepEqual(await readdir(root.path), before);
    }),
);

void test.each(
  [
    { name: 'a root that does not exist', root: 'absent', missing: 'absent' },
    { name: 'a root that is a file', root: 'file', missing: 'file' },
    { name: 'a root with no src', root: 'other', missing: 'other/src' },
  ].flatMap((scene) =>
    [
      ['list'],
      ['plan'],
      ['plan', '--check'],
      ['plan', 'words-vs-reverse'],
      ['report', 'words-vs-reverse'],
      ['repro'],
    ].map((command) => ({ ...scene, command })),
  ),
  ({ name, root, missing, command }) =>
    test(`${command.join(' ')} of ${name} names the folder that is not there in one line, and writes nothing`, async () => {
      // Arrange
      await using folder = await new TemporaryFiles().directory('capricious-', {
        files: { file: '', 'other/README.md': '' },
      });
      const before = await readdir(folder.path, { recursive: true });

      // Act
      const result = await capricious(
        ...command,
        '--root',
        join(folder.path, root),
      );

      // Assert
      assert.equal(result.exitCode, 1, result.stdout);
      assert.equal(result.stdout, '');
      assert.equal(
        result.stderr,
        `capricious: There is no folder ${join(folder.path, missing)}: make it, or correct the path\n`,
      );
      assert.deepEqual(await readdir(folder.path, { recursive: true }), before);
    }),
);

void test.each(
  ['evaluations', 'comparisons', 'decisions', 'checks'].flatMap((folder) => [
    {
      folder,
      kind: 'a dangling link',
      make: (path: string) => symlink(`${path}-gone`, path),
    },
    { folder, kind: 'a file', make: (path: string) => writeFile(path, '') },
  ]),
  ({ folder, kind, make }) =>
    test(`list of a root whose ${folder} is ${kind} names the folder that is not there in one line`, async () => {
      // Arrange
      await using root = await temporaryRoot(
        Object.fromEntries(
          Object.entries(declarations('src')).filter(
            ([file]) => !file.startsWith(`src/${folder}/`),
          ),
        ),
      );
      const directory = join(root.path, 'src', folder);
      await make(directory);

      // Act
      const result = await capricious('list', '--root', root.path);

      // Assert
      assert.equal(result.exitCode, 1, result.stdout);
      assert.equal(result.stdout, '');
      assert.equal(
        result.stderr,
        `capricious: There is no folder ${directory}: make it, or correct the path\n`,
      );
    }),
);

void test.each(
  [['plan'], ['plan', '--check'], ['repro']].map((command) => ({ command })),
  ({ command }) =>
    test(`${command.join(' ')} of a root whose data folder is deleted names the collection's file and the folder, and writes nothing`, async () => {
      // Arrange
      await using root = await temporaryRoot(declarations('src'));
      const data = join(root.path, 'data');
      await rm(data, { recursive: true });
      const before = await readdir(root.path);

      // Act
      const result = await capricious(...command, '--root', root.path);

      // Assert
      assert.equal(result.exitCode, 1, result.stdout);
      assert.equal(result.stdout, '');
      assert.equal(
        result.stderr,
        `capricious: ${join(root.path, 'src/collections/tiny.ts')} has 1 problem:\n- There is no folder ${data}: make it, or correct the path\n`,
      );
      assert.deepEqual(await readdir(root.path), before);
    }),
);

// tiny-eval with no judge over the splits dev and test, whose decision holds
// out test.
function decidedDeclarations(): Record<string, string> {
  return {
    ...unjudgedDeclarations(),
    ...twoSplits(`['dev', 'test']`),
    'src/comparisons/words-vs-reverse.ts': comparisonOfSplit('dev'),
    'src/decisions/pick.ts': `import evaluation from '../evaluations/tiny-eval.ts';

export default {
  evaluation,
  selection: 'dev',
  confirm: {
    splits: ['test'],
    baseline: 'reverse',
    change: 'words',
    rule: { success: ['nDCG@10'], guardrails: [], secondaries: [] },
  },
  test: { resamples: 200, seed: 1 },
};
`,
  };
}

void test.each(
  [
    ['list'],
    ['plan'],
    ['plan', '--check'],
    ['dag'],
    ['repro'],
    ['run', 'tiny-eval'],
    ['run', 'tiny-eval', '--limit', '1'],
    ['qrels', 'tiny-eval', '--split', 'dev'],
    ['confirm', 'pick'],
  ].map((command) => ({ command })),
  ({ command }) =>
    test(`${command.join(' ')} of a root with a decision whose data folder is deleted names the collection's file and the folder, and writes nothing`, async () => {
      // Arrange
      await using root = await temporaryRoot(decidedDeclarations());
      const data = join(root.path, 'data');
      await rm(data, { recursive: true });
      const before = await readdir(root.path);

      // Act
      const result = await capricious(...command, '--root', root.path);

      // Assert
      assert.equal(result.exitCode, 1, result.stdout);
      assert.equal(result.stdout, '');
      assert.equal(
        result.stderr,
        `capricious: ${join(root.path, 'src/collections/tiny.ts')} has 1 problem:\n- There is no folder ${data}: make it, or correct the path\n`,
      );
      assert.deepEqual(await readdir(root.path), before);
    }),
);

void test("list of a root with a decision names the file of another evaluation's collection when it is that one's folder that is not there", async () => {
  // Arrange
  await using root = await temporaryRoot(decidedDeclarations());
  const src = join(root.path, 'src');
  const tiny = await readFile(join(src, 'collections/tiny.ts'), 'utf8');
  await writeFile(
    join(src, 'collections/other.ts'),
    tiny.replace('../../data', '../../elsewhere'),
  );
  const tinyEval = await readFile(
    join(src, 'evaluations/tiny-eval.ts'),
    'utf8',
  );
  await writeFile(
    join(src, 'evaluations/other-eval.ts'),
    tinyEval.replace('collections/tiny.ts', 'collections/other.ts'),
  );

  // Act
  const result = await capricious('list', '--root', root.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(
    result.stderr,
    `capricious: ${join(root.path, 'src/collections/other.ts')} has 1 problem:\n- There is no folder ${join(root.path, 'elsewhere')}: make it, or correct the path\n`,
  );
});

void test.each(
  [
    ['run', 'tiny-eval', '--limit', '1'],
    ['qrels', 'tiny-eval'],
  ].map((command) => ({ command })),
  ({ command }) =>
    test(`${command.join(' ')} of a root whose data folder is deleted names the collection's file and the folder, and writes nothing`, async () => {
      // Arrange
      await using root = await temporaryRoot(unjudgedDeclarations());
      const data = join(root.path, 'data');
      await rm(data, { recursive: true });
      const before = await readdir(root.path);

      // Act
      const result = await capricious(...command, '--root', root.path);

      // Assert
      assert.equal(result.exitCode, 1, result.stdout);
      assert.equal(
        result.stderr,
        `capricious: ${join(root.path, 'src/collections/tiny.ts')} has 1 problem:\n- There is no folder ${data}: make it, or correct the path\n`,
      );
      assert.deepEqual(await readdir(root.path), before);
    }),
);

void test.each(
  [
    ['run', 'tiny-eval', '--limit', '1'],
    ['qrels', 'tiny-eval'],
  ].map((command) => ({ command })),
  ({ command }) =>
    test(`${command.join(' ')} of a root whose data folder has no corpus names the folder and the file that is missing`, async () => {
      // Arrange
      await using root = await temporaryRoot(unjudgedDeclarations());
      const data = join(root.path, 'data');
      await rm(join(data, 'corpus.jsonl'));

      // Act
      const result = await capricious(...command, '--root', root.path);

      // Assert
      assert.equal(result.exitCode, 1, result.stdout);
      assert.equal(
        result.stderr,
        `capricious: The test collection in ${data} has 1 problem:\n- corpus.jsonl is missing\n`,
      );
    }),
);

void test('list of a root whose src declares nothing prints nothing and exits 0', async () => {
  // Arrange
  await using root = await temporaryRoot({ 'src/README.md': '' });

  // Act
  const result = await capricious('list', '--root', root.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
});

void test('a config that imports a file that is not there is refused as a config that does not load', async () => {
  // Arrange
  await using root = await temporaryRoot({
    ...declarations('src'),
    'capricious.config.ts': "import './absent.ts';\n\nexport default {};\n",
  });

  // Act
  const result = await capricious('list', '--root', root.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.match(
    result.stderr,
    /^capricious: \S*capricious\.config\.ts has 1 problem:\n- does not load: Error \[ERR_MODULE_NOT_FOUND\]: Cannot find module '\S*absent\.ts' imported from \S*capricious\.config\.ts\n$/,
  );
});

void test('qrels of a collection of two splits with no --split is refused, and the error names the splits', async () => {
  await using folder = await temporaryRoot({
    ...declarations('src'),
    ...twoSplits(`['dev', 'test']`),
    'src/comparisons/words-vs-reverse.ts': comparisonOfSplit('test'),
  });

  const result = await capricious('qrels', 'tiny-eval', '--root', folder.path);

  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(
    result.stderr,
    'capricious: no split is named, and the collection has 2: dev, test\n',
  );
});

// The bin runs from src, and the declaration's @capricious/cli/collection
// resolves to dist: the error comes from the other copy of the package.
void test('a collection whose qrels judge a document its corpus lacks is refused in one line by the bin from src, whose declaration loads the dist CollectionLoader', async () => {
  // Arrange
  await using folder = await temporaryRoot({
    ...declarations('src'),
    'data/qrels.json': '{"q1":{"d1":2,"d9":1},"q2":{"d2":2},"q3":{"d3":1}}\n',
  });

  // Act
  const result = await capricious('qrels', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(
    result.stderr,
    `capricious: The test collection in ${join(folder.path, 'data')} has 1 problem:\n- the qrels of the test collection judge the document "d9" for the query "q1", which its corpus lacks\n`,
  );
});

void test('a collection with a row that its layout refuses prints one line that names the folder, the file and the row, with no stack', async () => {
  // Arrange
  await using folder = await temporaryRoot({
    ...declarations('src'),
    'data/corpus.jsonl': '{"_id":"d1","title":"","text":7}\n',
  });

  // Act
  const result = await capricious('qrels', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(
    result.stderr,
    `capricious: The test collection in ${join(folder.path, 'data')} has 1 problem:\n- corpus.jsonl: line 1: text is a string, not 7\n`,
  );
});

// A layout of the root's own, whose code calls a method of undefined.
const mistakenTiny = `import { fileURLToPath } from 'node:url';
import { JsonQrelsLayout } from '@capricious/collections';
import { DirFileSystem } from '@zukhruf/fs';
import { CollectionLoader, HumanGrades } from '@capricious/cli/collection';

class MistakenLayout extends JsonQrelsLayout {
  async read() {
    const { rows } = {};
    return rows.map((row) => row);
  }
}

export default new CollectionLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  () => new MistakenLayout(),
  new HumanGrades({ relevance: 'graded' }),
  { ignoreIdenticalIds: false, splits: ['test'] },
);
`;

void test('a mistake in the code of a collection layout prints its TypeError and the stack that names the line of the collection file, not a problem of the collection', async () => {
  // Arrange
  await using folder = await temporaryRoot({
    ...declarations('src'),
    'src/collections/tiny.ts': mistakenTiny,
  });

  // Act
  const result = await capricious('qrels', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.match(
    result.stderr,
    /^TypeError: Cannot read properties of undefined \(reading 'map'\)\n\s+at MistakenLayout\.read \(\S*src\/collections\/tiny\.ts:9:17\)\n/,
  );
  assert.doesNotMatch(result.stderr, /The test collection/);
});

void test('run on 2 workers writes each split a run file of its own queries', async () => {
  await using folder = await temporaryRoot({
    ...declarations('src'),
    ...twoSplits(`['dev', 'test']`),
    'src/comparisons/words-vs-reverse.ts': comparisonOfSplit('test'),
  });

  const ran = await capricious(
    'run',
    'tiny-eval',
    '--root',
    folder.path,
    '--workers',
    '2',
  );

  assert.equal(ran.exitCode, 0, ran.stderr);
  const runs = join(folder.path, 'output/runs/tiny');
  assert.deepEqual(await runQueries(join(runs, 'dev/words.txt')), ['q1', 'q2']);
  assert.deepEqual(await runQueries(join(runs, 'test/words.txt')), ['q3']);
});

// The queries that a scores file scores on nDCG@10, without its mean.
async function scoredQueries(path: string): Promise<string[]> {
  const { scores } = new TrecRes().parse(await readFile(path, 'utf8'));
  return [...(scores.get('nDCG@10')?.keys() ?? [])];
}

void test('score of a collection of two splits scores each split on its own queries only', async () => {
  await using folder = await temporaryRoot({
    ...declarations('src'),
    ...twoSplits(`['dev', 'test']`),
    'src/comparisons/words-vs-reverse.ts': comparisonOfSplit('test'),
  });

  const scored = await capricious('score', 'tiny-eval', '--root', folder.path);

  assert.equal(scored.exitCode, 0, scored.stderr);
  const scores = join(folder.path, 'output/scores/tiny-eval');
  assert.deepEqual(await scoredQueries(join(scores, 'dev/words.txt')), [
    'q1',
    'q2',
  ]);
  assert.deepEqual(await scoredQueries(join(scores, 'test/words.txt')), ['q3']);
});

void test('qrels --split dev prints the qrels of the dev split only', async () => {
  await using folder = await temporaryRoot({
    ...declarations('src'),
    ...twoSplits(`['dev', 'test']`),
    'src/comparisons/words-vs-reverse.ts': comparisonOfSplit('test'),
  });

  const result = await capricious(
    'qrels',
    'tiny-eval',
    '--split',
    'dev',
    '--root',
    folder.path,
  );

  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(
    [...new JsonQrels().parse(result.stdout).queries],
    ['q1', 'q2'],
  );
});

void test.each<{ readonly split: string; readonly queries: number }>(
  [
    { split: 'dev', queries: 2 },
    { split: 'test', queries: 1 },
  ],
  ({ split, queries }) =>
    test(`compare of a comparison of the ${split} split tests the queries of that split`, async () => {
      await using folder = await temporaryRoot({
        ...declarations('src'),
        ...twoSplits(`['dev', 'test']`),
        'src/comparisons/words-vs-reverse.ts': comparisonOfSplit(split),
      });

      const result = await capricious(
        'compare',
        'words-vs-reverse',
        '--root',
        folder.path,
      );

      assert.equal(result.exitCode, 0, result.stderr);
      const verdicts = new JsonVerdicts().parse(
        await readFile(
          join(folder.path, 'output/verdicts/words-vs-reverse.json'),
          'utf8',
        ),
      );
      assert.ok('verdicts' in verdicts);
      assert.equal(verdicts.verdicts[0].primary.verdict.tests, queries);
    }),
);

// Twelve queries with one relevant document each, and three systems: words
// ranks it first, reverse ranks it last, and near ranks it first on every
// query but q1, so the comparison holds a verdict of each kind; Unjudged@10,
// lower-is-better, counts the two unjudged documents of words' top 3 and the
// three of reverse's. At 1,000 resamples a permutation p reaches every local
// level of these families; at 100 it is at least 2 / 101, and Holm over three
// pairs leaves even 12 regressions of 12 inconclusive.
function twelveQueries(
  design: string,
  resamples = 1000,
): Record<string, string> {
  const ids = Array.from({ length: 12 }, (_, at) => at + 1);
  const jsonl = (rows: readonly object[]) =>
    rows.map((row) => `${JSON.stringify(row)}\n`).join('');
  return {
    'data/corpus.jsonl': jsonl(
      ids.map((id) => ({ _id: `d${id}`, title: '', text: `term${id}x` })),
    ),
    'data/queries.jsonl': jsonl(
      ids.map((id) => ({ _id: `q${id}`, text: `term${id}x` })),
    ),
    'data/qrels.json': `${JSON.stringify(Object.fromEntries(ids.map((id) => [`q${id}`, { [`d${id}`]: 2 }])))}\n`,
    'src/systems/near.ts': system('near', `(query === 'term1x' ? 0 : 2) : 1`),
    'src/evaluations/tiny-eval.ts': `import { NormalizedDcg, Unjudged } from '@zukhruf/evals/ranking';
import tiny from '../collections/tiny.ts';
import judge from '../judges/judge.ts';
import words from '../systems/words.ts';
import reverse from '../systems/reverse.ts';
import near from '../systems/near.ts';

export default {
  collection: tiny,
  systems: { words, reverse, near },
  depth: 3,
  pool: { depth: 2 },
  judge,
  measures: [new NormalizedDcg({ k: 10 }), new Unjudged({ k: 10 })],
};
`,
    'src/comparisons/three-systems.ts': `import evaluation from '../evaluations/tiny-eval.ts';

export default {
  evaluation,
  design: ${design},
  test: { resamples: ${resamples}, seed: 1 },
};
`,
  };
}

// The measure, the outcome and the simultaneous interval of each tested line
// that compare prints, an interval that holds 0 read as "holds 0".
function simultaneousIntervals(stdout: string): string[][] {
  return stdout.split('\n').flatMap((line) => {
    const tested =
      /^ {2}(?<measure>[^\s:]+): (?<outcome>.+), difference \S+, marginal interval \[\S+, \S+\], p \S+, adjusted p \S+, simultaneous interval (?<interval>.+)$/.exec(
        line,
      )?.groups;
    if (tested === undefined) return [];
    const { measure = '', outcome = '', interval = '' } = tested;
    const both = /^\[(?<low>\S+), (?<high>\S+)\] at [\d.]+%$/.exec(
      interval,
    )?.groups;
    const holdsZero =
      both !== undefined && Number(both.low) <= 0 && Number(both.high) >= 0;
    return [[`${measure}: ${outcome}`, holdsZero ? 'holds 0' : interval]];
  });
}

void test('compare of a many-to-one family of two changes prints each change its simultaneous interval: a half-line on the side of the observed difference when rejected, two-sided when not', async () => {
  await using folder = await temporaryRoot({
    ...declarations('src'),
    ...twelveQueries(
      `{ kind: 'many-to-one', baseline: 'words', changes: ['reverse', 'near'], primary: 'nDCG@10', secondaries: [] }`,
    ),
  });

  const result = await capricious(
    'compare',
    'three-systems',
    '--root',
    folder.path,
  );

  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(simultaneousIntervals(result.stdout), [
    ['nDCG@10: worse (primary)', '(−∞, 0]'],
    ['nDCG@10: inconclusive (primary)', 'holds 0'],
  ]);
});

void test('compare of an all-pairs family prints each pair its simultaneous interval: a half-line on the side of the observed difference when rejected, two-sided when not', async () => {
  await using folder = await temporaryRoot({
    ...declarations('src'),
    ...twelveQueries(
      `{ kind: 'all-pairs', systems: ['words', 'reverse', 'near'], measures: ['nDCG@10'] }`,
    ),
  });

  const result = await capricious(
    'compare',
    'three-systems',
    '--root',
    folder.path,
  );

  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(
    simultaneousIntervals(result.stdout).toSorted(([a], [b]) =>
      String(a).localeCompare(String(b)),
    ),
    [
      ['nDCG@10: near against reverse: better', '[0, ∞)'],
      ['nDCG@10: near against words: inconclusive', 'holds 0'],
      ['nDCG@10: reverse against words: worse', '(−∞, 0]'],
    ],
  );
});

// What the compare stage's lines are followed by, up to the next stage's: the
// verdicts and the file that holds them.
function verdictLines(stdout: string): string[] {
  const stage = /^[a-z-]+:\S+: (?:running|done|up to date)/;
  const lines = stdout.split('\n');
  const from =
    lines.findIndex((line) =>
      /^compare:\S+: (?:running|up to date)/.test(line),
    ) + 1;
  const to = lines.findIndex((line, at) => at >= from && stage.test(line));
  return lines
    .slice(from, to === -1 ? undefined : to)
    .filter((line) => line !== '');
}

void test('compare of a root with a fresh compare stage prints its verdicts once', async () => {
  await using folder = await temporaryRoot({
    ...declarations('src'),
    ...twelveQueries(
      `{ kind: 'many-to-one', baseline: 'words', changes: ['reverse', 'near'], primary: 'nDCG@10', secondaries: [] }`,
    ),
  });

  const result = await capricious(
    'compare',
    'three-systems',
    '--root',
    folder.path,
  );

  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(eventLines(result.stdout).includes('compare:three-systems: done'));
  assert.deepEqual(
    result.stdout.split('\n').filter((line) => line.includes(': gate ')),
    [
      'reverse against words: gate closed, family of 2',
      'near against words: gate closed, family of 2',
    ],
  );
});

void test('compare of a root whose compare stage is up to date prints the verdicts of the run that wrote them and exits 0 on a worse primary', async () => {
  await using folder = await temporaryRoot({
    ...declarations('src'),
    ...twelveQueries(
      `{ kind: 'many-to-one', baseline: 'words', changes: ['reverse', 'near'], primary: 'nDCG@10', secondaries: [] }`,
    ),
  });
  const fresh = await capricious(
    'compare',
    'three-systems',
    '--root',
    folder.path,
  );
  assert.equal(fresh.exitCode, 0, fresh.stderr);

  const cached = await capricious(
    'compare',
    'three-systems',
    '--root',
    folder.path,
  );

  assert.equal(cached.exitCode, 0, cached.stderr);
  assert.ok(
    eventLines(cached.stdout).includes('compare:three-systems: up to date'),
  );
  assert.deepEqual(verdictLines(cached.stdout), verdictLines(fresh.stdout));
  assert.deepEqual(simultaneousIntervals(cached.stdout), [
    ['nDCG@10: worse (primary)', '(−∞, 0]'],
    ['nDCG@10: inconclusive (primary)', 'holds 0'],
  ]);
});

void test('compare of a better verdict on a lower-is-better measure prints the half-line below 0, the side of change − baseline', async () => {
  await using folder = await temporaryRoot({
    ...declarations('src'),
    ...twelveQueries(
      `{ kind: 'many-to-one', baseline: 'reverse', changes: ['words'], primary: 'Unjudged@10', secondaries: [] }`,
    ),
  });

  const result = await capricious(
    'compare',
    'three-systems',
    '--root',
    folder.path,
  );

  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(simultaneousIntervals(result.stdout), [
    ['Unjudged@10: better (primary)', '(−∞, 0]'],
  ]);
});

void test('compare of closed gates prints each secondary measure the whole line, at its local level of 0, beside its primary measure', async () => {
  await using folder = await temporaryRoot({
    ...declarations('src'),
    ...twelveQueries(
      `{ kind: 'many-to-one', baseline: 'words', changes: ['reverse', 'near'], primary: 'nDCG@10', secondaries: ['Unjudged@10'] }`,
    ),
  });

  const result = await capricious(
    'compare',
    'three-systems',
    '--root',
    folder.path,
  );

  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(simultaneousIntervals(result.stdout), [
    ['nDCG@10: worse (primary)', '(−∞, 0]'],
    ['Unjudged@10: inconclusive', '(−∞, ∞)'],
    ['nDCG@10: inconclusive (primary)', 'holds 0'],
    ['Unjudged@10: inconclusive', '(−∞, ∞)'],
  ]);
});

void test('compare of an all-pairs family at 100 resamples says of each pair that its smallest p is above its local level', async () => {
  await using folder = await temporaryRoot({
    ...declarations('src'),
    ...twelveQueries(
      `{ kind: 'all-pairs', systems: ['words', 'reverse', 'near'], measures: ['nDCG@10'] }`,
      100,
    ),
  });

  const result = await capricious(
    'compare',
    'three-systems',
    '--root',
    folder.path,
  );

  assert.equal(result.exitCode, 0, result.stderr);
  // Holm over three pairs: each pair's local level is 0.05 / 3 until one is
  // rejected, and none is.
  assert.deepEqual(
    result.stdout
      .split('\n')
      .filter((line) => line.includes('cannot reject'))
      .map((line) => line.trim())
      .toSorted(),
    ['near against reverse', 'near against words', 'reverse against words'].map(
      (pair) =>
        `nDCG@10: ${pair}: this test cannot give a p below 0.0198, above this hypothesis's local level 0.0167, so it cannot reject: it needs more queries, or more resamples when its p is drawn`,
    ),
  );
});

// Each file under a root but its node_modules link, with its text.
async function files(folder: string): Promise<Map<string, string>> {
  const found = await Array.fromAsync(
    glob('**', { cwd: folder, exclude: ['node_modules'], withFileTypes: true }),
  );
  const each = found
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .toSorted();
  return new Map(
    await Promise.all(
      each.map(
        async (path) =>
          [relative(folder, path), await readFile(path, 'utf8')] as const,
      ),
    ),
  );
}

void test('run --limit 2 prints a smoke run of each system on the first 2 queries and writes no file under the root', async () => {
  await using folder = await temporaryRoot(declarations('src'));
  const before = await files(folder.path);

  const result = await capricious(
    'run',
    'tiny-eval',
    '--limit',
    '2',
    '--root',
    folder.path,
  );

  assert.equal(result.exitCode, 0, result.stderr);
  const [first, second] = result.stdout.split('\n');
  assert.equal(
    first,
    'smoke run of the first 2 queries of each split: its means are not a result, and it writes no file',
  );
  assert.equal(second, 'test: means over 2 queries');
  // words ranks the one graded document of q1 and of q2 first, reverse last
  // of three. console.table colors a number when the test runs with
  // FORCE_COLOR set, as under Nx.
  const table = stripVTControlCharacters(result.stdout);
  assert.match(table, /│ words\s+│ 1\s+│/);
  assert.match(table, /│ reverse\s+│ 0\.5\s+│/);
  assert.deepEqual(await files(folder.path), before);
});

void test.each<{ readonly given: string }>(
  [{ given: '0' }, { given: '-1' }, { given: 'abc' }, { given: '1.5' }],
  ({ given }) =>
    test(`run --limit ${given} is a usage error`, async () => {
      await using folder = await temporaryRoot(declarations('src'));

      const result = await capricious(
        'run',
        'tiny-eval',
        `--limit=${given}`,
        '--root',
        folder.path,
      );

      assert.equal(result.exitCode, 2, result.stdout);
      assert.match(
        result.stderr,
        new RegExp(
          `^capricious: --limit is "${RegExp.escape(given)}", not a whole number of 1 or more\n`,
        ),
      );
      assert.ok(!(await files(folder.path)).has('capricious.lock.json'));
    }),
);

void test('compare --limit is a usage error: only run takes it', async () => {
  await using folder = await temporaryRoot(declarations('src'));

  const result = await capricious(
    'compare',
    'words-vs-reverse',
    '--limit',
    '2',
    '--root',
    folder.path,
  );

  assert.equal(result.exitCode, 2, result.stdout);
  assert.match(result.stderr, /^capricious: Unknown option '--limit'/);
});

void test.each<{ readonly args: readonly string[] }>(
  [
    { args: ['--help'] },
    { args: ['-h'] },
    { args: ['run', '--help'] },
    { args: ['run', '--help', '--limit', '0'] },
  ],
  ({ args }) =>
    test(`capricious ${args.join(' ')} prints the usage on stdout and exits 0`, async () => {
      // Arrange
      const help = await capricious('--help');

      // Act
      const result = await capricious(...args);

      // Assert
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, '');
      assert.match(
        result.stdout,
        /^Usage: capricious <command> \[name\] \[options\]\n\nCommands:\n/,
      );
      assert.equal(result.stdout, help.stdout);
    }),
);

void test.each<{ readonly args: readonly string[]; readonly message: string }>(
  [
    { args: [], message: 'give a command' },
    { args: ['nope'], message: 'unknown command "nope"' },
    { args: ['toString'], message: 'unknown command "toString"' },
  ],
  ({ args, message }) =>
    test(`capricious ${args.join(' ')} is a usage error: ${message}`, async () => {
      // Arrange
      const help = await capricious('--help');

      // Act
      const result = await capricious(...args);

      // Assert
      assert.equal(result.exitCode, 2, result.stdout);
      assert.equal(result.stdout, '');
      assert.equal(result.stderr, `capricious: ${message}\n\n${help.stdout}`);
    }),
);

void test.each<{ readonly args: readonly string[]; readonly message: string }>(
  [
    {
      args: ['run'],
      message: 'run: give one evaluation, as in capricious run <evaluation>',
    },
    {
      args: ['run', 'a', 'b'],
      message: 'run: give one evaluation, as in capricious run <evaluation>',
    },
    {
      args: ['qrels'],
      message:
        'qrels: give one evaluation, as in capricious qrels <evaluation>',
    },
    {
      args: ['score', 'a', 'b'],
      message:
        'score: give one evaluation, as in capricious score <evaluation>',
    },
    {
      args: ['judge'],
      message:
        'judge: give one evaluation, as in capricious judge <evaluation>',
    },
    {
      args: ['judge-check'],
      message:
        'judge-check: give one evaluation or check, as in capricious judge-check <evaluation or check>',
    },
    {
      args: ['compare'],
      message:
        'compare: give one comparison, as in capricious compare <comparison>',
    },
    {
      args: ['report', 'a', 'b'],
      message:
        'report: give one comparison, as in capricious report <comparison>',
    },
    {
      args: ['diff'],
      message: 'diff: give one comparison, as in capricious diff <comparison>',
    },
    {
      args: ['confirm', 'a', 'b'],
      message:
        'confirm: give one decision, as in capricious confirm <decision>',
    },
    {
      args: ['plan', 'a', 'b'],
      message:
        'plan: give one evaluation, comparison, decision or check, or none, as in capricious plan [name]',
    },
    {
      args: ['dag', 'a', 'b'],
      message:
        'dag: give one evaluation, comparison, decision or check, or none, as in capricious dag [name]',
    },
    {
      args: ['repro', 'a', 'b'],
      message: 'repro: give one stage, or none, as in capricious repro [stage]',
    },
    {
      args: ['list', 'x'],
      message:
        "Unexpected argument 'x'. This command does not take positional arguments",
    },
  ],
  ({ args, message }) =>
    test(`capricious ${args.join(' ')} is a usage error: ${message}`, async () => {
      // Arrange
      await using folder = await new TemporaryFiles().directory('capricious-');
      const help = await capricious('--help');

      // Act
      const result = await capricious(...args, '--root', folder.path);

      // Assert
      assert.equal(result.exitCode, 2, result.stdout);
      assert.equal(result.stdout, '');
      assert.equal(result.stderr, `capricious: ${message}\n\n${help.stdout}`);
    }),
);

// Each command that runs stages, with the name it needs.
const stagedCommands = [
  ['run', 'tiny-eval'],
  ['score', 'tiny-eval'],
  ['judge', 'tiny-eval'],
  ['judge-check', 'tiny-eval'],
  ['compare', 'words-vs-reverse'],
  ['report', 'words-vs-reverse'],
  ['diff', 'words-vs-reverse'],
  ['confirm', 'held-out'],
  ['repro'],
] as const;

void test.each<{
  readonly args: readonly string[];
  readonly option: string;
  readonly given: string;
}>(
  stagedCommands.flatMap((command) => [
    { args: command, option: '--concurrency', given: 'abc' },
    { args: command, option: '--workers', given: '0' },
  ]),
  ({ args, option, given }) =>
    test(`${args.join(' ')} ${option} ${given} is a usage error, and runs nothing`, async () => {
      // Arrange
      await using folder = await temporaryRoot(declarations('src'));
      const help = await capricious('--help');

      // Act
      const result = await capricious(
        ...args,
        option,
        given,
        '--root',
        folder.path,
      );

      // Assert
      assert.equal(result.exitCode, 2, result.stdout);
      assert.equal(
        result.stderr,
        `capricious: ${option} is "${given}", not a whole number of 1 or more\n\n${help.stdout}`,
      );
      assert.ok(!(await files(folder.path)).has('capricious.lock.json'));
    }),
);

void test.each<{
  readonly args: readonly string[];
  readonly option: string;
  readonly given: string;
}>(
  [
    {
      args: ['run', 'tiny-eval', '--workers', '0', '--limit', '0'],
      option: '--limit',
      given: '0',
    },
    {
      args: ['run', 'tiny-eval', '--concurrency', 'abc', '--limit', '0'],
      option: '--limit',
      given: '0',
    },
    {
      args: ['score', 'tiny-eval', '--workers', '0', '--concurrency', 'abc'],
      option: '--concurrency',
      given: 'abc',
    },
  ],
  ({ args, option, given }) =>
    test(`${args.join(' ')} names ${option} first: --limit, then --concurrency, then --workers`, async () => {
      // Arrange
      await using folder = await temporaryRoot(declarations('src'));
      const help = await capricious('--help');

      // Act
      const result = await capricious(...args, '--root', folder.path);

      // Assert
      assert.equal(result.exitCode, 2, result.stdout);
      assert.equal(
        result.stderr,
        `capricious: ${option} is "${given}", not a whole number of 1 or more\n\n${help.stdout}`,
      );
    }),
);

void test.each<{ readonly args: readonly string[]; readonly option: string }>(
  [
    { args: ['list', '--split', 'x'], option: '--split' },
    { args: ['plan', '--workers', '1'], option: '--workers' },
    { args: ['dag', '--json'], option: '--json' },
    { args: ['qrels', 'tiny-eval', '--check'], option: '--check' },
    { args: ['run', 'tiny-eval', '--at', 'HEAD'], option: '--at' },
    { args: ['score', 'tiny-eval', '--limit', '1'], option: '--limit' },
    { args: ['judge', 'tiny-eval', '--split', 'x'], option: '--split' },
    { args: ['judge-check', 'tiny-eval', '--json'], option: '--json' },
    { args: ['compare', 'words-vs-reverse', '--check'], option: '--check' },
    { args: ['report', 'words-vs-reverse', '--split', 'x'], option: '--split' },
    { args: ['diff', 'words-vs-reverse', '--limit', '1'], option: '--limit' },
    { args: ['confirm', 'held-out', '--at', 'HEAD'], option: '--at' },
    { args: ['repro', '--limit', '1'], option: '--limit' },
  ],
  ({ args, option }) =>
    test(`${args.join(' ')} is a usage error: only another command takes ${option}`, async () => {
      // Arrange
      await using folder = await new TemporaryFiles().directory('capricious-');
      const help = await capricious('--help');

      // Act
      const result = await capricious(...args, '--root', folder.path);

      // Assert
      assert.equal(result.exitCode, 2, result.stdout);
      assert.equal(result.stdout, '');
      assert.ok(
        result.stderr.startsWith(`capricious: Unknown option '${option}'`),
        result.stderr,
      );
      assert.ok(result.stderr.endsWith(`\n\n${help.stdout}`), result.stderr);
    }),
);

void test('a reader that closes stdout before qrels writes ends the bin with exit 0 and nothing on stderr', async () => {
  // Arrange
  await using folder = await temporaryRoot(declarations('src'));
  const child = spawn(
    process.execPath,
    [cli, 'qrels', 'tiny-eval', '--root', folder.path],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );

  // Act
  child.stdout.destroy();
  const closed: Promise<unknown[]> = once(child, 'close');
  const [stderr, [code]] = await Promise.all([text(child.stderr), closed]);

  // Assert
  assert.equal(stderr, '');
  assert.equal(code, 0);
});

// 1,500 systems with names of 200 characters: their plan is more than a pipe
// or a socket holds, so a reader can leave while the bin writes it.
const manySystems = `import { NormalizedDcg } from '@zukhruf/evals/ranking';
import tiny from '../collections/tiny.ts';
import judge from '../judges/judge.ts';
import words from '../systems/words.ts';
import reverse from '../systems/reverse.ts';

export default {
  collection: tiny,
  systems: { words, reverse, ...Object.fromEntries(Array.from({ length: 1_500 }, (_, at) => [\`s\${at}-\`.padEnd(200, 'x'), words])) },
  depth: 3,
  pool: { depth: 2 },
  judge,
  measures: [new NormalizedDcg({ k: 10 })],
};
`;

// 720,000 characters: more than a pipe or a socket holds.
const longProblem = `throw new Error('z'.repeat(720_000));\n`;

void test.each<{
  readonly failure: string;
  readonly args: readonly string[];
  readonly declared: Readonly<Record<string, string>>;
}>(
  [
    {
      failure: 'plan --check of a small plan',
      args: ['plan', '--check'],
      declared: {},
    },
    {
      failure: 'plan --check of a plan longer than a pipe holds',
      args: ['plan', '--check'],
      declared: { 'src/evaluations/tiny-eval.ts': manySystems },
    },
    {
      failure: 'list, with a stderr text longer than a pipe holds',
      args: ['list'],
      declared: { 'src/evaluations/broken.ts': longProblem },
    },
  ],
  ({ failure, args, declared }) =>
    test(`a command that fails after its reader closed stdout exits 1 and prints its whole stderr: ${failure}`, async () => {
      // Arrange
      await using folder = await temporaryRoot({
        ...declarations('src'),
        ...declared,
      });
      const read = await capricious(...args, '--root', folder.path);
      assert.equal(read.exitCode, 1, read.stdout);
      assert.match(read.stderr, /^capricious: /);
      const child = spawn(
        process.execPath,
        [cli, ...args, '--root', folder.path],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );

      // Act
      child.stdout.destroy();
      const closed: Promise<unknown[]> = once(child, 'close');
      const [stderr, [code]] = await Promise.all([text(child.stderr), closed]);

      // Assert
      assert.equal(code, 1);
      assert.equal(stderr, read.stderr);
    }),
);

void test('a reader that leaves in the middle of a plan ends a plan that works with exit 0 and nothing on stderr', async () => {
  // Arrange
  await using folder = await temporaryRoot({
    ...declarations('src'),
    'src/evaluations/tiny-eval.ts': manySystems,
  });
  const child = spawn(process.execPath, [cli, 'plan', '--root', folder.path], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  // Act
  child.stdout.once('data', () => {
    child.stdout.destroy();
  });
  const closed: Promise<unknown[]> = once(child, 'close');
  const [stderr, [code]] = await Promise.all([text(child.stderr), closed]);

  // Assert
  assert.equal(stderr, '');
  assert.equal(code, 0);
});

void test(
  'plan --check of stale stages on a full disk exits 1 and prints the stale stages, then the error of stdout',
  { skip: process.platform !== 'linux' },
  async () => {
    // Arrange
    await using folder = await temporaryRoot(declarations('src'));
    const path = join(folder.path, 'stderr.log');
    await using full = await open('/dev/full', 'w');
    await using log = await open(path, 'w');
    const child = spawn(
      process.execPath,
      [cli, 'plan', '--check', '--root', folder.path],
      { stdio: ['ignore', full.fd, log.fd] },
    );

    // Act
    const closed: Promise<unknown[]> = once(child, 'close');
    const [code] = await closed;

    // Assert
    assert.equal(code, 1);
    assert.match(
      await readFile(path, 'utf8'),
      /^capricious: \d+ stale automatic stages: .*\nError: ENOSPC: no space left on device, write\n/,
    );
  },
);

void test('run --limit 2 --workers 2 prints the means of one thread', async () => {
  await using folder = await temporaryRoot(declarations('src'));

  const thread = await capricious(
    'run',
    'tiny-eval',
    '--limit',
    '2',
    '--root',
    folder.path,
  );
  const workers = await capricious(
    'run',
    'tiny-eval',
    '--limit',
    '2',
    '--workers',
    '2',
    '--root',
    folder.path,
  );

  assert.equal(thread.exitCode, 0, thread.stderr);
  assert.equal(workers.exitCode, 0, workers.stderr);
  assert.equal(workers.stdout, thread.stdout);
});

void test('run --limit 2 puts Unjudged@k, the coverage at the pool depth, beside the declared measures', async () => {
  await using folder = await temporaryRoot(declarations('src'));

  const result = await capricious(
    'run',
    'tiny-eval',
    '--limit',
    '2',
    '--root',
    folder.path,
  );

  assert.equal(result.exitCode, 0, result.stderr);
  // Each system ranks all 3 documents, and the qrels grade 1 of each query.
  const table = stripVTControlCharacters(result.stdout);
  assert.match(table, /│ \(index\) │ nDCG@10 │ Unjudged@2 │/);
  assert.match(table, /│ words\s+│ 1\s+│ 0\.5\s+│/);
  assert.match(
    result.stderr,
    /^words: Unjudged@2 0\.5 > 0: the top holds pairs no one graded; run capricious judge tiny-eval\n/,
  );
});

void test('run --limit 2 of an evaluation with no system prints nothing, as run does', async () => {
  await using folder = await temporaryRoot({
    ...Object.fromEntries(
      Object.entries(declarations('src')).filter(
        ([path]) => !path.startsWith('src/comparisons/'),
      ),
    ),
    'src/evaluations/tiny-eval.ts': `import { NormalizedDcg } from '@zukhruf/evals/ranking';
import tiny from '../collections/tiny.ts';
import judge from '../judges/judge.ts';

export default {
  collection: tiny,
  systems: {},
  depth: 3,
  pool: { depth: 2 },
  judge,
  measures: [new NormalizedDcg({ k: 10 })],
};
`,
  });

  const result = await capricious(
    'run',
    'tiny-eval',
    '--limit',
    '2',
    '--root',
    folder.path,
  );

  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
});

void test("score warns of each run's unjudged coverage after it names the scores and coverage files", async () => {
  await using folder = await temporaryRoot(declarations('src'));
  const path = join(folder.path, 'score.log');

  // stdout and stderr into one file, so the lines keep the order they were
  // written in.
  {
    await using log = await open(path, 'w');
    const child = spawn(
      process.execPath,
      [cli, 'score', 'tiny-eval', '--root', folder.path],
      { stdio: ['ignore', log.fd, log.fd] },
    );
    const closed: unknown[] = await once(child, 'close');
    const [code] = closed;
    assert.equal(code, 0, await readFile(path, 'utf8'));
  }

  const lines = (await readFile(path, 'utf8')).split('\n');
  const coverageFile = lines.findLastIndex((line) =>
    line.endsWith('/unjudged/reverse.txt: Unjudged@2'),
  );
  const warning = lines.findIndex((line) =>
    line.startsWith('words: Unjudged@2 0.5 > 0'),
  );
  assert.notEqual(coverageFile, -1, lines.join('\n'));
  assert.ok(warning > coverageFile, lines.join('\n'));
});
