import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFile, readFile, readdir, stat, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';

import { JsonQrelsLayout } from '@zukhruf/evals/ranking';
import { DirFileSystem, TemporaryFiles } from '@zukhruf/fs';
import { test } from '@zukhruf/parameterized-test';
import { z } from 'zod';

import { type Graded, JudgmentsFile, UmbrelaJudge } from '@capricious/assessor';

import { CollectionLoader } from './collection-loader.ts';

const cli = fileURLToPath(new URL('./cli.ts', import.meta.url));
const nodeModules = fileURLToPath(
  new URL('../../../node_modules', import.meta.url),
);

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
import { JsonQrelsLayout } from '@zukhruf/evals/ranking';
import { DirFileSystem } from '@zukhruf/fs';
import { CollectionLoader } from '@capricious/cli/collection';

export default new CollectionLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  new JsonQrelsLayout(),
  { relevance: 'graded' },
  { ignoreIdenticalIds: false },
);
`,
    [`${srcDir}/judges/judge.ts`]: `import { UmbrelaJudge } from '@capricious/assessor';

export default { prompt: new UmbrelaJudge(), provider: { provider: 'none', doStartBatch() {} }, model: 'none' };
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
  measures: { 'nDCG@10': new NormalizedDcg({ k: 10 }) },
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
    retrieve: async (query) => ({
      passages: [...collection.corpus]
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

async function root(files: Record<string, string>) {
  const folder = await new TemporaryFiles().directory('capricious-', {
    files,
  });
  // The declarations import the workspace's packages, which Node finds
  // through node_modules beside them.
  await symlink(nodeModules, join(folder.path, 'node_modules'), 'junction');
  return folder;
}

// The CLI as the bin runs it, in its own process, so its exit code is its own.
async function capricious(...args: string[]) {
  const child = spawn(process.execPath, [cli, ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const [stdout, stderr] = await Promise.all([
    text(child.stdout),
    text(child.stderr),
    once(child, 'close'),
  ]);
  return { code: child.exitCode, stdout, stderr };
}

const lock = z.object({
  stages: z.record(
    z.string(),
    z.object({
      inputs: z.record(z.string(), z.string()),
      outputs: z.record(z.string(), z.string()),
    }),
  ),
});

// Every path the lock records as an input or an output of a stage.
async function lockedPaths(folder: string): Promise<string[]> {
  const { stages } = lock.parse(
    JSON.parse(await readFile(join(folder, 'capricious.lock.json'), 'utf8')),
  );
  const paths = Object.values(stages).flatMap((stage) => [
    ...Object.keys(stage.inputs),
    ...Object.keys(stage.outputs),
  ]);
  return [...new Set(paths)].toSorted();
}

const outputs = [
  'reports/words-vs-reverse.html',
  'runs/tiny/reverse.json',
  'runs/tiny/reverse.txt',
  'runs/tiny/words.json',
  'runs/tiny/words.txt',
  'scores/tiny-eval/reverse.txt',
  'scores/tiny-eval/unjudged/reverse.txt',
  'scores/tiny-eval/unjudged/words.txt',
  'scores/tiny-eval/words.txt',
  'verdicts/words-vs-reverse.json',
];

void test('a root with no config reads its declarations under src/ and writes its outputs under output/', async () => {
  await using folder = await root(declarations('src'));

  const result = await capricious(
    'report',
    'words-vs-reverse',
    '--root',
    folder.path,
  );

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(
    await lockedPaths(folder.path),
    outputs.map((output) => `output/${output}`),
  );
  for (const output of outputs)
    await readFile(join(folder.path, 'output', output), 'utf8');
});

void test('a config with srcDir decl and outDir out reads its declarations under decl/, writes every output under out/ and locks paths relative to the root', async () => {
  await using folder = await root({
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

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(
    await lockedPaths(folder.path),
    outputs.map((output) => `out/${output}`),
  );
  assert.deepEqual((await readdir(join(folder.path, 'out'))).toSorted(), [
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
      await using folder = await root({
        ...declarations('decl'),
        'capricious.config.ts': config,
      });

      const result = await capricious('list', '--root', folder.path);

      assert.equal(result.code, 1, result.stdout);
      assert.equal(
        result.stderr,
        `capricious: ${join(folder.path, 'capricious.config.ts')} has 1 problem:\n- ${problem(folder.path)}\n`,
      );
    }),
);

// tiny-eval with unjudged@10 beside nDCG@10, as SciFact declares it.
const withUnjudged = `import { NormalizedDcg, Unjudged } from '@zukhruf/evals/ranking';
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
  measures: { 'nDCG@10': new NormalizedDcg({ k: 10 }), 'unjudged@10': new Unjudged({ k: 10 }) },
};
`;

void test('a comparison of an evaluation that declares unjudged@10 loads when its design does not name it', async () => {
  await using folder = await root({
    ...declarations('src'),
    'src/evaluations/tiny-eval.ts': withUnjudged,
  });

  const result = await capricious('list', '--root', folder.path);

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /words-vs-reverse/);
});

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
  ],
  ({ command, name }) =>
    test(`${command} loads --env-file before it imports a system file that reads a key from it`, async () => {
      await using folder = await root({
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

      assert.equal(result.code, 0, result.stderr);
    }),
);

// The lines of the engine's events, without the lines that a stage prints.
function eventLines(stdout: string): string[] {
  return stdout
    .split('\n')
    .filter((line) => /^[a-z-]+:\S+: (running|done|up to date)/.test(line));
}

async function lockedStages(folder: string): Promise<string[]> {
  const { stages } = lock.parse(
    JSON.parse(await readFile(join(folder, 'capricious.lock.json'), 'utf8')),
  );
  return Object.keys(stages);
}

void test('repro of one run stage runs only that system and locks only that stage', async () => {
  await using folder = await root(declarations('src'));

  const result = await capricious(
    'repro',
    'run:tiny/words',
    '--root',
    folder.path,
  );

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(eventLines(result.stdout), [
    'run:tiny/words: running',
    'run:tiny/words: done',
  ]);
  assert.deepEqual(await lockedStages(folder.path), ['run:tiny/words']);
  await readFile(join(folder.path, 'output/runs/tiny/words.txt'), 'utf8');
  await assert.rejects(
    stat(join(folder.path, 'output/runs/tiny/reverse.txt')),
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
import { JsonQrelsLayout } from '@zukhruf/evals/ranking';
import { DirFileSystem } from '@zukhruf/fs';
import { CollectionLoader } from '@capricious/cli/collection';

export default new CollectionLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  new JsonQrelsLayout({
    queries: {
      parse: ({ text, target }) => ({ query: text, target }),
      stringify: ({ query, target }) => ({ text: query, target }),
    },
  }),
  { relevance: 'graded' },
  { ignoreIdenticalIds: false },
);
`,
  'src/systems/words.ts': `export default async function target(collection) {
  return {
    retrieve: async (query) => ({
      passages: [...collection.corpus.keys()]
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
    await using folder = await root({
      ...declarations('src'),
      ...recordQueries,
    });

    const result = await capricious(
      'repro',
      'run:tiny/words',
      '--workers',
      workers,
      '--root',
      folder.path,
    );

    assert.equal(result.code, 0, result.stderr);
    const firsts = (
      await readFile(join(folder.path, 'output/runs/tiny/words.txt'), 'utf8')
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

void test('repro of a score stage whose runs are stale runs the runs first, then the score', async () => {
  await using folder = await root(declarations('src'));

  const result = await capricious(
    'repro',
    'score:tiny-eval',
    '--root',
    folder.path,
  );

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(eventLines(result.stdout), [
    'run:tiny/words: running',
    'run:tiny/words: done',
    'run:tiny/reverse: running',
    'run:tiny/reverse: done',
    'score:tiny-eval: running',
    'score:tiny-eval: done',
  ]);
  assert.deepEqual((await lockedStages(folder.path)).toSorted(), [
    'run:tiny/reverse',
    'run:tiny/words',
    'score:tiny-eval',
  ]);
});

void test('repro of a score stage whose inputs did not change does not run it, and says so', async () => {
  await using folder = await root(declarations('src'));
  const first = await capricious(
    'repro',
    'score:tiny-eval',
    '--root',
    folder.path,
  );
  assert.equal(first.code, 0, first.stderr);
  const scores = join(folder.path, 'output/scores/tiny-eval/words.txt');
  const before = await stat(scores);

  const second = await capricious(
    'repro',
    'score:tiny-eval',
    '--root',
    folder.path,
  );

  assert.equal(second.code, 0, second.stderr);
  assert.equal(eventLines(second.stdout).at(-1), 'score:tiny-eval: up to date');
  assert.deepEqual(
    eventLines(second.stdout).filter((event) => event.endsWith(': running')),
    [],
  );
  assert.equal((await stat(scores)).mtimeMs, before.mtimeMs);
});

void test.each<{ readonly stage: string; readonly command: string }>(
  [
    { stage: 'judge:tiny/judge', command: 'judge' },
    { stage: 'judge-check:tiny/judge', command: 'judge-check' },
  ],
  ({ stage, command }) =>
    test(`repro of ${stage} is refused with the command that sends its paid batch, and runs nothing`, async () => {
      await using folder = await root(declarations('src'));

      const result = await capricious('repro', stage, '--root', folder.path);

      assert.equal(result.code, 1, result.stdout);
      assert.equal(result.stdout, '');
      assert.equal(
        result.stderr,
        `capricious: ${stage} sends a paid batch, which repro never does; run capricious ${command} tiny-eval\n`,
      );
      await assert.rejects(stat(join(folder.path, 'capricious.lock.json')), {
        code: 'ENOENT',
      });
    }),
);

void test('repro of a name that no stage has is refused, with the command that prints every stage', async () => {
  await using folder = await root(declarations('src'));

  const result = await capricious(
    'repro',
    'run:tiny/word',
    '--root',
    folder.path,
  );

  assert.equal(result.code, 1, result.stdout);
  assert.equal(
    result.stderr,
    'capricious: no stage is named "run:tiny/word"; capricious plan prints every stage\n',
  );
});

// The lines of plan for the run stages.
function runStepLines(stdout: string): string[] {
  return stdout.split('\n').filter((line) => line.startsWith('run:'));
}

void test('plan after a complete run shows every run stage up to date', async () => {
  await using folder = await root(declarations('src'));
  const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.equal(ran.code, 0, ran.stderr);

  const result = await capricious('plan', '--root', folder.path);

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(runStepLines(result.stdout), [
    'run:tiny/words: skip (automatic): up to date',
    'run:tiny/reverse: skip (automatic): up to date',
  ]);
});

void test('a system that retrieves nothing for every query writes an empty run file, and score gives it 0 on every judged query', async () => {
  await using folder = await root({
    ...declarations('src'),
    'src/systems/reverse.ts': `export default async function reverse() {
  return { retrieve: async () => ({ passages: [], failures: new Map() }) };
}
`,
  });

  const result = await capricious('score', 'tiny-eval', '--root', folder.path);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(
    await readFile(join(folder.path, 'output/runs/tiny/reverse.txt'), 'utf8'),
    '',
  );
  const scores = await readFile(
    join(folder.path, 'output/scores/tiny-eval/reverse.txt'),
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
  await using folder = await root(declarations('src'));
  const first = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.equal(first.code, 0, first.stderr);

  const second = await capricious('run', 'tiny-eval', '--root', folder.path);

  assert.equal(second.code, 0, second.stderr);
  assert.deepEqual(eventLines(second.stdout), [
    'run:tiny/words: up to date',
    'run:tiny/reverse: up to date',
  ]);
});

void test("an edit of one system's file after a run makes only that system's run stage stale", async () => {
  await using folder = await root(declarations('src'));
  const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.equal(ran.code, 0, ran.stderr);
  await appendFile(join(folder.path, 'src/systems/words.ts'), '// edited\n');

  const result = await capricious('plan', '--root', folder.path);

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(runStepLines(result.stdout), [
    'run:tiny/words: run (automatic): module "src/systems/words.ts" modified',
    'run:tiny/reverse: skip (automatic): up to date',
  ]);
});

// A check file of the tiny collection whose grades carry the requests that
// the declared judge sends now: UmbrelaJudge on the model "none", which the
// file records with no settings.
async function writeCurrentCheck(folder: string): Promise<void> {
  const { collection } = await new CollectionLoader(
    new DirFileSystem(join(folder, 'data')),
    new JsonQrelsLayout(),
    { relevance: 'graded' },
    { ignoreIdenticalIds: false },
  ).load();
  const judge = { model: 'none', settings: {} };
  const pairs = [...collection.qrels.queries].flatMap((query) =>
    [...collection.qrels.case(query).expected.keys()].map((document) => ({
      query,
      document,
    })),
  );
  const qrels = new Map<string, Map<string, Graded<number>>>();
  for (const { query, document, request } of new UmbrelaJudge().prompts(
    collection,
    pairs,
    judge,
  ))
    qrels
      .getOrInsertComputed(query, () => new Map())
      .set(document, { grade: 2, request });
  await new JudgmentsFile(
    join(folder, 'output/judge-checks/tiny/judge/check.json'),
  ).write({
    id: 'check',
    judge: { ...judge, prompt: new UmbrelaJudge().prompt },
    qrels,
    failed: [],
    usage: { calls: 3, inputTokens: 0, outputTokens: 0, cost: 0 },
  });
}

// The number of pairs that plan says the held judge check sends.
function checkPairs(stdout: string): string | undefined {
  return stdout
    .split('\n')
    .find((line) => line.startsWith('judge-check:tiny/judge: '))
    ?.split('; ')
    .at(-1)
    ?.split(',')[0];
}

void test('plan of a judge check whose every graded pair a check holds with the request the judge sends now shows 0 pairs', async () => {
  await using folder = await root(declarations('src'));
  const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.equal(ran.code, 0, ran.stderr);
  await writeCurrentCheck(folder.path);

  const result = await capricious('plan', '--root', folder.path);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(checkPairs(result.stdout), '0 pairs');
});

void test.each<{ readonly change: string; readonly judge: string }>(
  [
    {
      change: 'model',
      judge: `import { UmbrelaJudge } from '@capricious/assessor';

export default { prompt: new UmbrelaJudge(), provider: { provider: 'none', doStartBatch() {} }, model: 'other' };
`,
    },
    {
      change: 'prompt',
      judge: `import { RubricJudge } from '@capricious/assessor';

export default { prompt: new RubricJudge({ template: 'Is {passage} about {query}?', grades: [0, 1, 2, 3] }), provider: { provider: 'none', doStartBatch() {} }, model: 'none' };
`,
    },
  ],
  ({ change, judge }) =>
    test(`plan of a judge check after a change of the judge's ${change} shows every graded pair again`, async () => {
      await using folder = await root({
        ...declarations('src'),
        'src/judges/judge.ts': judge,
      });
      const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
      assert.equal(ran.code, 0, ran.stderr);
      await writeCurrentCheck(folder.path);

      const result = await capricious('plan', '--root', folder.path);

      assert.equal(result.code, 0, result.stderr);
      assert.equal(checkPairs(result.stdout), '3 pairs');
    }),
);
