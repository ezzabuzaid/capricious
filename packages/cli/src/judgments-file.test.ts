import assert from 'node:assert/strict';
import { access, readFile, truncate } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { test } from 'node:test';

import { capricious } from './testing/capricious.ts';
import { fakeJudge, judgedRoot } from './testing/judged-root.ts';
import { writeJudgments } from './testing/judgments.ts';

void test('a judgments file cut to half is refused by plan, judge and score in one line that names the file and keeps its paid grades, and nothing is sent', async () => {
  // Arrange
  await using folder = await judgedRoot({
    'data/qrels.json': '{"q1":{"d1":2},"q2":{"d2":2},"q3":{"d3":1}}\n',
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
    'src/judges/judge.ts': fakeJudge({ batches: [[2]] }),
    'src/systems/first.ts': `export default async function first() {
  return {
    unavailable: [],
    retrieve: async () => ({
      passages: [{ passage: { id: 'd1', source: 'd1', content: '' }, score: 1 }],
      failures: new Map(),
    }),
  };
}
`,
    'src/evaluations/tiny-eval.ts': `import { NormalizedDcg } from '@zukhruf/evals/ranking';
import tiny from '../collections/tiny.ts';
import judge from '../judges/judge.ts';
import first from '../systems/first.ts';

export default {
  collection: tiny,
  systems: { first },
  depth: 3,
  pool: { depth: 3 },
  judge,
  measures: [new NormalizedDcg({ k: 10 })],
};
`,
  });
  const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.equal(ran.exitCode, 0, ran.stderr);
  const file = 'output/judgments/tiny/test/judge/paid.json';
  const path = join(folder.path, file);
  await writeJudgments(folder.path, file, { q2: { d1: 1 } });
  const whole = await readFile(path);
  await truncate(path, Math.floor(whole.length / 2));
  const half = await readFile(path);
  const refusal = `${relative(process.cwd(), path)} is not a judgments file: it is not JSON, as when it is cut short or holds merge conflict marks; its grades may be paid for: keep a copy of it, then repair it or take it back from git`;

  // Act
  const plan = await capricious('plan', '--root', folder.path);
  const judge = await capricious('judge', 'tiny-eval', '--root', folder.path);
  const score = await capricious('score', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(plan.exitCode, 0, plan.stderr);
  assert.ok(
    plan.lines
      .find((line) => line.startsWith('judge:tiny@test/judge: '))
      ?.endsWith(`; pairs unknown: ${refusal}`),
    plan.stdout,
  );
  assert.equal(judge.exitCode, 1, judge.stdout);
  assert.equal(
    judge.stderr,
    `capricious: The stage "judge:tiny@test/judge" failed: ${refusal}\n`,
  );
  assert.equal(score.exitCode, 1, score.stdout);
  assert.equal(
    score.stderr,
    `capricious: The stage "score:tiny-eval@test" failed: ${refusal}\n`,
  );
  await assert.rejects(access(join(folder.path, 'provider')), {
    code: 'ENOENT',
  });
  assert.deepEqual(await readFile(path), half);
});
