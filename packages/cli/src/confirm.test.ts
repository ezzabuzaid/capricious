import assert from 'node:assert/strict';
import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';

import { test } from '@zukhruf/parameterized-test';
import { Command } from '@zukhruf/process';
import { z } from 'zod';

import { capricious } from './testing/capricious.ts';
import { fakeJudge, judgedRoot } from './testing/judged-root.ts';

function finds(document: string): string {
  return `export default async function finds() {
  return {
    retrieve: async () => ({
      passages: [{ passage: { id: '${document}', source: '${document}', content: '' } }],
      failures: new Map(),
    }),
  };
}
`;
}

// A decision between a system that finds d1 and one that finds d2, on the
// held-out split test, where a third system of the evaluation has no run.
// People graded q2 d2 and q3 d1 there, so its judge is sent q2 d1, then q3 d2;
// on dev it is sent nothing. The files are the judge, and what a test declares
// beside these or in place of one.
async function root(
  files: Readonly<Record<string, string>> & {
    readonly 'src/judges/judge.ts': string;
  },
) {
  await using resources = new AsyncDisposableStack();
  const folder = resources.use(
    await judgedRoot({
      'data/qrels/dev.tsv':
        'query-id\tcorpus-id\tscore\nq1\td1\t1\nq1\td2\t0\nq1\td3\t0\n',
      'data/qrels/test.tsv':
        'query-id\tcorpus-id\tscore\nq2\td2\t1\nq3\td1\t0\n',
      'src/collections/tiny.ts': `import { fileURLToPath } from 'node:url';
import { BeirLayout } from '@zukhruf/evals/ranking';
import { DirFileSystem } from '@zukhruf/fs';
import { CollectionLoader, HumanGrades } from '@capricious/cli/collection';

export default new CollectionLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  (split) => new BeirLayout({ split }),
  new HumanGrades({ relevance: 'binary', relevanceLevel: 2 }),
  { ignoreIdenticalIds: false, splits: ['dev', 'test'] },
);
`,
      'src/systems/first.ts': finds('d1'),
      'src/systems/second.ts': finds('d2'),
      'src/systems/third.ts': finds('d3'),
      'src/evaluations/tiny-eval.ts': `import { NormalizedDcg } from '@zukhruf/evals/ranking';
import tiny from '../collections/tiny.ts';
import judge from '../judges/judge.ts';
import first from '../systems/first.ts';
import second from '../systems/second.ts';
import third from '../systems/third.ts';

export default {
  collection: tiny,
  systems: { first, second, third },
  depth: 3,
  pool: { depth: 3 },
  judge,
  measures: [new NormalizedDcg({ k: 10 })],
};
`,
      'src/decisions/pick.ts': `import evaluation from '../evaluations/tiny-eval.ts';

export default {
  evaluation,
  selection: 'dev',
  confirm: {
    splits: ['test'],
    baseline: 'first',
    change: 'second',
    rule: { success: ['nDCG@10'], guardrails: [], secondaries: [] },
  },
  test: { resamples: 200, seed: 1 },
};
`,
      ...files,
    }),
  );
  const init = await new Command('git', ['init', '--quiet', folder.path], {
    env: process.env,
    clock: globalThis,
  }).run();
  assert.equal(init.exitCode, 0, init.stderr);
  resources.move();
  return folder;
}

const recorded = z.object({
  decision: z.string(),
  measures: z.tuple([z.object({ baseline: z.number(), change: z.number() })]),
});

const record = 'output/decisions/pick/test.json';

// What the record of pick on test holds.
async function decided(folder: string) {
  const { decision, measures } = recorded.parse(
    JSON.parse(await readFile(join(folder, record), 'utf8')),
  );
  const [{ baseline, change }] = measures;
  return {
    decision,
    baseline: baseline.toFixed(4),
    change: change.toFixed(4),
  };
}

async function killedJudge(evaluation: string, folder: string) {
  const killed = await capricious('judge', evaluation, '--root', folder);
  assert.equal(killed.signal, 'SIGKILL', killed.stderr);
}

const batchRecord = 'output/.journal/tiny/test/judgments/judge.batch.json';
const formerBatchRecord = 'output/judgments/tiny/test/judge/pending.batch.json';
const journal = 'output/.journal/tiny/test/judgments/judge.jsonl';

const commands = [
  { command: 'confirm', args: ['confirm', 'pick'] },
  { command: 'repro of the stage', args: ['repro', 'confirm:pick@test'] },
] as const;

void test.each(
  commands.flatMap(({ command, args }) => [
    {
      command,
      args,
      left: 'every reply',
      answers: [0, 3],
      killedAfter: 2,
      decision: 'ship',
      // Without the replies, second finds nothing relevant for q3.
      baseline: '0.0000',
      change: '1.0000',
    },
    {
      command,
      args,
      left: 'one reply of two',
      answers: [3, 0],
      killedAfter: 1,
      decision: 'dont-ship',
      // Each finds one of the two relevant documents of q2. Without the reply,
      // first finds none.
      baseline: '0.3066',
      change: '0.3066',
    },
  ]),
  ({ command, args, left, answers, killedAfter, ...expected }) =>
    test(`${command} records a decision on every grade that is paid, after a kill that left ${left} in the journal of the held-out judge and no recorded batch, and sends nothing`, async () => {
      // Arrange
      await using folder = await root({
        'src/judges/judge.ts': fakeJudge({
          batches: [answers, answers],
          killedAfter,
        }),
      });
      await killedJudge('tiny-eval', folder.path);
      await rm(join(folder.path, batchRecord));

      // Act
      const result = await capricious(...args, '--root', folder.path);

      // Assert
      assert.deepEqual(
        await decided(folder.path),
        expected,
        result.stdout + result.stderr,
      );
      assert.equal((await readdir(join(folder.path, 'provider'))).length, 1);
    }),
);

void test.each(
  commands.flatMap(({ command, args }) => [
    { command, args, place: 'beside the journal', at: batchRecord },
    {
      command,
      args,
      place: 'where an earlier version left it',
      at: formerBatchRecord,
    },
  ]),
  ({ command, args, place, at }) =>
    test(`${command} refuses while a batch is recorded for the held-out judge ${place}, in one line that names the judge command, and changes nothing; after that command the decision counts the batch's grades`, async () => {
      // Arrange
      const batches = [[0, 3]] as const;
      await using folder = await root({
        'src/judges/judge.ts': fakeJudge({ batches, killedAfter: 2 }),
      });
      await killedJudge('tiny-eval', folder.path);
      await mkdir(dirname(join(folder.path, at)), { recursive: true });
      await rename(join(folder.path, batchRecord), join(folder.path, at));
      const kept = () =>
        Promise.all(
          [at, journal].map((path) =>
            readFile(join(folder.path, path), 'utf8'),
          ),
        );
      const before = await kept();

      // Act
      const refused = await capricious(...args, '--root', folder.path);
      const after = await kept();
      const spent = await readdir(join(folder.path, 'output'));
      await writeFile(
        join(folder.path, 'src/judges/judge.ts'),
        fakeJudge({ batches }),
      );
      const judged = await capricious(
        'judge',
        'tiny-eval',
        '--root',
        folder.path,
      );
      const confirmed = await capricious(...args, '--root', folder.path);

      // Assert
      assert.equal(refused.exitCode, 1, refused.stdout);
      assert.equal(
        refused.stderr,
        'capricious: The stage "confirm:pick@test" failed: judge:tiny@test/judge has 2 pairs with no grade and a batch recorded for it, and a confirmation is final, so nothing was decided; run capricious judge tiny-eval first, which reads that batch\n',
      );
      assert.deepEqual(after, before);
      assert.ok(!spent.includes('decisions'), spent.join(' '));
      assert.equal(judged.exitCode, 0, judged.stderr);
      assert.equal(confirmed.exitCode, 0, confirmed.stderr);
      assert.deepEqual(await decided(folder.path), {
        decision: 'ship',
        baseline: '0.0000',
        change: '1.0000',
      });
      assert.equal((await readdir(join(folder.path, 'provider'))).length, 1);
    }),
);

// Holds the change by a margin, so a lower mean of the baseline can ship it.
const byMargin = `import evaluation from '../evaluations/tiny-eval.ts';

export default {
  evaluation,
  selection: 'dev',
  confirm: {
    splits: ['test'],
    baseline: 'first',
    change: 'second',
    rule: {
      success: [],
      guardrails: [{ measure: 'nDCG@10', margin: { absolute: 0.7 } }],
      secondaries: [],
    },
  },
  test: { resamples: 200, seed: 1 },
};
`;

void test.each(
  [
    { run: 'on disk', pairs: '2 pairs', lose: async () => undefined },
    {
      run: 'not on disk',
      pairs: 'an unknown number of pairs',
      lose: (folder: string) =>
        rm(join(folder, 'output/runs/tiny/test/third.txt')),
    },
  ],
  ({ run, pairs, lose }) =>
    test(`confirm refuses while the recorded batch holds only pairs that the change of another decision on the split brought in, with the run of that change ${run}; after the judge command the decision counts their grades`, async () => {
      // Arrange
      const batches = [[3, 0]] as const;
      await using folder = await root({
        'data/qrels/test.tsv':
          'query-id\tcorpus-id\tscore\nq2\td1\t1\nq2\td2\t0\nq3\td1\t0\nq3\td2\t0\n',
        'src/judges/judge.ts': fakeJudge({ batches, killedAfter: 2 }),
        'src/decisions/pick.ts': byMargin,
        'src/decisions/other-pick.ts': `import pick from './pick.ts';

export default { ...pick, confirm: { ...pick.confirm, change: 'third' } };
`,
      });
      await killedJudge('tiny-eval', folder.path);
      await lose(folder.path);

      // Act
      const refused = await capricious(
        'confirm',
        'pick',
        '--root',
        folder.path,
      );
      const spent = await readdir(join(folder.path, 'output'));
      await writeFile(
        join(folder.path, 'src/judges/judge.ts'),
        fakeJudge({ batches }),
      );
      const judged = await capricious(
        'judge',
        'tiny-eval',
        '--root',
        folder.path,
      );
      const confirmed = await capricious(
        'confirm',
        'pick',
        '--root',
        folder.path,
      );

      // Assert
      assert.equal(refused.exitCode, 1, refused.stdout);
      assert.equal(
        refused.stderr,
        `capricious: The stage "confirm:pick@test" failed: judge:tiny@test/judge has ${pairs} with no grade and a batch recorded for it, and a confirmation is final, so nothing was decided; run capricious judge tiny-eval first, which reads that batch\n`,
      );
      assert.ok(!spent.includes('decisions'), spent.join(' '));
      assert.equal(judged.exitCode, 0, judged.stderr);
      assert.equal(confirmed.exitCode, 0, confirmed.stderr);
      // Without the grade of q2 d3, first finds the one relevant document of q2:
      // 0.5000, and the change does not ship.
      assert.deepEqual(await decided(folder.path), {
        decision: 'ship',
        baseline: '0.3066',
        change: '0.0000',
      });
      assert.equal((await readdir(join(folder.path, 'provider'))).length, 1);
    }),
);

void test('repro of a judge stage refuses while a batch is recorded for it, in one line that says the judge command reads that batch, and sends nothing', async () => {
  // Arrange
  await using folder = await root({
    'src/judges/judge.ts': fakeJudge({ batches: [[0, 3]], killedAfter: 2 }),
  });
  await killedJudge('tiny-eval', folder.path);

  // Act
  const result = await capricious(
    'repro',
    'judge:tiny@test/judge',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(
    result.stderr,
    'capricious: judge:tiny@test/judge has 2 pairs with no grade and a batch recorded for it; run capricious judge tiny-eval, which reads that batch\n',
  );
  assert.equal((await readdir(join(folder.path, 'provider'))).length, 1);
});

void test.each(
  [
    {
      state: 'a damaged line in the journal of the held-out judge',
      damage: async (folder: string) => {
        await rm(join(folder, batchRecord));
        const path = join(folder, journal);
        const text = await readFile(path, 'utf8');
        await writeFile(path, text.replace('"kind":"graded"', '"kind":"grad"'));
      },
      refusal: (folder: string) =>
        `${join(folder, journal)}:2 is not an entry of the journal; repair or delete that line, never the file, which holds paid replies; a line that starts a judging, such as line 1, can only be repaired`,
    },
    {
      state: 'two records of a batch of the held-out judge',
      damage: async (folder: string) => {
        const former = join(folder, formerBatchRecord);
        await mkdir(dirname(former), { recursive: true });
        await copyFile(join(folder, batchRecord), former);
      },
      refusal: (folder: string) => {
        const shown = (path: string) =>
          relative(process.cwd(), join(folder, path));
        return `${shown(formerBatchRecord)} and ${shown(batchRecord)} each record a batch of the same judge, and one of them records the batch that runs: keep that one, move the other out of the root, and run the command again; never delete a record of a batch, which may be paid for`;
      },
    },
  ],
  ({ state, damage, refusal }) =>
    test(`confirm refuses ${state} in one line and records no decision`, async () => {
      // Arrange
      await using folder = await root({
        'src/judges/judge.ts': fakeJudge({
          batches: [[0, 3]],
          killedAfter: 2,
        }),
      });
      await killedJudge('tiny-eval', folder.path);
      await damage(folder.path);

      // Act
      const result = await capricious('confirm', 'pick', '--root', folder.path);

      // Assert
      assert.equal(result.exitCode, 1, result.stdout);
      assert.equal(
        result.stderr,
        `capricious: The stage "confirm:pick@test" failed: ${refusal(folder.path)}\n`,
      );
      await assert.rejects(readFile(join(folder.path, record)), {
        code: 'ENOENT',
      });
    }),
);

const otherJudge = fakeJudge({ batches: [[3]], killedAfter: 0 });

void test.each(
  [
    {
      whose: 'of another judge on the split',
      evaluation: 'other-eval',
      at: 'output/.journal/tiny/test/judgments/other.batch.json',
      declares: () =>
        root({
          'src/judges/judge.ts': fakeJudge({ batches: [] }),
          'src/judges/other.ts': otherJudge,
          'src/evaluations/other-eval.ts': `import evaluation from './tiny-eval.ts';
import judge from '../judges/other.ts';

export default { ...evaluation, judge };
`,
          'src/decisions/other-pick.ts': `import evaluation from '../evaluations/other-eval.ts';
import pick from './pick.ts';

export default { ...pick, evaluation };
`,
        }),
    },
    {
      whose: 'of the judge on another split',
      evaluation: 'tiny-eval',
      at: 'output/.journal/tiny/dev/judgments/judge.batch.json',
      declares: () =>
        root({
          'src/judges/judge.ts': otherJudge,
          'data/qrels/dev.tsv': 'query-id\tcorpus-id\tscore\nq1\td1\t1\n',
        }),
    },
  ],
  ({ whose, evaluation, at, declares }) =>
    test(`confirm decides while a batch ${whose} is recorded`, async () => {
      // Arrange
      await using folder = await declares();
      await killedJudge(evaluation, folder.path);
      const before = await readFile(join(folder.path, at), 'utf8');

      // Act
      const result = await capricious('confirm', 'pick', '--root', folder.path);

      // Assert
      assert.equal(result.exitCode, 3, result.stderr);
      // With no grade of the judge, second finds nothing relevant for q3.
      assert.deepEqual(await decided(folder.path), {
        decision: 'dont-ship',
        baseline: '0.0000',
        change: '0.5000',
      });
      assert.equal(await readFile(join(folder.path, at), 'utf8'), before);
    }),
);

void test('confirm decides on the grades of a held-out judge that was changed, killed and changed back, while the batch of the change is recorded', async () => {
  // Arrange
  const batches = [[0, 3], [1]] as const;
  const declared = fakeJudge({ batches });
  await using folder = await root({ 'src/judges/judge.ts': declared });
  const judged = await capricious('judge', 'tiny-eval', '--root', folder.path);
  assert.equal(judged.exitCode, 0, judged.stderr);
  const judgeFile = join(folder.path, 'src/judges/judge.ts');
  await writeFile(
    judgeFile,
    fakeJudge({ batches, killedAfter: 0 }).replace(
      'claude-haiku-5-5',
      'claude-sonnet-5',
    ),
  );
  await killedJudge('tiny-eval', folder.path);
  await writeFile(judgeFile, declared);
  const before = await readFile(join(folder.path, batchRecord), 'utf8');

  // Act
  const result = await capricious('confirm', 'pick', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await decided(folder.path), {
    decision: 'ship',
    baseline: '0.0000',
    change: '1.0000',
  });
  assert.equal(await readFile(join(folder.path, batchRecord), 'utf8'), before);
});
