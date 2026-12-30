import assert from 'node:assert/strict';
import { constants } from 'node:fs';
import {
  chmod,
  copyFile,
  cp,
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

import { test } from '@testrig/parameterized';
import { TemporaryFiles } from '@zukhruf/fs';
import { Command, ExitError } from '@zukhruf/process';
import { z } from 'zod';

import { capricious } from './testing/capricious.ts';
import { DecisionRecords } from './testing/decision-records.ts';
import { findsSystem } from './testing/finds-system.ts';
import { git } from './testing/git.ts';
import { fakeJudge, judgedRoot } from './testing/judged-root.ts';

function tinyCollection(splits: readonly string[]): string {
  return `import { fileURLToPath } from 'node:url';
import { BeirLayout } from '@capricious/collections';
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
      'src/systems/first.ts': findsSystem('d1'),
      'src/systems/second.ts': findsSystem('d2'),
      'src/systems/third.ts': findsSystem('d3'),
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

// What the record of pick on test holds.
async function decided(folder: string) {
  const record = await new DecisionRecords(folder).only('pick');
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

void test('confirm refuses while a batch is recorded for a held-out judge that now sends one call for each request, in one line with the way out', async () => {
  // Arrange
  const batch = fakeJudge({ batches: [[0, 3]], killedAfter: 2 });
  const calls = batch
    .replace('import { Route, WaitForEnd }', 'import { LocalBatch }')
    .replace(
      "new WaitForEnd(new Route({ api, model: 'claude-haiku-5-5' }))",
      "new LocalBatch({ provider: { languageModel() { throw new Error('this test calls no model'); } }, model: 'claude-haiku-5-5', concurrency: 1 })",
    );
  await using folder = await root({ 'src/judges/judge.ts': batch });
  await killedJudge('tiny-eval', folder.path);
  await writeFile(join(folder.path, 'src/judges/judge.ts'), calls);

  // Act
  const refused = await capricious('confirm', 'pick', '--root', folder.path);

  // Assert
  assert.equal(refused.exitCode, 1, refused.stdout);
  assert.match(
    refused.stderr,
    /^capricious: The stage "confirm:pick@test" failed: \S*judge\.batch\.json records a provider batch, or a start of one, that was not settled, and \S*judge\.ts now sends one call for each request, .* run capricious judge tiny-eval to settle it, or delete the record once the provider's list shows no such batch\n$/,
  );
  const outputs = await readdir(join(folder.path, 'output'));
  assert.ok(!outputs.includes('decisions'), outputs.join(' '));
});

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
      await assert.rejects(readdir(join(folder.path, 'output/decisions')), {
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

function cut(text: string): string {
  return text.slice(0, text.length / 2);
}

function recordKey(path: string): string {
  const [, key = ''] = /\.([\da-f]{16})\.json$/.exec(path) ?? [];
  return key;
}

const unread = (place: string) =>
  `${place}: does not read as a decision record, and`;
const spentWays =
  'restore the file from git or a backup, or add a new held-out split';
const ownKeyCut = (place: string, split = 'test', collection = 'tiny') =>
  `${unread(place)} its key is that of split '${split}' of ${collection}, so the split is spent: ${spentWays}`;
const unknownKeyCut = (place: string) =>
  `${unread(place)} no declared split has its key, so which queries it spent is unknown: restore the file from git or a backup; or declare the data that it confirmed again; or, when both are gone, accept the loss in the decision, confirm: { lost: ['${recordKey(place)}'] }`;
const blocked = (stage: string, reason: string) =>
  `${stage}: blocked (manual): ${reason}`;
const spentIn = (path: string, stage: string, split = "'test' of tiny") =>
  blocked(
    stage,
    `split ${split} is spent: decision pick confirmed tiny@test in ${path}; replace it in confirm.splits with a new held-out split`,
  );

// The root after pick confirmed test, which sends nothing, and the path of its
// record.
async function confirmedRoot(
  signal: AbortSignal,
  files: Readonly<Record<string, string>> = {},
) {
  await using resources = new AsyncDisposableStack();
  const folder = resources.use(
    await root({
      'src/judges/judge.ts': fakeJudge({ batches: [[0, 3]] }),
      ...files,
    }),
  );
  const record = await new DecisionRecords(folder.path).confirm('pick', signal);
  resources.move();
  return Object.assign(folder, { record });
}

const withoutOneQuery = (text: string) =>
  text.replace(/("queries": \[)\s*"[\da-f]{16}",/, '$1');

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
    {
      state: 'without one of the queries that it confirmed',
      damage: withoutOneQuery,
    },
    {
      state: 'without its digest',
      damage: (text: string) => text.replace('"digest"', '"digested"'),
    },
  ],
  ({ state, damage }) =>
    test(`confirm refuses while the record of its split, which only the disk holds, is ${state}, in one line, also under a changed declaration; the record stays and nothing is sent`, async (t) => {
      // Arrange
      await using folder = await confirmedRoot(t.signal);
      const { record } = folder;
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
        assert.equal(
          refused.stderr,
          `capricious: ${blocked('confirm:pick@test', ownKeyCut(record))}\n`,
        );
      }
      assert.equal(await readFile(path, 'utf8'), damaged);
      await assert.rejects(readdir(join(folder.path, 'provider')), {
        code: 'ENOENT',
      });
    }),
);

void test('a record that the user has no permission to read blocks its split and no other stage', async (t) => {
  // Arrange
  await using folder = await confirmedRoot(t.signal);
  const { record } = folder;
  await chmod(join(folder.path, record), 0);

  // Act
  const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
  const refused = await capricious('confirm', 'pick', '--root', folder.path);

  // Assert
  assert.equal(ran.exitCode, 0, ran.stderr);
  assert.equal(refused.exitCode, 1, refused.stdout);
  assert.equal(
    refused.stderr,
    `capricious: ${blocked('confirm:pick@test', ownKeyCut(record))}\n`,
  );
});

void test('a reflow of the bytes of a record keeps it whole', async (t) => {
  // Arrange
  await using folder = await confirmedRoot(t.signal);
  const { record } = folder;
  const path = join(folder.path, record);
  await writeFile(
    path,
    JSON.stringify(JSON.parse(await readFile(path, 'utf8'))),
  );

  // Act
  const result = await capricious('confirm', 'pick', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 3, result.stderr);
  assert.equal(result.lines[0], `confirm:pick@test: confirmed in ${record}`);
});

void test('plan names the confirm stage of a damaged record as blocked where it named the confirmation, and every other line stays', async (t) => {
  // Arrange
  await using folder = await confirmedRoot(t.signal);
  const before = await capricious('plan', '--root', folder.path);
  const { record } = folder;
  const path = join(folder.path, record);
  await writeFile(path, cut(await readFile(path, 'utf8')));

  // Act
  const after = await capricious('plan', '--root', folder.path);

  // Assert
  assert.equal(after.exitCode, 0, after.stderr);
  const confirmed = `confirm:pick@test: confirmed in ${record}`;
  assert.ok(before.lines.includes(confirmed), before.stdout);
  assert.equal(
    after.stdout,
    before.stdout.replace(
      confirmed,
      blocked('confirm:pick@test', ownKeyCut(record)),
    ),
  );
});

const lateSplit: Readonly<Record<string, string>> = {
  'src/collections/tiny.ts': tinyCollection(['dev', 'test', 'late']),
  'data/qrels/late.tsv': lateQrels,
};
const latePick = `import evaluation from '../evaluations/tiny-eval.ts';

export default {
  evaluation,
  selection: 'dev',
  confirm: {
    splits: ['late'],
    baseline: 'first',
    change: 'second',
    rule: { success: ['nDCG@10'], guardrails: [], secondaries: [] },
  },
  test: { resamples: 200, seed: 1 },
};
`;

void test('run, score and repro of the evaluation and confirm of a decision on another split work while a record is damaged', async (t) => {
  // Arrange
  await using folder = await confirmedRoot(t.signal, {
    ...lateSplit,
    'src/decisions/other-pick.ts': latePick,
  });
  const { record } = folder;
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
  assert.ok(
    every.lines.includes(blocked('confirm:pick@test', ownKeyCut(record))),
    every.stdout,
  );
  assert.equal(await readFile(path, 'utf8'), '');
});

const renamedSplit = (splits: readonly string[]) =>
  tinyCollection(splits).replace(
    'new BeirLayout({ split })',
    "new BeirLayout({ split: split === 'held' ? 'test' : split })",
  );

const sameDataElsewhere: Readonly<Record<string, string>> = {
  'src/collections/again.ts': renamedSplit(['dev', 'held']),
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
      split: 'test',
      collection: 'tiny',
      files: {
        'src/decisions/twin.ts': `import pick from './pick.ts';

export default { ...pick, test: { resamples: 200, seed: 7 } };
`,
      },
    },
    {
      twin: 'that gives the split another name in another collection file',
      stage: 'confirm:twin@held',
      split: 'held',
      collection: 'again',
      files: sameDataElsewhere,
    },
  ],
  ({ twin, stage, split, collection, files }) =>
    test(`a second decision ${twin} is blocked while the first one's record is damaged, runs nothing on the split and writes no record, and is refused as spent once that record is restored`, async (t) => {
      // Arrange
      await using folder = await confirmedRoot(t.signal, files);
      const { record } = folder;
      const path = join(folder.path, record);
      const whole = await readFile(path, 'utf8');
      await writeFile(path, '');

      // Act
      const plan = await capricious('plan', 'twin', '--root', folder.path);
      const refused = await capricious(
        'confirm',
        'twin',
        '--root',
        folder.path,
      );
      await writeFile(path, whole);
      const spent = await capricious('confirm', 'twin', '--root', folder.path);

      // Assert
      const line = blocked(stage, ownKeyCut(record, split, collection));
      assert.equal(plan.exitCode, 0, plan.stderr);
      assert.equal(plan.stdout, `${line}\n`);
      assert.equal(refused.exitCode, 1, refused.stdout);
      assert.equal(refused.stdout, '');
      assert.equal(refused.stderr, `capricious: ${line}\n`);
      assert.equal(spent.exitCode, 1, spent.stdout);
      assert.equal(
        spent.stderr,
        `capricious: ${spentIn(record, stage, `'${split}' of ${collection}`)}\n`,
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

void test('a decision whose damaged record nothing can restore is confirmed on a new held-out split, and the split that it gave up stays blocked for a decision that held it then and for one declared later', async (t) => {
  // Arrange
  await using folder = await confirmedRoot(t.signal, {
    ...lateSplit,
    'src/decisions/twin.ts': onTest(7),
  });
  const { record } = folder;
  const path = join(folder.path, record);
  await writeFile(path, '');
  await writeFile(join(folder.path, 'src/decisions/pick.ts'), latePick);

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
      `capricious: ${blocked(`confirm:${name}@test`, ownKeyCut(record))}\n`,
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
      at: 'output/decisions/twin',
    },
    {
      damaged: 'a file of the same name in another folder',
      at: 'fixtures/decisions/pick',
    },
  ],
  ({ damaged, at }) =>
    test(`a decision whose own record reads stays confirmed while ${damaged} is damaged, and the other decision on the split is refused by the whole record`, async (t) => {
      // Arrange
      await using folder = await confirmedRoot(t.signal, {
        'src/decisions/twin.ts': onTest(7),
      });
      const { record } = folder;
      const before = await capricious('confirm', 'pick', '--root', folder.path);
      await mkdir(join(folder.path, at), { recursive: true });
      const other = join(folder.path, at, `test.${recordKey(record)}.json`);
      await writeFile(other, '');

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
      assert.equal(
        twin.stderr,
        `capricious: ${spentIn(record, 'confirm:twin@test')}\n`,
      );
      assert.equal(await readFile(other, 'utf8'), '');
    }),
);

void test("confirm writes no record when another decision's record on the split is damaged while the systems run", async (t) => {
  // Arrange
  await using folder = await confirmedRoot(t.signal, {
    'src/decisions/twin.ts': onTest(7),
  });
  const twinRecord = folder.record.replace('/pick/', '/twin/');
  await rm(join(folder.path, 'output'), { recursive: true });
  await writeFile(
    join(folder.path, 'src/systems/second.ts'),
    `import { mkdirSync, writeFileSync } from 'node:fs';

export default async function damages() {
  return {
    unavailable: [],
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
  );

  // Act
  const result = await capricious('confirm', 'pick', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.ok(result.lines.includes('confirm:pick@test: running'), result.stdout);
  assert.equal(
    result.stderr,
    `capricious: The stage "confirm:pick@test" failed: ${ownKeyCut(twinRecord)}\n`,
  );
  assert.deepEqual(await readdir(join(folder.path, 'output/decisions')), [
    'twin',
  ]);
});

void test('confirm writes a committed record back over its cut file, byte for byte, and prints the record', async (t) => {
  // Arrange
  await using folder = await confirmedRoot(t.signal);
  const { record } = folder;
  const path = join(folder.path, record);
  const whole = await readFile(path, 'utf8');
  await git(folder.path, 'add', record);
  await git(folder.path, 'commit', '--quiet', '-m', 'confirm pick');
  const commit = (await git(folder.path, 'rev-parse', 'HEAD')).slice(0, 12);
  await writeFile(path, cut(whole));

  // Act
  const planned = await capricious('plan', 'pick', '--root', folder.path);
  const afterPlan = await readFile(path, 'utf8');
  const result = await capricious('confirm', 'pick', '--root', folder.path);

  // Assert
  const confirmed = `confirm:pick@test: confirmed at ${commit} (${record})`;
  assert.equal(planned.stdout, `${confirmed}\n`);
  assert.equal(afterPlan, cut(whole));
  assert.equal(result.exitCode, 3, result.stderr);
  assert.deepEqual(result.lines.slice(0, 3), [
    confirmed,
    `${relative(process.cwd(), path)}: restored`,
    'test: dont-ship, second against first',
  ]);
  assert.equal(await readFile(path, 'utf8'), whole);
});

void test(
  'confirm ends in one line and writes nothing over the file of a committed record that the user has no permission to read',
  { skip: process.platform === 'win32' || process.getuid?.() === 0 },
  async (t) => {
    // Arrange
    await using folder = await confirmedRoot(t.signal, ignoresPackages);
    const { record } = folder;
    const commit = (await commitAll(folder.path)).slice(0, 12);
    const path = join(folder.path, record);
    const whole = await readFile(path, 'utf8');
    await chmod(path, 0);
    const before = await lstat(path);

    // Act
    const result = await capricious('confirm', 'pick', '--root', folder.path);

    // Assert
    assert.equal(result.exitCode, 1, result.stdout);
    assert.equal(
      result.stderr,
      `capricious: ${record}: this split's record cannot be read, as you have no permission to read it: give yourself the permission, or move it away\n`,
    );
    assert.equal(
      result.stdout,
      `confirm:pick@test: confirmed at ${commit} (${record})\n`,
    );
    const after = await lstat(path);
    assert.deepEqual([after.ino, after.mode], [before.ino, before.mode]);
    await chmod(path, 0o600);
    assert.equal(await readFile(path, 'utf8'), whole);
  },
);

void test('a record that was committed cut short and is repaired on disk is the confirmation of its split', async (t) => {
  // Arrange
  await using folder = await confirmedRoot(t.signal);
  const { record } = folder;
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

// The root after pick confirmed test, the record was cut, and test and pick
// were taken out of the declarations. Two decisions hold out late.
async function unknownRoot(signal: AbortSignal) {
  await using resources = new AsyncDisposableStack();
  const folder = resources.use(await confirmedRoot(signal, lateSplit));
  const { record } = folder;
  const whole = await readFile(join(folder.path, record), 'utf8');
  await writeFile(join(folder.path, record), '');
  await rm(join(folder.path, 'src/decisions/pick.ts'));
  await writeFile(
    join(folder.path, 'src/collections/tiny.ts'),
    tinyCollection(['dev', 'late']),
  );
  for (const [name, seed] of [
    ['later', 1],
    ['other', 2],
  ] as const)
    await writeFile(
      join(folder.path, `src/decisions/${name}.ts`),
      latePick.replace('seed: 1', `seed: ${seed}`),
    );
  resources.move();
  return { folder, record, whole };
}

function accepting(...lost: readonly string[]): string {
  return latePick.replace(
    "splits: ['late'],",
    `splits: ['late'],\n    lost: ${JSON.stringify(lost)},`,
  );
}

void test('a cut record of data that no declared split has blocks each open confirm, and plan, run and score go on', async (t) => {
  // Arrange
  const { folder: opened, record } = await unknownRoot(t.signal);
  await using folder = opened;

  // Act
  const planned = await capricious('plan', '--root', folder.path);
  const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
  const scored = await capricious('score', 'tiny-eval', '--root', folder.path);
  const later = await capricious('confirm', 'later', '--root', folder.path);
  const other = await capricious('confirm', 'other', '--root', folder.path);

  // Assert
  assert.equal(planned.exitCode, 0, planned.stderr);
  assert.equal(ran.exitCode, 0, ran.stderr);
  assert.equal(scored.exitCode, 0, scored.stderr);
  for (const [name, refused] of Object.entries({ later, other })) {
    const line = blocked(`confirm:${name}@late`, unknownKeyCut(record));
    assert.ok(planned.lines.includes(line), planned.stdout);
    assert.equal(refused.exitCode, 1, refused.stdout);
    assert.equal(refused.stdout, '');
    assert.equal(refused.stderr, `capricious: ${line}\n`);
  }
});

void test.each(
  [
    {
      way: 'the file is restored',
      lift: (folder: string, record: string, whole: string) =>
        writeFile(join(folder, record), whole),
    },
    {
      way: 'the data that it confirmed is declared again',
      lift: (folder: string) =>
        writeFile(
          join(folder, 'src/collections/tiny.ts'),
          tinyCollection(['dev', 'test', 'late']),
        ),
    },
    {
      way: 'the decision names its key in lost',
      lift: (folder: string, record: string) =>
        writeFile(
          join(folder, 'src/decisions/later.ts'),
          accepting(recordKey(record)),
        ),
    },
  ],
  ({ way, lift }) =>
    test(`a confirm that a cut record of unknown data blocked decides once ${way}`, async (t) => {
      // Arrange
      const { folder: opened, record, whole } = await unknownRoot(t.signal);
      await using folder = opened;
      const before = await capricious(
        'confirm',
        'later',
        '--root',
        folder.path,
      );
      await lift(folder.path, record, whole);

      // Act
      const after = await capricious('confirm', 'later', '--root', folder.path);

      // Assert
      assert.equal(before.exitCode, 1, before.stdout);
      assert.equal(after.exitCode, 3, after.stderr);
      assert.ok(
        after.lines.includes('late: dont-ship, second against first'),
        after.stdout,
      );
    }),
);

void test('the record of a decision that names a key in lost keeps the list, confirm prints it, the confirmation stands without it, and the other decision stays blocked', async (t) => {
  // Arrange
  const { folder: opened, record } = await unknownRoot(t.signal);
  await using folder = opened;
  const later = join(folder.path, 'src/decisions/later.ts');
  const key = recordKey(record);
  await writeFile(later, accepting(key));

  // Act
  const confirmed = await capricious('confirm', 'later', '--root', folder.path);
  await writeFile(later, latePick);
  const again = await capricious('confirm', 'later', '--root', folder.path);
  const other = await capricious('confirm', 'other', '--root', folder.path);

  // Assert
  assert.equal(confirmed.exitCode, 3, confirmed.stderr);
  const line = `  accepted as lost: ${key}`;
  assert.ok(confirmed.lines.includes(line), confirmed.stdout);
  const written = await new DecisionRecords(folder.path).only('later');
  assert.deepEqual(
    z
      .object({ confirmation: z.object({ lost: z.array(z.string()) }) })
      .parse(JSON.parse(await readFile(join(folder.path, written), 'utf8')))
      .confirmation.lost,
    [key],
  );
  assert.equal(again.exitCode, 3, again.stderr);
  assert.equal(again.lines[0], `confirm:later@late: confirmed in ${written}`);
  assert.ok(again.lines.includes(line), again.stdout);
  assert.equal(other.exitCode, 1, other.stdout);
  assert.equal(
    other.stderr,
    `capricious: ${blocked('confirm:other@late', unknownKeyCut(record))}\n`,
  );
});

void test('a key in lost lifts the block of its own record only: another cut record still blocks, and a key that no record has lifts nothing', async (t) => {
  // Arrange
  const { folder: opened, record } = await unknownRoot(t.signal);
  await using folder = opened;
  const second = 'output/decisions/pick/old.0123456789abcdef.json';
  await writeFile(join(folder.path, second), '');
  const later = join(folder.path, 'src/decisions/later.ts');

  // Act
  await writeFile(later, accepting(recordKey(record)));
  const one = await capricious('confirm', 'later', '--root', folder.path);
  await writeFile(later, accepting(recordKey(second), 'ffffffffffffffff'));
  const wrong = await capricious('confirm', 'later', '--root', folder.path);
  await writeFile(later, accepting(recordKey(second), recordKey(record)));
  const both = await capricious('confirm', 'later', '--root', folder.path);

  // Assert
  assert.equal(one.exitCode, 1, one.stdout);
  assert.equal(
    one.stderr,
    `capricious: ${blocked('confirm:later@late', unknownKeyCut(second))}\n`,
  );
  assert.equal(wrong.exitCode, 1, wrong.stdout);
  assert.equal(
    wrong.stderr,
    `capricious: ${blocked('confirm:later@late', unknownKeyCut(record))}\n`,
  );
  assert.equal(both.exitCode, 3, both.stderr);
});

void test('lost unspends no split that is known to be spent, by a cut record of declared data or by a whole one', async (t) => {
  // Arrange
  await using folder = await confirmedRoot(t.signal);
  const { record } = folder;
  const path = join(folder.path, record);
  const whole = await readFile(path, 'utf8');
  await declareOnTest(folder.path, 'pick', [recordKey(record)]);

  // Act
  const byWhole = await capricious('confirm', 'pick', '--root', folder.path);
  await writeFile(path, cut(whole));
  const byCut = await capricious('confirm', 'pick', '--root', folder.path);

  // Assert
  assert.equal(byWhole.exitCode, 1, byWhole.stdout);
  assert.equal(
    byWhole.stderr,
    `capricious: ${spentIn(record, 'confirm:pick@test')}\n`,
  );
  assert.equal(byCut.exitCode, 1, byCut.stdout);
  assert.equal(
    byCut.stderr,
    `capricious: ${blocked('confirm:pick@test', ownKeyCut(record))}\n`,
  );
});

void test('a decision whose lost names a string that is no key does not load, and the problem says what a key is', async () => {
  // Arrange
  await using folder = await root({
    'src/judges/judge.ts': fakeJudge({ batches: [] }),
    'src/decisions/pick.ts': accepting('test').replace(
      "splits: ['late']",
      "splits: ['test']",
    ),
  });

  // Act
  const result = await capricious('list', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.ok(
    result.stderr
      .split('\n')
      .includes(
        "- confirm.lost.0: is not the key in a record's name, 16 hex digits: <split>.<key>.json",
      ),
    result.stderr,
  );
});

void test('the limit of one copy: when a record is cut and its data is declared nowhere, other data that shares its queries is blocked, and lost lets it confirm them a second time', async (t) => {
  // Arrange
  await using folder = await confirmedRoot(t.signal);
  const { record } = folder;
  await writeFile(join(folder.path, record), '');
  // A new document makes other data of the same queries.
  const corpus = join(folder.path, 'data/corpus.jsonl');
  await writeFile(
    corpus,
    `${await readFile(corpus, 'utf8')}{"_id":"d4","title":"","text":"fig jam"}\n`,
  );
  await rm(join(folder.path, 'src/decisions/pick.ts'));
  await declareOnTest(folder.path, 'twin');

  // Act
  const refused = await capricious('confirm', 'twin', '--root', folder.path);
  await declareOnTest(folder.path, 'twin', [recordKey(record)]);
  const second = await capricious('confirm', 'twin', '--root', folder.path);

  // Assert
  assert.equal(refused.exitCode, 1, refused.stdout);
  assert.equal(
    refused.stderr,
    `capricious: ${blocked('confirm:twin@test', unknownKeyCut(record))}\n`,
  );
  assert.equal(second.exitCode, 3, second.stderr);
});

void test('a shallow clone blocks an open confirm, names git fetch --unshallow, and goes on with plan and run; with its history it refuses the spent split', async (t) => {
  // Arrange
  await using folder = await confirmedRoot(t.signal, ignoresPackages);
  const { record } = folder;
  const confirmedAt = await commitAll(folder.path);
  await rm(join(folder.path, 'output/decisions'), { recursive: true });
  await declareOnTest(folder.path, 'twin');
  await commitAll(folder.path);
  const clone = join(folder.path, 'clone');
  await git(
    folder.path,
    'clone',
    '--quiet',
    '--depth=1',
    pathToFileURL(folder.path).href,
    clone,
  );

  // Act
  const planned = await capricious('plan', 'twin', '--root', clone);
  const ran = await capricious('run', 'tiny-eval', '--root', clone);
  const shallow = await capricious('confirm', 'twin', '--root', clone);
  await git(clone, 'fetch', '--quiet', '--unshallow');
  const deep = await capricious('confirm', 'twin', '--root', clone);

  // Assert
  const line = blocked(
    'confirm:twin@test',
    'the repository is a shallow clone, whose history can lack the record of a spent split; git fetch --unshallow brings it',
  );
  assert.equal(planned.exitCode, 0, planned.stderr);
  assert.equal(planned.stdout, `${line}\n`);
  assert.equal(ran.exitCode, 0, ran.stderr);
  assert.equal(shallow.exitCode, 1, shallow.stdout);
  assert.equal(shallow.stderr, `capricious: ${line}\n`);
  assert.equal(deep.exitCode, 1, deep.stdout);
  assert.equal(
    deep.stderr,
    `capricious: confirm:twin@test: blocked (manual): split 'test' of tiny is spent: decision pick confirmed tiny@test at ${confirmedAt.slice(0, 12)}; replace it in confirm.splits with a new held-out split\n`,
  );
  assert.equal(recordKey(record).length, 16);
});

void test('a shallow clone that has the record of a confirmed split prints it', async (t) => {
  // Arrange
  await using folder = await confirmedRoot(t.signal, ignoresPackages);
  await commitAll(folder.path);
  await writeFile(join(folder.path, 'note'), 'later\n');
  await commitAll(folder.path);
  const clone = join(folder.path, 'clone');
  await git(
    folder.path,
    'clone',
    '--quiet',
    '--depth=1',
    pathToFileURL(folder.path).href,
    clone,
  );

  // Act
  const result = await capricious('confirm', 'pick', '--root', clone);

  // Assert
  assert.equal(result.exitCode, 3, result.stderr);
  assert.ok(
    result.lines.includes('test: dont-ship, second against first'),
    result.stdout,
  );
});

const ignoresPackages = { '.gitignore': '/node_modules\n' };

async function declareOnTest(
  folder: string,
  decision: string,
  lost: readonly string[] = [],
) {
  await writeFile(
    join(folder, `src/decisions/${decision}.ts`),
    `import evaluation from '../evaluations/tiny-eval.ts';

export default {
  evaluation,
  selection: 'dev',
  confirm: {
    splits: ['test'],
    baseline: 'first',
    change: 'second',
    rule: { success: ['nDCG@10'], guardrails: [], secondaries: [] },${lost.length === 0 ? '' : `\n    lost: ${JSON.stringify(lost)},`}
  },
  test: { resamples: 200, seed: 7 },
};
`,
  );
}

async function commitAll(folder: string): Promise<string> {
  await git(folder, 'add', '--all');
  await git(folder, 'commit', '--quiet', '--message', 'state');
  return (await git(folder, 'rev-parse', 'HEAD')).trim();
}

// Under the root, whose node_modules its declarations then find.
async function freshClone(folder: string): Promise<string> {
  const clone = join(folder, 'clone');
  await git(folder, 'clone', '--quiet', folder, clone);
  return clone;
}

type SpentScene = {
  readonly scene: string;
  readonly files?: Readonly<Record<string, string>>;
  // Changes the root that confirmed pick, whose record is at the path; gives
  // the stage of the second confirmation and why it is refused.
  readonly change: (
    folder: string,
    path: string,
    signal: AbortSignal,
  ) => Promise<{
    readonly decision: string;
    readonly refusal: string;
  }>;
};

const spentScenes: readonly SpentScene[] = [
  {
    scene:
      'a merge commit itself added its whole record and a later one deleted it',
    change: async (folder, path) => {
      const file = join(folder, path);
      const whole = await readFile(file, 'utf8');
      await rm(join(folder, 'output'), { recursive: true });
      await commitAll(folder);
      const main = (await git(folder, 'branch', '--show-current')).trim();
      await git(folder, 'switch', '--quiet', '--create', 'other');
      await writeFile(join(folder, 'other-note'), 'other\n');
      await commitAll(folder);
      await git(folder, 'switch', '--quiet', main);
      await writeFile(join(folder, 'note'), 'main\n');
      await commitAll(folder);
      await git(folder, 'merge', '--quiet', '--no-commit', 'other');
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, whole);
      const commit = await commitAll(folder);
      await git(folder, 'rm', '--quiet', path);
      await commitAll(folder);
      await declareOnTest(folder, 'pick');
      return {
        decision: 'pick',
        refusal: `confirm:pick@test: blocked (manual): split 'test' of tiny is spent: decision pick confirmed tiny@test at ${commit.slice(0, 12)}; replace it in confirm.splits with a new held-out split`,
      };
    },
  },
  {
    scene:
      'its record is cut and other declared data shares its queries (#10928)',
    files: {
      'data2/corpus.jsonl':
        '{"_id":"d1","title":"","text":"apple pie"}\n{"_id":"d2","title":"","text":"banana bread"}\n',
      'data2/queries.jsonl':
        '{"_id":"q1","text":"apple"}\n{"_id":"q2","text":"banana"}\n',
      'data2/qrels/dev.tsv': 'query-id\tcorpus-id\tscore\nq1\td1\t1\n',
      'data2/qrels/test.tsv': 'query-id\tcorpus-id\tscore\nq2\td2\t1\n',
      'src/collections/wide.ts': tinyCollection(['dev', 'test']).replace(
        '../../data',
        '../../data2',
      ),
      'src/evaluations/wide-eval.ts': `import wide from '../collections/wide.ts';
import evaluation from './tiny-eval.ts';

export default { ...evaluation, collection: wide };
`,
      'src/decisions/wide-pick.ts': `import evaluation from '../evaluations/wide-eval.ts';
import pick from './pick.ts';

export default { ...pick, evaluation };
`,
    },
    change: async (folder, path) => {
      await writeFile(join(folder, path), '');
      return {
        decision: 'wide-pick',
        refusal: `The stage "confirm:wide-pick@test" failed: ${unread(path)} its key is that of the declared split 'test', which shares queries with split 'test' of wide, so both are spent: ${spentWays}`,
      };
    },
  },
  {
    scene: 'its record is cut and its decision is renamed (#10928)',
    change: async (folder, path) => {
      await writeFile(join(folder, path), '');
      await rm(join(folder, 'src/decisions/pick.ts'));
      await declareOnTest(folder, 'chosen');
      return {
        decision: 'chosen',
        refusal: blocked('confirm:chosen@test', ownKeyCut(path)),
      };
    },
  },
  {
    scene: 'its record is cut and the split has another name (#10928)',
    change: async (folder, path) => {
      await writeFile(join(folder, path), '');
      await writeFile(
        join(folder, 'src/collections/tiny.ts'),
        renamedSplit(['dev', 'held']),
      );
      const decision = join(folder, 'src/decisions/pick.ts');
      await writeFile(
        decision,
        (await readFile(decision, 'utf8')).replace("['test']", "['held']"),
      );
      return {
        decision: 'pick',
        refusal: blocked('confirm:pick@held', ownKeyCut(path, 'held')),
      };
    },
  },
  {
    scene: 'only a commit holds its record, which was cut before it (#10843)',
    change: async (folder, path) => {
      const file = join(folder, path);
      await writeFile(file, cut(await readFile(file, 'utf8')));
      const commit = await commitAll(folder);
      await rm(join(folder, 'output/decisions'), { recursive: true });
      await declareOnTest(folder, 'pick');
      return {
        decision: 'pick',
        refusal: blocked('confirm:pick@test', ownKeyCut(`${commit}:${path}`)),
      };
    },
  },
  {
    scene: 'its record is cut in an outDir under node_modules (#10951)',
    change: async (folder, _, signal) => {
      const outDir = 'sub/node_modules/out';
      await rm(join(folder, 'output'), { recursive: true });
      await writeFile(
        join(folder, 'capricious.config.ts'),
        `export default { outDir: '${outDir}' };\n`,
      );
      const records = new DecisionRecords(folder, outDir);
      const path = await records.confirm('pick', signal);
      await writeFile(join(folder, path), '');
      await declareOnTest(folder, 'twin');
      return {
        decision: 'twin',
        refusal: blocked('confirm:twin@test', ownKeyCut(path)),
      };
    },
  },
  {
    scene: 'a merge left its whole record out (#10952)',
    change: async (folder, path) => {
      const file = join(folder, path);
      const whole = await readFile(file, 'utf8');
      await rm(join(folder, 'output'), { recursive: true });
      await commitAll(folder);
      await git(folder, 'branch', 'other');
      await writeFile(join(folder, 'note'), 'main\n');
      await commitAll(folder);
      const main = (await git(folder, 'branch', '--show-current')).trim();
      await git(folder, 'switch', '--quiet', 'other');
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, whole);
      const commit = await commitAll(folder);
      await git(folder, 'switch', '--quiet', main);
      await git(folder, 'merge', '--quiet', '--no-commit', 'other');
      await git(folder, 'rm', '--quiet', '--force', path);
      await commitAll(folder);
      await git(folder, 'branch', '--delete', '--force', 'other');
      await declareOnTest(folder, 'pick');
      return {
        decision: 'pick',
        refusal: `confirm:pick@test: blocked (manual): split 'test' of tiny is spent: decision pick confirmed tiny@test at ${commit.slice(0, 12)}; replace it in confirm.splits with a new held-out split`,
      };
    },
  },
];

void test.each(
  spentScenes.flatMap((scene) => [
    { ...scene, clone: 'the clone that confirmed it', open: undefined },
    { ...scene, clone: 'a fresh clone', open: freshClone },
  ]),
  ({ scene, files = {}, change, clone, open }) =>
    test(`a held-out split is not confirmed a second time in ${clone} when ${scene}`, async (t) => {
      // Arrange
      await using folder = await confirmedRoot(t.signal, {
        ...ignoresPackages,
        ...files,
      });
      const { decision, refusal } = await change(
        folder.path,
        folder.record,
        t.signal,
      );
      if (open !== undefined) await commitAll(folder.path);
      const opened = (await open?.(folder.path)) ?? folder.path;

      // Act
      const result = await capricious('confirm', decision, '--root', opened);

      // Assert
      assert.equal(result.exitCode, 1, result.stdout);
      assert.equal(result.stderr, `capricious: ${refusal}\n`);
    }),
);

void test.each(
  [
    {
      state: 'whole',
      damage: (text: string) => text,
      refusal: (path: string) =>
        `confirm:twin@test: blocked (manual): split 'test' of tiny is spent: decision pick confirmed tiny@test in ${path}; replace it in confirm.splits with a new held-out split`,
    },
    {
      state: 'cut',
      damage: cut,
      refusal: (path: string) => blocked('confirm:twin@test', ownKeyCut(path)),
    },
  ].flatMap((each) => [
    { ...each, clone: 'the clone that confirmed it', open: undefined },
    { ...each, clone: 'a fresh clone', open: freshClone },
  ]),
  ({ state, damage, refusal, clone, open }) =>
    test(`a second decision is refused in ${clone} when the outDir links out of the repository and the record there is ${state} (#10951)`, async (t) => {
      // Arrange
      await using store = await new TemporaryFiles().directory(
        'capricious-store-',
      );
      await using folder = await root({
        ...ignoresPackages,
        'src/judges/judge.ts': fakeJudge({ batches: [[0, 3]] }),
      });
      await symlink(store.path, join(folder.path, 'output'));
      const records = new DecisionRecords(folder.path);
      const path = await records.confirm('pick', t.signal);
      const file = join(folder.path, path);
      await writeFile(file, damage(await readFile(file, 'utf8')));
      await declareOnTest(folder.path, 'twin');
      if (open !== undefined) await commitAll(folder.path);
      const opened = (await open?.(folder.path)) ?? folder.path;

      // Act
      const result = await capricious('confirm', 'twin', '--root', opened);

      // Assert
      assert.equal(result.exitCode, 1, result.stdout);
      assert.equal(result.stderr, `capricious: ${refusal(path)}\n`);
    }),
);

void test('a cut record that no commit holds, under another outDir of the repository, blocks the split that has its key', async (t) => {
  // Arrange
  await using folder = await confirmedRoot(t.signal);
  const { record } = folder;
  const path = join(folder.path, record);
  await writeFile(path, cut(await readFile(path, 'utf8')));
  await writeFile(
    join(folder.path, 'capricious.config.ts'),
    "export default { outDir: 'out2' };\n",
  );

  // Act
  const planned = await capricious('plan', 'pick', '--root', folder.path);
  const result = await capricious('confirm', 'pick', '--root', folder.path);

  // Assert
  const line = blocked('confirm:pick@test', ownKeyCut(record));
  assert.equal(planned.exitCode, 0, planned.stderr);
  assert.equal(planned.stdout, `${line}\n`);
  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(result.stderr, `capricious: ${line}\n`);
});

void test.each(
  [
    {
      place: 'in a node_modules folder',
      hide: async (folder: string) => {
        await mkdir(join(folder, 'other/node_modules'));
        await rename(
          join(folder, 'other/output'),
          join(folder, 'other/node_modules/output'),
        );
      },
    },
    {
      place: 'behind a link',
      hide: async (folder: string, store: string) => {
        await rename(join(folder, 'other/output'), join(store, 'output'));
        await symlink(join(store, 'output'), join(folder, 'other/output'));
      },
    },
  ],
  ({ place, hide }) =>
    test(`a record that no commit holds, under another root of the repository, refuses the split, and ${place} there it is not seen: the split is confirmed a second time (#10951)`, async (t) => {
      // Arrange
      await using store = await new TemporaryFiles().directory(
        'capricious-store-',
      );
      await using folder = await confirmedRoot(t.signal);
      const { record } = folder;
      await mkdir(join(folder.path, 'other/output'), { recursive: true });
      await rename(
        join(folder.path, 'output/decisions'),
        join(folder.path, 'other/output/decisions'),
      );
      await declareOnTest(folder.path, 'twin');

      // Act
      const seen = await capricious('confirm', 'twin', '--root', folder.path);
      await hide(folder.path, store.path);
      const hidden = await capricious('confirm', 'twin', '--root', folder.path);

      // Assert
      assert.equal(seen.exitCode, 1, seen.stdout);
      assert.equal(
        seen.stderr,
        `capricious: ${spentIn(`other/${record}`, 'confirm:twin@test')}\n`,
      );
      assert.equal(hidden.exitCode, 3, hidden.stderr);
    }),
);

void test('files of other tools in decisions folders, with no permission to read them, not JSON, or with the name that a record had with no key, change no command (#10953)', async () => {
  // Arrange
  const foreign = [
    'docs/decisions/0001/meta.json',
    'other/output/decisions/pick/test.json',
    'output/decisions/board/test.json',
    'output/decisions/pick/notes.json',
    'output/decisions/pick/test.json',
  ];
  await using folder = await root({
    'src/judges/judge.ts': fakeJudge({ batches: [[0, 3]] }),
    ...Object.fromEntries(foreign.map((path) => [path, '// a comment\n'])),
  });
  for (const path of foreign) await chmod(join(folder.path, path), 0);

  // Act
  const planned = await capricious('plan', '--root', folder.path);
  const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
  const confirmed = await capricious('confirm', 'pick', '--root', folder.path);

  // Assert
  assert.equal(planned.exitCode, 0, planned.stderr);
  assert.ok(!planned.stdout.includes('blocked'), planned.stdout);
  assert.equal(ran.exitCode, 0, ran.stderr);
  assert.equal(confirmed.exitCode, 3, confirmed.stderr);
});
// The read of its split test throws the error while a file unread is in the
// root. The marker is no file of a stage.
const unreadTest = (error: string) =>
  tinyCollection(['dev', 'test'])
    .replace(
      "import { fileURLToPath } from 'node:url';",
      "import { existsSync } from 'node:fs';\nimport { fileURLToPath } from 'node:url';",
    )
    .replace(
      "import { BeirLayout } from '@capricious/collections';",
      "import { BeirLayout } from '@capricious/collections';\nimport { ErrorScope } from '@zukhruf/errors';",
    )
    .replace(
      'export default',
      `class BadRowError extends Error {
  name = 'BadRowError';
  static {
    new ErrorScope('@example/host').brandOperational(this, 'BadRowError');
  }
  constructor() {
    super('a bad row');
  }
}

export default`,
    )
    .replace(
      '(split) => new BeirLayout({ split }),',
      `(split) => {
    const layout = new BeirLayout({ split });
    if (split === 'test' && existsSync(new URL('../../unread', import.meta.url)))
      layout.read = async () => {
        throw ${error};
      };
    return layout;
  },`,
    );
const otherTestQrels = lateQrels;
const notLoaded = (record: string) =>
  `${record}: confirmed other data for this declaration, and whether that data shares a query with split 'test' of tiny is unknown, as the split does not load: a bad row`;

void test.each(
  [
    {
      state: 'whose data changed after its confirmation',
      open: async (folder: string) => {
        const qrels = join(folder, 'data/qrels/test.tsv');
        await writeFile(qrels, `${await readFile(qrels, 'utf8')}q3\td3\t1\n`);
        return folder;
      },
    },
    {
      state:
        'of another root of the repository, which has the same names over other data',
      open: async (folder: string) => {
        const other = join(folder, 'other');
        for (const each of ['src', 'data', 'fake-batches.ts', 'package.json'])
          await cp(join(folder, each), join(other, each), { recursive: true });
        await writeFile(join(other, 'data/qrels/test.tsv'), otherTestQrels);
        return other;
      },
    },
  ],
  ({ state, open }) =>
    test(`a held-out split ${state} and that does not load blocks its confirm stage only, and plan --check does not load it and names the stage as not checked`, async (t) => {
      // Arrange
      await using folder = await confirmedRoot(t.signal, {
        ...ignoresPackages,
        'src/collections/tiny.ts': unreadTest('new BadRowError()'),
      });
      const at = await commitAll(folder.path);
      const { record } = folder;
      const opened = await open(folder.path);
      const fresh = await capricious('repro', '--root', opened);
      assert.equal(fresh.exitCode, 0, fresh.stderr);
      await writeFile(join(opened, 'unread'), '');

      // Act
      const checked = await capricious('plan', '--check', '--root', opened);
      const named = await capricious(
        'plan',
        'pick',
        '--check',
        '--root',
        opened,
      );
      const planned = await capricious('plan', 'pick', '--root', opened);
      const pruned = await capricious('prune', '--dry-run', '--root', opened);
      await rm(join(opened, 'output/runs/tiny/dev'), { recursive: true });
      const ran = await capricious('run', 'tiny-eval', '--root', opened);
      const refused = await capricious('confirm', 'pick', '--root', opened);

      // Assert
      const line = blocked('confirm:pick@test', notLoaded(`${at}:${record}`));
      assert.equal(checked.exitCode, 0, checked.stderr);
      assert.equal(
        checked.lines.at(-2),
        'manual stages not checked: judge-check:tiny@dev/judge, confirm:pick@test',
      );
      assert.ok(!checked.stdout.includes('blocked'), checked.stdout);
      assert.equal(named.exitCode, 0, named.stderr);
      assert.equal(
        named.stdout,
        'manual stages not checked: confirm:pick@test\n',
      );
      assert.equal(planned.exitCode, 0, planned.stderr);
      assert.equal(planned.stdout, `${line}\n`);
      assert.equal(pruned.exitCode, 0, pruned.stderr);
      assert.equal(ran.exitCode, 0, ran.stderr);
      assert.ok(ran.lines.includes('run:tiny@dev/first: done'), ran.stdout);
      assert.equal(refused.exitCode, 1, refused.stdout);
      assert.equal(refused.stderr, `capricious: ${line}\n`);
    }),
);

void test('a held-out split that does not load, after another decision confirmed other data of it, is blocked and not open', async (t) => {
  // Arrange
  await using folder = await confirmedRoot(t.signal, {
    'src/collections/tiny.ts': unreadTest('new BadRowError()'),
    'src/decisions/twin.ts': onTest(7),
  });
  const qrels = join(folder.path, 'data/qrels/test.tsv');
  await writeFile(qrels, `${await readFile(qrels, 'utf8')}q3\td3\t1\n`);
  await writeFile(join(folder.path, 'unread'), '');

  // Act
  const planned = await capricious('plan', 'twin', '--root', folder.path);
  const refused = await capricious('confirm', 'twin', '--root', folder.path);

  // Assert
  const line = blocked(
    'confirm:twin@test',
    `${folder.record}: confirmed other data for another decision, and whether that data shares a query with split 'test' of tiny is unknown, as the split does not load: a bad row`,
  );
  assert.equal(planned.exitCode, 0, planned.stderr);
  assert.equal(planned.stdout, `${line}\n`);
  assert.equal(refused.exitCode, 1, refused.stdout);
  assert.equal(refused.stderr, `capricious: ${line}\n`);
});

void test('a held-out split whose data changed after its confirmation and whose read fails with no network stops plan and confirm with the error and its stack, writes no record, and plan --check does not read it', async (t) => {
  // Arrange
  await using folder = await confirmedRoot(t.signal, {
    'src/collections/tiny.ts': unreadTest("new TypeError('fetch failed')"),
  });
  const qrels = join(folder.path, 'data/qrels/test.tsv');
  await writeFile(qrels, `${await readFile(qrels, 'utf8')}q3\td3\t1\n`);
  const fresh = await capricious('repro', '--root', folder.path);
  assert.equal(fresh.exitCode, 0, fresh.stderr);
  await writeFile(join(folder.path, 'unread'), '');

  // Act
  const checked = await capricious('plan', '--check', '--root', folder.path);
  const planned = await capricious('plan', 'pick', '--root', folder.path);
  const refused = await capricious('confirm', 'pick', '--root', folder.path);

  // Assert
  assert.equal(checked.exitCode, 0, checked.stderr);
  for (const { exitCode, stderr } of [planned, refused]) {
    assert.equal(exitCode, 1, stderr);
    assert.match(stderr, /^TypeError: fetch failed\n\s+at /);
  }
  assert.equal(
    await new DecisionRecords(folder.path).only('pick'),
    folder.record,
  );
});

void test('plan --check says nothing of the batch of a held-out judge whose split it does not load, and plan, which loads it, gives the batch to its stage', async () => {
  // Arrange
  await using folder = await root({
    'src/judges/judge.ts': fakeJudge({ batches: [[0, 3]], killedAfter: 1 }),
  });
  const first = await capricious('confirm', 'pick', '--root', folder.path);
  assert.equal(first.exitCode, 3, first.stderr);
  await writeFile(join(folder.path, 'data/qrels/test.tsv'), otherTestQrels);
  await killedJudge('tiny-eval', folder.path);

  // Act
  const checked = await capricious('plan', '--check', '--root', folder.path);
  const planned = await capricious('plan', '--root', folder.path);

  // Assert
  for (const { stdout } of [checked, planned])
    assert.ok(!stdout.includes('undeclared'), stdout);
  assert.match(
    checked.stdout,
    /^manual stages not checked: .*confirm:pick@test$/m,
  );
  assert.match(
    planned.stdout,
    /^judge:tiny@test\/judge: .*1 pair in a batch that runs already/m,
  );
});

const splitKeyInName = /\.[\da-f]{16}\.json$/;

void test.each(
  [
    {
      name: 'the key of another declared split',
      keyOf: async (folder: string, signal: AbortSignal) => {
        await writeFile(join(folder, 'src/decisions/later.ts'), latePick);
        const key = recordKey(
          await new DecisionRecords(folder).confirm('later', signal),
        );
        await rm(join(folder, 'output/decisions/later'), { recursive: true });
        return key;
      },
    },
    {
      name: 'a key that no declared split has',
      keyOf: async () => '0123456789abcdef',
    },
  ],
  ({ name, keyOf }) =>
    test(`a whole record renamed to ${name} is still the confirmation of the data it holds: plan prints it, and a second decision is refused as spent`, async (t) => {
      // Arrange
      await using folder = await confirmedRoot(t.signal, {
        ...lateSplit,
        'src/decisions/twin.ts': onTest(7),
      });
      const { record } = folder;
      const renamed = record.replace(
        splitKeyInName,
        `.${await keyOf(folder.path, t.signal)}.json`,
      );
      await rename(join(folder.path, record), join(folder.path, renamed));

      // Act
      const planned = await capricious('plan', 'pick', '--root', folder.path);
      const twin = await capricious('confirm', 'twin', '--root', folder.path);

      // Assert
      assert.equal(planned.exitCode, 0, planned.stderr);
      assert.equal(
        planned.stdout,
        `confirm:pick@test: confirmed in ${renamed}\n`,
      );
      assert.equal(twin.exitCode, 1, twin.stdout);
      assert.equal(
        twin.stderr,
        `capricious: ${spentIn(renamed, 'confirm:twin@test')}\n`,
      );
    }),
);

void test('confirm writes over no whole record: one of other data at the path of its own record stops it, and the file stays', async (t) => {
  // Arrange
  await using folder = await confirmedRoot(t.signal);
  const { record: earlier } = folder;
  await writeFile(join(folder.path, 'data/qrels/test.tsv'), otherTestQrels);
  const kept = join(folder.path, 'kept.json');
  await rename(join(folder.path, earlier), kept);
  const record = await new DecisionRecords(folder.path).confirm(
    'pick',
    t.signal,
  );
  await rename(kept, join(folder.path, record));
  const whole = await readFile(join(folder.path, record), 'utf8');

  // Act
  const result = await capricious('confirm', 'pick', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(
    result.stderr.split('\n').at(-2),
    `capricious: The stage "confirm:pick@test" failed: ${record}: holds the record of other data at the path of this split's record: rename it to ${basename(earlier)}`,
  );
  assert.equal(await readFile(join(folder.path, record), 'utf8'), whole);
});

void test("confirm refuses in one line while a folder is at the path of its split's record, writes nothing, and works after the folder is moved away", async (t) => {
  // Arrange
  await using folder = await confirmedRoot(t.signal);
  const { record } = folder;
  await rm(join(folder.path, record));
  await mkdir(join(folder.path, record));

  // Act
  const refused = await capricious('confirm', 'pick', '--root', folder.path);
  const entries = await readdir(join(folder.path, 'output/decisions'), {
    recursive: true,
  });
  await rename(join(folder.path, record), join(folder.path, 'moved'));
  const confirmed = await capricious('confirm', 'pick', '--root', folder.path);

  // Assert
  assert.equal(refused.exitCode, 1, refused.stdout);
  assert.equal(
    refused.stderr,
    `capricious: ${blocked('confirm:pick@test', ownKeyCut(record))}\n`,
  );
  assert.deepEqual(entries.toSorted(), [
    'pick',
    relative('output/decisions', record),
  ]);
  assert.equal(confirmed.exitCode, 3, confirmed.stderr);
  assert.equal(await new DecisionRecords(folder.path).only('pick'), record);
});

void test('prune keeps the scores of a held-out split whose data changed after its confirmation, so a later record names the split as scored before', async () => {
  // Arrange
  await using folder = await root({
    ...lateSplit,
    'src/judges/judge.ts': fakeJudge({ batches: [[0, 3]] }),
  });
  const pick = join(folder.path, 'src/decisions/pick.ts');
  const declared = await readFile(pick, 'utf8');
  await rm(pick);
  const scored = await capricious('score', 'tiny-eval', '--root', folder.path);
  assert.equal(scored.exitCode, 0, scored.stderr);
  await writeFile(pick, declared);
  const first = await capricious('confirm', 'pick', '--root', folder.path);
  assert.equal(first.exitCode, 3, first.stderr);
  const qrels = join(folder.path, 'data/qrels/test.tsv');
  await writeFile(qrels, `${await readFile(qrels, 'utf8')}q3\td3\t1\n`);

  // Act
  const pruned = await capricious('prune', '--root', folder.path);
  const scores = await readdir(
    join(folder.path, 'output/scores/tiny-eval/test'),
  );
  await writeFile(join(folder.path, 'src/decisions/later.ts'), latePick);
  const later = await capricious('confirm', 'later', '--root', folder.path);

  // Assert
  assert.equal(pruned.exitCode, 0, pruned.stderr);
  assert.ok(scores.includes('first.txt'), scores.join(' '));
  assert.equal(later.exitCode, 3, later.stderr);
  assert.ok(
    later.lines.includes('  scored before this confirmation: dev, test, late'),
    later.stdout,
  );
});

void test("a folder with a record's name is a cut record: it blocks each open confirm, and run goes on", async () => {
  // Arrange
  const record = 'output/decisions/x/a.0123456789abcdef.json';
  await using folder = await root({
    'src/judges/judge.ts': fakeJudge({ batches: [[0, 3]] }),
    [`${record}/note`]: '',
  });

  // Act
  const planned = await capricious('plan', 'pick', '--root', folder.path);
  const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
  const refused = await capricious('confirm', 'pick', '--root', folder.path);

  // Assert
  const line = blocked('confirm:pick@test', unknownKeyCut(record));
  assert.equal(planned.exitCode, 0, planned.stderr);
  assert.equal(planned.stdout, `${line}\n`);
  assert.equal(ran.exitCode, 0, ran.stderr);
  assert.equal(refused.exitCode, 1, refused.stdout);
  assert.equal(refused.stderr, `capricious: ${line}\n`);
});

const recordFolders = [
  { place: "the root's own outDir", at: 'output/decisions/x' },
  { place: 'another root', at: 'other/output/decisions/x' },
];

void test.each(
  recordFolders.flatMap((folder) =>
    [
      { link: 'to nothing', target: 'nowhere' },
      { link: 'to itself', target: 'a.0123456789abcdef.json' },
      { link: 'that leads through a file', target: 'note/record.json' },
    ].map((link) => ({ ...folder, ...link })),
  ),
  ({ place, at, link, target }) =>
    test(`a link ${link} with a record's name in ${place} is a cut record: it blocks each open confirm, and run goes on`, async () => {
      // Arrange
      await using folder = await root({
        'src/judges/judge.ts': fakeJudge({ batches: [[0, 3]] }),
        [`${at}/note`]: '',
      });
      const record = `${at}/a.0123456789abcdef.json`;
      await symlink(target, join(folder.path, record));

      // Act
      const planned = await capricious('plan', 'pick', '--root', folder.path);
      const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
      const refused = await capricious(
        'confirm',
        'pick',
        '--root',
        folder.path,
      );

      // Assert
      const line = blocked('confirm:pick@test', unknownKeyCut(record));
      assert.equal(planned.exitCode, 0, planned.stderr);
      assert.equal(planned.stdout, `${line}\n`);
      assert.equal(ran.exitCode, 0, ran.stderr);
      assert.equal(refused.exitCode, 1, refused.stdout);
      assert.equal(refused.stderr, `capricious: ${line}\n`);
    }),
);

void test.each(recordFolders, ({ place, at }) =>
  test(`a link to a pipe with a record's name in ${place} is a cut record: confirm does not open the pipe, which would wait for a writer, and is blocked`, async () => {
    // Arrange
    await using folder = await root({
      'src/judges/judge.ts': fakeJudge({ batches: [[0, 3]] }),
      [`${at}/note`]: '',
    });
    const pipe = join(folder.path, 'pipe');
    const made = await new Command('mkfifo', [pipe], {
      env: process.env,
      clock: globalThis,
    }).run();
    if (made.exitCode !== 0) throw new ExitError('mkfifo', made);
    const record = `${at}/a.0123456789abcdef.json`;
    await symlink(pipe, join(folder.path, record));
    // Opens when a reader does, and its end lets that reader go on, so a confirm
    // that reads the pipe fails an assertion and does not hang.
    let isRead = false;
    const writer = open(pipe, 'w').then((handle) => {
      isRead = true;
      return handle.close();
    });
    try {
      // Act
      const result = await capricious('confirm', 'pick', '--root', folder.path);

      // Assert
      assert.ok(!isRead, 'confirm opened the pipe');
      assert.equal(result.exitCode, 1, result.stdout);
      assert.equal(
        result.stderr,
        `capricious: ${blocked('confirm:pick@test', unknownKeyCut(record))}\n`,
      );
    } finally {
      await using _reader = await open(
        pipe,
        constants.O_RDONLY | constants.O_NONBLOCK,
      );
      await writer;
    }
  }),
);

const unreadableFolder = (folder: string) =>
  `${folder}: you have no permission to read this folder, which can hold the record of a spent split: give yourself the permission, or commit every record and confirm in a git worktree outside this folder`;

void test.each(
  [
    { place: 'in the working tree', at: 'private' },
    { place: 'of a decision in the outDir', at: 'output/decisions/gone' },
  ],
  ({ place, at }) =>
    test(`a folder ${place} that the user has no permission to read blocks each open confirm in one line that names it, and plan, run and score go on`, async () => {
      // Arrange
      await using folder = await root({
        'src/judges/judge.ts': fakeJudge({ batches: [[0, 3]] }),
      });
      await mkdir(join(folder.path, at), { recursive: true });
      await chmod(join(folder.path, at), 0);

      // Act
      const planned = await capricious('plan', 'pick', '--root', folder.path);
      const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
      const scored = await capricious(
        'score',
        'tiny-eval',
        '--root',
        folder.path,
      );
      const refused = await capricious(
        'confirm',
        'pick',
        '--root',
        folder.path,
      );

      // Assert
      const line = blocked('confirm:pick@test', unreadableFolder(at));
      assert.equal(planned.exitCode, 0, planned.stderr);
      assert.equal(planned.stdout, `${line}\n`);
      assert.equal(ran.exitCode, 0, ran.stderr);
      assert.equal(scored.exitCode, 0, scored.stderr);
      assert.equal(refused.exitCode, 1, refused.stdout);
      assert.equal(refused.stderr, `capricious: ${line}\n`);
    }),
);

void test('the blocked line names each folder that the user has no permission to read, and its other way out works: confirm goes through in a git worktree outside them, and the committed record confirms the split in the main tree', async () => {
  // Arrange
  await using folder = await root({
    ...ignoresPackages,
    'src/judges/judge.ts': fakeJudge({ batches: [[0, 3]] }),
  });
  await commitAll(folder.path);
  for (const name of ['cache', 'pgdata'])
    await mkdir(join(folder.path, name), { mode: 0 });
  await using outside = await new TemporaryFiles().directory('capricious-');
  const worktree = join(outside.path, 'worktree');

  // Act
  const refused = await capricious('confirm', 'pick', '--root', folder.path);
  await git(folder.path, 'worktree', 'add', '--quiet', worktree);
  await symlink(
    join(folder.path, 'node_modules'),
    join(worktree, 'node_modules'),
    'junction',
  );
  const confirmed = await capricious('confirm', 'pick', '--root', worktree);
  const commit = await commitAll(worktree);
  const planned = await capricious('plan', 'pick', '--root', folder.path);

  // Assert
  assert.equal(refused.exitCode, 1, refused.stdout);
  assert.equal(
    refused.stderr,
    `capricious: ${blocked('confirm:pick@test', 'cache: you have no permission to read this folder and pgdata, which can hold the record of a spent split: give yourself the permission, or commit every record and confirm in a git worktree outside these folders')}\n`,
  );
  assert.equal(confirmed.exitCode, 3, confirmed.stderr);
  assert.equal(planned.exitCode, 0, planned.stderr);
  assert.equal(
    planned.stdout,
    `confirm:pick@test: confirmed at ${commit.slice(0, 12)} (${await new DecisionRecords(worktree).only('pick')})\n`,
  );
});

void test('confirm prints a committed record while the user has no permission to read the folder that holds its file', async (t) => {
  // Arrange
  await using folder = await confirmedRoot(t.signal, ignoresPackages);
  await commitAll(folder.path);
  const decisions = join(folder.path, 'output/decisions/pick');
  await chmod(decisions, 0);
  try {
    // Act
    const result = await capricious('confirm', 'pick', '--root', folder.path);

    // Assert
    assert.equal(result.exitCode, 3, result.stderr);
    assert.ok(
      result.lines.includes('test: dont-ship, second against first'),
      result.stdout,
    );
  } finally {
    await chmod(decisions, 0o755);
  }
});
