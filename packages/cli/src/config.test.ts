import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile, readdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';

import { TemporaryFiles } from '@zukhruf/fs';
import { test } from '@zukhruf/parameterized-test';
import { z } from 'zod';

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
  'scores/tiny-eval/coverage/reverse.txt',
  'scores/tiny-eval/coverage/words.txt',
  'scores/tiny-eval/reverse.txt',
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
