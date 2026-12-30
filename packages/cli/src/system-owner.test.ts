import assert from 'node:assert/strict';
import { appendFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { test } from '@testrig/parameterized';

import { capricious } from './testing/capricious.ts';
import { temporaryRoot } from './testing/temporary-root.ts';

const evaluation = (
  measures: string,
) => `import { HitRate, NormalizedDcg } from '@zukhruf/evals/ranking';
import tiny from '../collections/tiny.ts';
import { grid } from '../systems/grid.ts';

export default {
  collection: tiny,
  systems: { ...grid, inline: (...built) => grid['finds-d1'](...built) },
  depth: 2,
  measures: [${measures}],
};
`;

const runLines = (lines: readonly string[]) =>
  lines.map((line) => line.trim()).filter((line) => line.startsWith('run:'));

void test('an edit of an evaluation makes stale only the run of the system that it builds itself, and an edit of a file of systems/ makes stale the run of a system in an object that it exports', async () => {
  // Arrange
  await using folder = await temporaryRoot({
    'package.json': '{"type":"module","private":true}\n',
    'data/corpus.jsonl': '{"_id":"d1","title":"","text":"apple pie"}\n',
    'data/queries.jsonl': '{"_id":"q1","text":"apple"}\n',
    'data/qrels/test.tsv': 'query-id\tcorpus-id\tscore\nq1\td1\t1\n',
    'src/collections/tiny.ts': `import { fileURLToPath } from 'node:url';
import { BeirLayout } from '@capricious/collections';
import { DirFileSystem } from '@zukhruf/fs';
import { CollectionLoader, HumanGrades } from '@capricious/cli/collection';

export default new CollectionLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  (split) => new BeirLayout({ split }),
  new HumanGrades({ relevance: 'graded' }),
  { ignoreIdenticalIds: false, splits: ['test'] },
);
`,
    'src/systems/grid.ts': `const finds = (id) => async () => ({
  unavailable: [],
  retrieve: async () => ({
    passages: [{ passage: { id, source: id, content: '' } }],
    failures: new Map(),
  }),
});

export const grid = { 'finds-d1': finds('d1') };
`,
    'src/evaluations/tiny-eval.ts': evaluation('new NormalizedDcg({ k: 10 })'),
  });
  const plan = () => capricious('plan', '--root', folder.path);
  const run = () => capricious('run', 'tiny-eval', '--root', folder.path);

  // Act
  const firstRun = await run();
  await writeFile(
    join(folder.path, 'src/evaluations/tiny-eval.ts'),
    evaluation('new NormalizedDcg({ k: 10 }), new HitRate({ k: 1 })'),
  );
  const afterEvaluation = await plan();
  const secondRun = await run();
  await appendFile(join(folder.path, 'src/systems/grid.ts'), '// edited\n');
  const afterSystem = await plan();

  // Assert
  assert.equal(firstRun.exitCode, 0, firstRun.stderr);
  assert.equal(afterEvaluation.exitCode, 0, afterEvaluation.stderr);
  assert.deepEqual(runLines(afterEvaluation.lines), [
    'run:tiny@test/finds-d1: skip (automatic): up to date',
    'run:tiny@test/inline: run (automatic): module "src/evaluations/tiny-eval.ts" modified',
  ]);
  assert.equal(secondRun.exitCode, 0, secondRun.stderr);
  assert.equal(afterSystem.exitCode, 0, afterSystem.stderr);
  assert.deepEqual(runLines(afterSystem.lines), [
    'run:tiny@test/finds-d1: run (automatic): module "src/systems/grid.ts" modified',
    'run:tiny@test/inline: run (automatic): module "src/systems/grid.ts" modified',
  ]);
});
