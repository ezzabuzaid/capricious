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
import { z } from 'zod';

import { capricious } from './testing/capricious.ts';
import { git } from './testing/git.ts';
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

function tinyCollection(splits: readonly string[]): string {
  return `import { fileURLToPath } from 'node:url';
import { BeirLayout } from '@zukhruf/evals/ranking';
import { DirFileSystem } from '@zukhruf/fs';
import { CollectionLoader, HumanGrades } from '@capricious/cli/collection';

export default new CollectionLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  (split) => new BeirLayout({ split }),
  new HumanGrades({ relevance: 'binary', relevanceLevel: 2 }),
  { ignoreIdenticalIds: false, splits: ${JSON.stringify(splits)} },
);
`;
}

const lateQrels = 'query-id\tcorpus-id\tscore\nq1\td2\t1\n';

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
      'src/collections/tiny.ts': tinyCollection(['dev', 'test']),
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
  await git(folder.path, 'init', '--quiet');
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

const damagedLine = `confirm:pick@test: blocked (manual): ${record}: does not read as a decision record, and may say that a held-out split is spent, so never delete it: restore it from git or a backup; if neither holds it, confirm on a new held-out split`;

function cut(text: string): string {
  return text.slice(0, text.length / 2);
}

// The root after pick confirmed test, which sends nothing.
async function confirmedRoot(files: Readonly<Record<string, string>> = {}) {
  await using resources = new AsyncDisposableStack();
  const folder = resources.use(
    await root({
      'src/judges/judge.ts': fakeJudge({ batches: [[0, 3]] }),
      ...files,
    }),
  );
  const first = await capricious('confirm', 'pick', '--root', folder.path);
  assert.equal(first.exitCode, 3, first.stderr);
  resources.move();
  return folder;
}

void test.each(
  [
    { state: 'cut to half', damage: cut },
    { state: 'empty', damage: () => '' },
    {
      state: 'in merge conflict',
      damage: (text: string) =>
        `<<<<<<< HEAD\n${text}=======\n${text}>>>>>>> other\n`,
    },
    { state: '{}', damage: () => '{}' },
    { state: 'null', damage: () => 'null' },
    { state: '[]', damage: () => '[]' },
    {
      state: 'without its confirmation',
      damage: (text: string) => text.replace('"confirmation"', '"confirmed"'),
    },
    {
      state: 'without the queries that it confirmed',
      damage: (text: string) => text.replace('"queries"', '"query"'),
    },
    {
      state: 'with an empty list of queries',
      damage: (text: string) =>
        text.replace(/"queries": \[[^\]]*\]/, '"queries": []'),
    },
  ],
  ({ state, damage }) =>
    test(`confirm refuses while the record of its split, which only the disk holds, is ${state}, in one line, also under a changed declaration; the record stays and nothing is sent`, async () => {
      // Arrange
      await using folder = await confirmedRoot();
      const path = join(folder.path, record);
      const whole = await readFile(path, 'utf8');
      const damaged = damage(whole);
      assert.notEqual(damaged, whole);
      await writeFile(path, damaged);

      // Act
      const same = await capricious('confirm', 'pick', '--root', folder.path);
      const decision = join(folder.path, 'src/decisions/pick.ts');
      const declared = await readFile(decision, 'utf8');
      await writeFile(decision, declared.replace('seed: 1', 'seed: 2'));
      const changed = await capricious(
        'confirm',
        'pick',
        '--root',
        folder.path,
      );

      // Assert
      for (const refused of [same, changed]) {
        assert.equal(refused.exitCode, 1, refused.stdout);
        assert.equal(refused.stdout, '');
        assert.equal(refused.stderr, `capricious: ${damagedLine}\n`);
      }
      assert.equal(await readFile(path, 'utf8'), damaged);
      await assert.rejects(readdir(join(folder.path, 'provider')), {
        code: 'ENOENT',
      });
    }),
);

void test('plan names the confirm stage of a damaged record as blocked where it named the confirmation, and every other line stays', async () => {
  // Arrange
  await using folder = await confirmedRoot();
  const before = await capricious('plan', '--root', folder.path);
  const path = join(folder.path, record);
  await writeFile(path, cut(await readFile(path, 'utf8')));

  // Act
  const after = await capricious('plan', '--root', folder.path);

  // Assert
  assert.equal(after.exitCode, 0, after.stderr);
  const confirmed = `confirm:pick@test: confirmed in ${record}`;
  assert.ok(before.lines.includes(confirmed), before.stdout);
  assert.equal(after.stdout, before.stdout.replace(confirmed, damagedLine));
});

void test('run, score and repro of the evaluation and confirm of a decision on another split work while a record is damaged', async () => {
  // Arrange
  await using folder = await confirmedRoot({
    'src/decisions/other-pick.ts': `import pick from './pick.ts';

export default { ...pick, confirm: { ...pick.confirm, splits: ['late'] } };
`,
    'src/collections/tiny.ts': tinyCollection(['dev', 'test', 'late']),
    'data/qrels/late.tsv': lateQrels,
  });
  const path = join(folder.path, record);
  await writeFile(path, '');

  // Act
  const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
  const scored = await capricious('score', 'tiny-eval', '--root', folder.path);
  const other = await capricious(
    'confirm',
    'other-pick',
    '--root',
    folder.path,
  );
  const every = await capricious('repro', '--root', folder.path);

  // Assert
  assert.equal(ran.exitCode, 0, ran.stderr);
  assert.equal(scored.exitCode, 0, scored.stderr);
  assert.equal(other.exitCode, 3, other.stderr);
  assert.equal(every.exitCode, 0, every.stderr);
  assert.ok(every.lines.includes(damagedLine), every.stdout);
  assert.equal(await readFile(path, 'utf8'), '');
});

const sameDataElsewhere: Readonly<Record<string, string>> = {
  'src/collections/again.ts': tinyCollection(['dev', 'held']).replace(
    'new BeirLayout({ split })',
    "new BeirLayout({ split: split === 'held' ? 'test' : split })",
  ),
  'src/evaluations/again-eval.ts': `import again from '../collections/again.ts';
import evaluation from './tiny-eval.ts';

export default { ...evaluation, collection: again };
`,
  'src/decisions/twin.ts': `import evaluation from '../evaluations/again-eval.ts';
import pick from './pick.ts';

export default { ...pick, evaluation, confirm: { ...pick.confirm, splits: ['held'] } };
`,
};

void test.each(
  [
    {
      twin: 'of the same evaluation',
      stage: 'confirm:twin@test',
      spent: "split 'test' of tiny",
      files: {
        'src/decisions/twin.ts': `import pick from './pick.ts';

export default { ...pick, test: { resamples: 200, seed: 7 } };
`,
      },
    },
    {
      twin: 'that gives the split another name in another collection file',
      stage: 'confirm:twin@held',
      spent: "split 'held' of again",
      files: sameDataElsewhere,
    },
  ],
  ({ twin, stage, spent, files }) =>
    test(`a second decision ${twin} is blocked while the first one's record is damaged, runs nothing on the split and writes no record, and is refused as spent once that record is restored`, async () => {
      // Arrange
      await using folder = await confirmedRoot(files);
      const path = join(folder.path, record);
      const whole = await readFile(path, 'utf8');
      await writeFile(path, '');

      // Act
      const plan = await capricious('plan', 'twin', '--root', folder.path);
      const blocked = await capricious(
        'confirm',
        'twin',
        '--root',
        folder.path,
      );
      await writeFile(path, whole);
      const refused = await capricious(
        'confirm',
        'twin',
        '--root',
        folder.path,
      );

      // Assert
      const line = damagedLine.replace('confirm:pick@test', stage);
      assert.equal(plan.exitCode, 0, plan.stderr);
      assert.equal(plan.stdout, `${line}\n`);
      assert.equal(blocked.exitCode, 1, blocked.stdout);
      assert.equal(blocked.stdout, '');
      assert.equal(blocked.stderr, `capricious: ${line}\n`);
      assert.equal(refused.exitCode, 1, refused.stdout);
      assert.equal(
        refused.stderr,
        `capricious: The stage "${stage}" failed: ${spent} is spent: decision pick confirmed tiny@test in ${record}; add a new held-out split\n`,
      );
      await assert.rejects(
        readdir(join(folder.path, 'output/decisions/twin')),
        {
          code: 'ENOENT',
        },
      );
    }),
);

const onTest = (seed: number) => `import pick from './pick.ts';

export default {
  ...pick,
  confirm: { ...pick.confirm, splits: ['test'] },
  test: { resamples: 200, seed: ${seed} },
};
`;

void test('a decision whose damaged record nothing can restore is confirmed on a new held-out split, and the split that it gave up stays blocked for a decision that held it then and for one declared later', async () => {
  // Arrange
  await using folder = await confirmedRoot({
    'src/decisions/twin.ts': onTest(7),
  });
  const path = join(folder.path, record);
  await writeFile(path, '');
  await writeFile(
    join(folder.path, 'src/collections/tiny.ts'),
    tinyCollection(['dev', 'test', 'late']),
  );
  await writeFile(join(folder.path, 'data/qrels/late.tsv'), lateQrels);
  const decision = join(folder.path, 'src/decisions/pick.ts');
  const declared = await readFile(decision, 'utf8');
  await writeFile(
    decision,
    declared.replace("splits: ['test']", "splits: ['late']"),
  );

  // Act
  const result = await capricious('confirm', 'pick', '--root', folder.path);
  const twin = await capricious('confirm', 'twin', '--root', folder.path);
  await rm(join(folder.path, 'src/decisions/twin.ts'));
  await writeFile(join(folder.path, 'src/decisions/fresh.ts'), onTest(9));
  const fresh = await capricious('confirm', 'fresh', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 3, result.stderr);
  assert.ok(
    result.lines.includes('late: dont-ship, second against first'),
    result.stdout,
  );
  for (const [name, refused] of Object.entries({ twin, fresh })) {
    assert.equal(refused.exitCode, 1, refused.stdout);
    assert.equal(refused.stdout, '');
    assert.equal(
      refused.stderr,
      `capricious: ${damagedLine.replace('confirm:pick@test', `confirm:${name}@test`)}\n`,
    );
  }
  assert.equal(await readFile(path, 'utf8'), '');
  assert.deepEqual(await readdir(join(folder.path, 'output/decisions')), [
    'pick',
  ]);
});

void test.each(
  [
    {
      damaged: "another decision's record on the split",
      at: 'output/decisions/twin/test.json',
    },
    {
      damaged: 'a file of the same name in another folder',
      at: 'fixtures/decisions/pick/test.json',
    },
  ],
  ({ damaged, at }) =>
    test(`a decision whose own record reads stays confirmed while ${damaged} is damaged, and the other decision on the split is blocked`, async () => {
      // Arrange
      await using folder = await confirmedRoot({
        'src/decisions/twin.ts': onTest(7),
      });
      const before = await capricious('confirm', 'pick', '--root', folder.path);
      await mkdir(dirname(join(folder.path, at)), { recursive: true });
      await writeFile(join(folder.path, at), '');

      // Act
      const plan = await capricious('plan', 'pick', '--root', folder.path);
      const after = await capricious('confirm', 'pick', '--root', folder.path);
      const twin = await capricious('confirm', 'twin', '--root', folder.path);

      // Assert
      assert.equal(plan.exitCode, 0, plan.stderr);
      assert.equal(plan.stdout, `confirm:pick@test: confirmed in ${record}\n`);
      assert.equal(after.exitCode, 3, after.stderr);
      assert.equal(after.stdout, before.stdout);
      assert.equal(twin.exitCode, 1, twin.stdout);
      assert.equal(twin.stdout, '');
      assert.equal(
        twin.stderr,
        `capricious: ${damagedLine.replace('confirm:pick@test', 'confirm:twin@test').replace(record, at)}\n`,
      );
    }),
);

void test("confirm writes no record when another decision's record on the split is damaged while the systems run", async () => {
  // Arrange
  const twinRecord = 'output/decisions/twin/test.json';
  await using folder = await root({
    'src/judges/judge.ts': fakeJudge({ batches: [[0, 3]] }),
    'src/decisions/twin.ts': onTest(7),
    'src/systems/second.ts': `import { mkdirSync, writeFileSync } from 'node:fs';

export default async function damages() {
  return {
    retrieve: async () => {
      mkdirSync(new URL('../../output/decisions/twin/', import.meta.url), { recursive: true });
      writeFileSync(new URL('../../${twinRecord}', import.meta.url), '');
      return {
        passages: [{ passage: { id: 'd2', source: 'd2', content: '' } }],
        failures: new Map(),
      };
    },
  };
}
`,
  });

  // Act
  const result = await capricious('confirm', 'pick', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.ok(result.lines.includes('confirm:pick@test: running'), result.stdout);
  assert.equal(
    result.stderr,
    `capricious: ${damagedLine
      .replace(
        'confirm:pick@test: blocked (manual)',
        'The stage "confirm:pick@test" failed',
      )
      .replace(record, twinRecord)}\n`,
  );
  await assert.rejects(readFile(join(folder.path, record)), {
    code: 'ENOENT',
  });
});

void test('a committed record that is empty on disk is refused by confirm, which prints the record once it is restored from git', async () => {
  // Arrange
  await using folder = await confirmedRoot();
  await git(folder.path, 'add', record);
  await git(folder.path, 'commit', '--quiet', '-m', 'confirm pick');
  await writeFile(join(folder.path, record), '');

  // Act
  const refused = await capricious('confirm', 'pick', '--root', folder.path);
  await git(folder.path, 'checkout', '--', record);
  const confirmed = await capricious('confirm', 'pick', '--root', folder.path);

  // Assert
  assert.equal(refused.exitCode, 1, refused.stdout);
  assert.equal(refused.stderr, `capricious: ${damagedLine}\n`);
  assert.equal(confirmed.exitCode, 3, confirmed.stderr);
  assert.match(
    confirmed.stdout,
    /^confirm:pick@test: confirmed at [\da-f]{12} \(output\/decisions\/pick\/test\.json\)\ntest: dont-ship, second against first\n/,
  );
});

void test('a record that was committed cut short and is repaired on disk is the confirmation of its split', async () => {
  // Arrange
  await using folder = await confirmedRoot();
  const path = join(folder.path, record);
  const whole = await readFile(path, 'utf8');
  await writeFile(path, cut(whole));
  await git(folder.path, 'add', record);
  await git(folder.path, 'commit', '--quiet', '-m', 'a cut record');
  await writeFile(path, whole);

  // Act
  const result = await capricious('confirm', 'pick', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 3, result.stderr);
  assert.equal(result.lines[0], `confirm:pick@test: confirmed in ${record}`);
});

void test("confirm decides beside files of other tools whose paths read as a record's and that do not read as one", async () => {
  // Arrange
  await using folder = await root({
    'src/judges/judge.ts': fakeJudge({ batches: [[0, 3]] }),
    'docs/decisions/0001/meta.json': '// a comment\n{"status":"accepted"}\n',
    'vendor/other/decisions/x/y.json': '',
    'fixtures/decisions/board/test.json': '{"confirmation":"approved"}\n',
  });

  // Act
  const result = await capricious('confirm', 'pick', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 3, result.stderr);
  assert.equal((await decided(folder.path)).decision, 'dont-ship');
});
