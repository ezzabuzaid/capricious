import assert from 'node:assert/strict';
import {
  access,
  chmod,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:net';
import { dirname, join, relative } from 'node:path';

import { TemporaryFiles, isErrno } from '@zukhruf/fs';
import { test } from '@zukhruf/parameterized-test';
import { Command, ExitError } from '@zukhruf/process';

import { capricious, cli } from './testing/capricious.ts';
import { DecisionRecords } from './testing/decision-records.ts';
import { decisionRoot, withinLimit } from './testing/decision-root.ts';
import { fakeJudge } from './testing/judged-root.ts';

// A system that finds one document. When it is built, it leaves the file ran in
// the root and runs a statement, which can use node:fs as fs.
const whenBuilt = (
  document: string,
  statement: string,
) => `import fs from 'node:fs';

export default async function finds() {
  fs.writeFileSync(new URL('../../ran', import.meta.url), '');
  ${statement}
  return {
    retrieve: async () => ({
      passages: [{ passage: { id: '${document}', source: '${document}', content: '' } }],
      failures: new Map(),
    }),
  };
}
`;

const evaluation = (judged: boolean) =>
  `import { NormalizedDcg } from '@zukhruf/evals/ranking';
import tiny from '../collections/tiny.ts';
${judged ? "import judge from '../judges/judge.ts';\n" : ''}import first from '../systems/first.ts';
import second from '../systems/second.ts';

export default {
  collection: tiny,
  systems: { first, second },
  depth: 3,
  ${judged ? 'pool: { depth: 3 },\n  judge,' : ''}
  measures: [new NormalizedDcg({ k: 10 })],
};
`;

// The root of the decision pick, whose systems tell that they ran, with the
// files given.
async function markedRoot(files: Readonly<Record<string, string>> = {}) {
  await using resources = new AsyncDisposableStack();
  const folder = resources.use(await decisionRoot());
  const written = {
    'src/systems/first.ts': whenBuilt('d1', ''),
    'src/systems/second.ts': whenBuilt('d2', ''),
    ...files,
  };
  for (const [path, text] of Object.entries(written)) {
    await mkdir(dirname(join(folder.path, path)), { recursive: true });
    await writeFile(join(folder.path, path), text);
  }
  resources.move();
  return folder;
}

const judgedFiles = {
  'src/judges/judge.ts': fakeJudge({ batches: [] }),
  'src/evaluations/tiny-eval.ts': evaluation(true),
};

async function isThere(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error) {
    if (isErrno(error, 'ENOENT')) return false;
    throw error;
  }
}

// What a user sees of a command, and whether a system ran.
async function seen(
  signal: AbortSignal,
  root: string,
  ...args: readonly string[]
) {
  const { exitCode, stderr, stdout } = await new Command(
    process.execPath,
    [cli, ...args, '--root', root],
    { env: process.env, clock: globalThis },
  ).run({ signal });
  return { exitCode, stderr, stdout, ran: await isThere(join(root, 'ran')) };
}

type Make = (
  path: string,
  store: string,
  resources: AsyncDisposableStack,
) => Promise<void>;

const file: Make = (path) => writeFile(path, '');

const folder: Make = async (path) => {
  await mkdir(path);
};

const pipe: Make = async (path) => {
  const made = await new Command('mkfifo', [path], {
    env: process.env,
    clock: globalThis,
  }).run();
  if (made.exitCode !== 0) throw new ExitError('mkfifo', made);
};

// Listens at a short path, as the path of a socket has at most 104 bytes on
// macOS.
const socket: Make = async (path, store, resources) => {
  const server = resources.use(createServer());
  const { promise, resolve, reject } = Promise.withResolvers<undefined>();
  server.once('error', reject);
  server.listen(join(store, 's'), () => {
    resolve(undefined);
  });
  await promise;
  await rename(join(store, 's'), path);
};

const linkToNothing: Make = (path, store) =>
  symlink(join(store, 'nowhere'), path);
const linkToItself: Make = (path) => symlink(path, path);

const lockedForWrites: Make = async (path) => {
  await mkdir(path);
  await chmod(path, 0o555);
};

// Makes the entry at a path of the root, with the folders above it.
async function obstruct(
  resources: AsyncDisposableStack,
  path: string,
  make: Make,
): Promise<void> {
  const store = resources.use(
    await new TemporaryFiles().directory('capricious-store-'),
  );
  await mkdir(dirname(path), { recursive: true });
  await make(path, store.path, resources);
}

type Held = 'record' | 'run' | 'journal' | 'scores' | 'judgments';

const noFolder = (holds: Held) =>
  `is no folder, so it can hold no ${holds}: move it away`;
const noFile = (holds: Held) =>
  `is no regular file, so it can hold no ${holds}: move it away`;
const leadsToNothing = (at: 'file' | 'folder') => (holds: Held) =>
  `a link that leads to nothing is in place of this ${at}: bring back what the link leads to, or delete the link when no ${holds} ${holds === 'scores' || holds === 'judgments' ? 'were' : 'was'} behind it`;
const leadsToItself = (at: 'file' | 'folder') => () =>
  `a link that leads to itself, or through too many links, is in place of this ${at}: correct the link`;
const cannotWrite = () =>
  'you have no permission to write in this folder: give yourself the permission';
const isFolder = (holds: Held) =>
  `is a folder, where a ${holds} file goes: move it away`;

// Each thing that can stand in place of a folder of the outDir, and the reason
// that its line gives.
const inTheWay = [
  { entry: 'a file', make: file, reason: noFolder },
  { entry: 'a pipe', make: pipe, reason: noFolder },
  { entry: 'a socket', make: socket, reason: noFolder },
  {
    entry: 'a link to nothing',
    make: linkToNothing,
    reason: leadsToNothing('folder'),
  },
  {
    entry: 'a link to itself',
    make: linkToItself,
    reason: leadsToItself('folder'),
  },
];
const unwritable = {
  entry: 'a folder with no permission to write',
  make: lockedForWrites,
  reason: cannotWrite,
};

type Row = {
  readonly entry: string;
  readonly make: Make;
  readonly reason: (holds: Held) => string;
  readonly place: string;
  readonly holds: Held;
};

const judgeJournal = 'output/.journal/tiny/test/judgments/judge.jsonl';
const batchRecord = 'output/.journal/tiny/test/judgments/judge.batch.json';

// What a read of a journal can wait for, or fail at.
const noRegularFile = [
  { entry: 'a pipe', make: pipe, reason: noFile },
  { entry: 'a socket', make: socket, reason: noFile },
];

const confirmRows: readonly Row[] = [
  ...[judgeJournal, batchRecord].flatMap((place) =>
    noRegularFile.map((thing) => ({
      ...thing,
      place,
      holds: 'journal' as const,
    })),
  ),
  ...(
    [
      { place: 'output/scores', holds: 'scores' },
      { place: 'output/scores/tiny-eval/dev', holds: 'scores' },
      { place: 'output/judgments', holds: 'judgments' },
      { place: 'output/judgments/tiny/test/judge', holds: 'judgments' },
      { place: 'output/.journal/tiny/test/judgments', holds: 'journal' },
      { place: 'output/runs', holds: 'run' },
      { place: 'output/runs/tiny/test', holds: 'run' },
      { place: 'output/.journal', holds: 'journal' },
      { place: 'output/.journal/tiny/test', holds: 'journal' },
    ] as const
  ).flatMap((at) => inTheWay.map((thing) => ({ ...thing, ...at }))),
  ...[
    judgeJournal,
    batchRecord,
    'output/judgments/tiny/test/judge/pending.batch.json',
  ].map((place) => ({
    entry: 'a link to nothing',
    make: linkToNothing,
    reason: leadsToNothing('file'),
    place,
    holds: 'journal' as const,
  })),
  { ...unwritable, place: 'output', holds: 'record' },
  { ...unwritable, place: 'output/decisions', holds: 'record' },
  {
    entry: 'a folder',
    make: folder,
    reason: isFolder,
    place: 'output/runs/tiny/test/first.txt',
    holds: 'run',
  },
  {
    entry: 'a folder',
    make: folder,
    reason: isFolder,
    place: 'output/runs/tiny/test/second.json',
    holds: 'run',
  },
  {
    entry: 'a link to itself',
    make: linkToItself,
    reason: leadsToItself('file'),
    place: 'output/runs/tiny/test/first.txt',
    holds: 'run',
  },
  ...['dev', 'test'].map((split) => ({
    entry: 'a link to nothing',
    make: linkToNothing,
    reason: leadsToNothing('file'),
    place: `output/scores/tiny-eval/${split}/first.txt`,
    holds: 'scores' as const,
  })),
];

void test.each(confirmRows, ({ entry, make, reason, place, holds }) =>
  test(
    `confirm says no in one line before a system runs, when ${entry} is in place of ${place}`,
    withinLimit,
    async (t) => {
      // Arrange
      await using resources = new AsyncDisposableStack();
      const root = resources.use(await markedRoot(judgedFiles));
      await obstruct(resources, join(root.path, place), make);

      // Act
      const { exitCode, stderr, ran } = await seen(
        t.signal,
        root.path,
        'confirm',
        'pick',
      );

      // Assert
      assert.deepEqual(
        { exitCode, stderr, ran },
        {
          exitCode: 1,
          stderr: `capricious: confirm:pick@test: blocked (manual): ${place}: ${reason(holds)}\n`,
          ran: false,
        },
      );
    },
  ),
);

// A command that runs the stale run stages of a split.
const running = { args: ['run', 'tiny-eval'], split: 'dev' };
const confirming = { args: ['confirm', 'pick'], split: 'test' };

const runRows: readonly (Row & typeof running)[] = [
  // The engine looks at the file of each run before the stage starts, and a
  // link to itself above that file ends its look.
  ...(
    [
      { place: 'output', holds: 'run' },
      { place: 'output/runs', holds: 'run' },
      { place: 'output/runs/tiny/dev', holds: 'run' },
    ] as const
  ).flatMap((at) =>
    [...inTheWay.filter(({ make }) => make !== linkToItself), unwritable].map(
      (thing) => ({ ...thing, ...at, ...running }),
    ),
  ),
  ...(
    [
      { place: 'output/.journal', holds: 'journal' },
      { place: 'output/.journal/tiny/dev', holds: 'journal' },
    ] as const
  ).flatMap((at) =>
    [...inTheWay, unwritable].map((thing) => ({
      ...thing,
      ...at,
      ...running,
    })),
  ),
  ...(
    [
      { place: 'output/runs', holds: 'run' },
      { place: 'output/runs/tiny/test', holds: 'run' },
      { place: 'output/.journal', holds: 'journal' },
      { place: 'output/.journal/tiny/test', holds: 'journal' },
    ] as const
  ).map((at) => ({ ...unwritable, ...at, ...confirming })),
];

void test.each(runRows, ({ entry, make, reason, place, holds, args, split }) =>
  test(
    `${args.join(' ')} says no in one line before a system runs, when ${entry} is in place of ${place}`,
    withinLimit,
    async (t) => {
      // Arrange
      await using resources = new AsyncDisposableStack();
      const root = resources.use(await markedRoot());
      const path = join(root.path, place);
      await obstruct(resources, path, make);

      // Act
      const { exitCode, stderr, ran } = await seen(
        t.signal,
        root.path,
        ...args,
      );

      // Assert
      assert.deepEqual(
        { exitCode, stderr, ran },
        {
          exitCode: 1,
          stderr: `capricious: The stage "run:tiny@${split}/first" failed: ${relative(process.cwd(), path)}: ${reason(holds)}\n`,
          ran: false,
        },
      );
    },
  ),
);

void test.each(
  [
    {
      state: 'the user has no permission to write in the folder of the runs',
      protect: async (root: string, resources: AsyncDisposableStack) => {
        const runs = join(root, 'output/runs/tiny/test');
        await chmod(runs, 0o555);
        resources.defer(() => chmod(runs, 0o755));
      },
    },
    {
      state: 'a file is in place of the journals',
      protect: async (root: string) => {
        await rm(join(root, 'output/.journal'), { recursive: true });
        await writeFile(join(root, 'output/.journal'), '');
      },
    },
  ],
  ({ state, protect }) =>
    test(
      `plan keeps the runs that are up to date, and confirm decides on them, when ${state}`,
      withinLimit,
      async (t) => {
        // Arrange
        await using resources = new AsyncDisposableStack();
        const root = resources.use(await markedRoot());
        const first = await seen(t.signal, root.path, ...confirming.args);
        assert.equal(first.exitCode, 3, first.stderr);
        await rm(join(root.path, 'output/decisions'), { recursive: true });
        await protect(root.path, resources);

        // Act
        const planned = await seen(t.signal, root.path, 'plan', 'pick');
        const confirmed = await seen(t.signal, root.path, ...confirming.args);

        // Assert
        assert.deepEqual(planned.stdout.split('\n').slice(0, 2), [
          'run:tiny@test/first: skip (automatic): up to date',
          'run:tiny@test/second: skip (automatic): up to date',
        ]);
        assert.deepEqual([confirmed.exitCode, confirmed.stderr], [3, '']);
      },
    ),
);

void test(
  'confirm says no in one line before a system runs, when the user has no permission to read a run file that is up to date',
  withinLimit,
  async (t) => {
    // Arrange
    await using resources = new AsyncDisposableStack();
    const root = resources.use(await markedRoot());
    const first = await seen(t.signal, root.path, ...confirming.args);
    assert.equal(first.exitCode, 3, first.stderr);
    await rm(join(root.path, 'output/decisions'), { recursive: true });
    await rm(join(root.path, 'ran'));
    const place = 'output/runs/tiny/test/first.txt';
    await chmod(join(root.path, place), 0o000);
    resources.defer(() => chmod(join(root.path, place), 0o644));

    // Act
    const { exitCode, stderr, ran } = await seen(
      t.signal,
      root.path,
      ...confirming.args,
    );

    // Assert
    assert.deepEqual(
      { exitCode, stderr, ran },
      {
        exitCode: 1,
        stderr: `capricious: confirm:pick@test: blocked (manual): ${place}: you have no permission to read this file: give yourself the permission\n`,
        ran: false,
      },
    );
  },
);

void test.each(noRegularFile, ({ entry, make, reason }) =>
  test(
    `plan ends with the plan of the root, and names ${entry} that is in place of the judge's journal in its blocked line`,
    withinLimit,
    async (t) => {
      // Arrange
      await using resources = new AsyncDisposableStack();
      const root = resources.use(await markedRoot(judgedFiles));
      await obstruct(resources, join(root.path, judgeJournal), make);

      // Act
      const { exitCode, stderr, stdout } = await seen(
        t.signal,
        root.path,
        'plan',
      );

      // Assert
      assert.deepEqual({ exitCode, stderr }, { exitCode: 0, stderr: '' });
      const lines = stdout.split('\n');
      assert.equal(lines[0], 'run:tiny@dev/first: run (automatic): never run');
      assert.ok(
        lines.includes(
          `confirm:pick@test: blocked (manual): ${judgeJournal}: ${reason('journal')}`,
        ),
        stdout,
      );
    },
  ),
);

void test(
  'confirm shows the record of a confirmed split when a pipe is in place of the journal of its judge',
  withinLimit,
  async (t) => {
    // Arrange
    await using resources = new AsyncDisposableStack();
    const root = resources.use(await markedRoot(judgedFiles));
    const first = await seen(t.signal, root.path, ...confirming.args);
    assert.equal(first.exitCode, 3, first.stderr);
    await obstruct(resources, join(root.path, judgeJournal), pipe);

    // Act
    const { exitCode, stderr, stdout } = await seen(
      t.signal,
      root.path,
      ...confirming.args,
    );

    // Assert
    assert.deepEqual({ exitCode, stderr }, { exitCode: 3, stderr: '' });
    assert.match(
      stdout,
      /^confirm:pick@test: confirmed in output\/decisions\//,
    );
  },
);

void test(
  'confirm says no in one line before a system runs, when a pipe is in place of the journal of a split whose declaration confirmed other data',
  withinLimit,
  async (t) => {
    // Arrange
    await using resources = new AsyncDisposableStack();
    const qrels = 'data/qrels/test.tsv';
    const root = resources.use(
      await markedRoot({
        ...judgedFiles,
        [qrels]: 'query-id\tcorpus-id\tscore\nq3\td3\t1\n',
      }),
    );
    const other = await seen(t.signal, root.path, ...confirming.args);
    assert.equal(other.exitCode, 3, other.stderr);
    await writeFile(
      join(root.path, qrels),
      'query-id\tcorpus-id\tscore\nq2\td1\t0\nq2\td2\t1\n',
    );
    await rm(join(root.path, 'ran'));
    await obstruct(resources, join(root.path, judgeJournal), pipe);

    // Act
    const { exitCode, stderr, ran } = await seen(
      t.signal,
      root.path,
      ...confirming.args,
    );

    // Assert
    assert.deepEqual(
      { exitCode, stderr, ran },
      {
        exitCode: 1,
        stderr: `capricious: confirm:pick@test: blocked (manual): ${judgeJournal}: ${noFile('journal')}\n`,
        ran: false,
      },
    );
  },
);

// The held-out split has one pair with no grade, so its judge has one to send.
const heldOutHole = {
  ...judgedFiles,
  'src/judges/judge.ts': fakeJudge({ batches: [[3]] }),
  'data/qrels/test.tsv': 'query-id\tcorpus-id\tscore\nq2\td2\t1\n',
};

void test.each(
  [
    { ...unwritable, place: 'output/decisions' },
    { entry: 'a file', make: file, place: 'output/decisions/pick' },
    {
      entry: 'a link to nothing',
      make: linkToNothing,
      place: 'output/scores/tiny-eval/test',
    },
  ],
  ({ entry, make, place }) =>
    test(
      `judge grades the held-out split while ${entry} at ${place} blocks its confirm, which decides with the grade once that is gone`,
      withinLimit,
      async (t) => {
        // Arrange
        await using resources = new AsyncDisposableStack();
        const root = resources.use(await markedRoot(heldOutHole));
        // The decision twin holds the same split out, so its judge stage would
        // grade the split whatever pick lost.
        await rm(join(root.path, 'src/decisions/twin.ts'));
        const path = join(root.path, place);
        await obstruct(resources, path, make);

        // Act
        const judged = await seen(t.signal, root.path, 'judge', 'tiny-eval');
        const blocked = await seen(t.signal, root.path, ...confirming.args);
        await rm(path, { recursive: true });
        const decided = await seen(t.signal, root.path, ...confirming.args);

        // Assert
        assert.deepEqual([judged.exitCode, judged.stderr], [0, '']);
        assert.match(judged.stdout, /^judge:tiny@test\/judge: done$/m);
        assert.equal(blocked.exitCode, 1);
        assert.deepEqual([decided.exitCode, decided.stderr], [3, '']);
        const record = await new DecisionRecords(root.path).only('pick');
        assert.match(
          await readFile(join(root.path, record), 'utf8'),
          /"ties": ?1\b/,
        );
      },
    ),
);

void test.each(
  [
    { args: ['run', 'tiny-eval'], stage: 'run:tiny@dev/second' },
    { args: ['repro', 'run:tiny@test/second'], stage: 'run:tiny@test/second' },
  ],
  ({ args, stage }) =>
    test(
      `${args.join(' ')} runs its systems while a confirm is blocked`,
      withinLimit,
      async (t) => {
        // Arrange
        await using resources = new AsyncDisposableStack();
        const root = resources.use(await markedRoot());
        await obstruct(
          resources,
          join(root.path, 'output/decisions'),
          lockedForWrites,
        );

        // Act
        const { exitCode, stderr, stdout } = await seen(
          t.signal,
          root.path,
          ...args,
        );

        // Assert
        assert.deepEqual({ exitCode, stderr }, { exitCode: 0, stderr: '' });
        assert.ok(stdout.split('\n').includes(`${stage}: done`), stdout);
      },
    ),
);

// A root whose held-out judge was killed after its one reply, with no batch
// recorded, and whose runs of the split are stale.
async function stoppedJudgeRoot() {
  await using resources = new AsyncDisposableStack();
  const root = resources.use(
    await markedRoot({
      ...judgedFiles,
      'src/judges/judge.ts': fakeJudge({ batches: [[3]], killedAfter: 1 }),
      'data/qrels/test.tsv': 'query-id\tcorpus-id\tscore\nq2\td2\t1\n',
    }),
  );
  const killed = await capricious('judge', 'tiny-eval', '--root', root.path);
  assert.equal(killed.signal, 'SIGKILL', killed.stderr);
  await rm(join(root.path, batchRecord));
  await rm(join(root.path, 'output/runs/tiny/test'), { recursive: true });
  await rm(join(root.path, 'ran'));
  resources.move();
  return root;
}

const settledFolders = [
  'output/judgments/tiny/test/judge',
  'output/.journal/tiny/test/judgments',
];

void test(
  'judge ends with exit 1 and keeps the journal of a stopped judge when there is no permission to write the grades in its judgments folder',
  withinLimit,
  async (t) => {
    // Arrange
    await using resources = new AsyncDisposableStack();
    const root = resources.use(await stoppedJudgeRoot());
    const judgments = join(root.path, 'output/judgments/tiny/test/judge');
    await chmod(judgments, 0o555);
    resources.defer(() => chmod(judgments, 0o755));

    // Act
    const { exitCode, stderr } = await seen(
      t.signal,
      root.path,
      'judge',
      'tiny-eval',
    );

    // Assert
    assert.equal(exitCode, 1);
    assert.match(stderr, /The stage "judge:tiny@test\/judge" failed/);
    assert.equal(await isThere(join(root.path, judgeJournal)), true);
  },
);

const leftJournals = [
  { left: 'a reply', lines: 2 },
  { left: 'the start of a judging and no reply', lines: 1 },
];

void test.each(
  settledFolders.flatMap((place) =>
    leftJournals.map((journal) => ({ ...journal, place })),
  ),
  ({ place, left, lines }) =>
    test(
      `confirm says no in one line before a system runs, when the journal of a stopped judge holds ${left} and there is no permission to write in ${place}`,
      withinLimit,
      async (t) => {
        // Arrange
        await using resources = new AsyncDisposableStack();
        const root = resources.use(await stoppedJudgeRoot());
        const journal = join(root.path, judgeJournal);
        const kept = (await readFile(journal, 'utf8'))
          .split('\n')
          .slice(0, lines);
        await writeFile(journal, `${kept.join('\n')}\n`);
        const path = join(root.path, place);
        await chmod(path, 0o555);
        resources.defer(() => chmod(path, 0o755));

        // Act
        const { exitCode, stderr, ran } = await seen(
          t.signal,
          root.path,
          ...confirming.args,
        );

        // Assert
        assert.deepEqual(
          { exitCode, stderr, ran },
          {
            exitCode: 1,
            stderr: `capricious: confirm:pick@test: blocked (manual): ${place}: ${cannotWrite()}\n`,
            ran: false,
          },
        );
      },
    ),
);

void test.each(settledFolders, (place) =>
  test(
    `confirm ends in one line and writes no record when the permission to write in ${place} goes away before it settles a stopped judge`,
    withinLimit,
    async (t) => {
      // Arrange
      await using resources = new AsyncDisposableStack();
      const root = resources.use(await stoppedJudgeRoot());
      const path = join(root.path, place);
      await writeFile(
        join(root.path, 'src/systems/second.ts'),
        whenBuilt('d2', `fs.chmodSync(${JSON.stringify(path)}, 0o555);`),
      );
      resources.defer(() => chmod(path, 0o755));

      // Act
      const { exitCode, stderr } = await seen(
        t.signal,
        root.path,
        ...confirming.args,
      );

      // Assert
      assert.deepEqual(
        { exitCode, stderr },
        {
          exitCode: 1,
          stderr: `capricious: The stage "confirm:pick@test" failed: ${relative(process.cwd(), path)}: ${cannotWrite()}\n`,
        },
      );
      assert.equal(await isThere(join(root.path, 'output/decisions')), false);
    },
  ),
);

void test.each(
  [batchRecord, 'output/judgments/tiny/test/judge/pending.batch.json'],
  (record) =>
    test(
      `confirm asks for no permission to write in the judgments folder while a batch is recorded in ${record}, whose replies it does not settle`,
      withinLimit,
      async (t) => {
        // Arrange
        await using resources = new AsyncDisposableStack();
        const root = resources.use(await stoppedJudgeRoot());
        await writeFile(join(root.path, record), '');
        const judgments = join(root.path, 'output/judgments/tiny/test/judge');
        await chmod(judgments, 0o555);
        resources.defer(() => chmod(judgments, 0o755));

        // Act
        const { stderr } = await seen(t.signal, root.path, ...confirming.args);

        // Assert
        assert.match(
          stderr,
          /^capricious: The stage "confirm:pick@test" failed: judge:tiny@test\/judge has 1 pair with no grade and a batch recorded for it, /,
        );
      },
    ),
);

void test.each(
  [
    {
      state: 'the folder of the journal goes away behind its link',
      place: 'output/.journal/tiny/test/judgments',
      reason: leadsToNothing('folder')('journal'),
      change: async (path: string, store: string) => {
        const disk = join(store, 'disk');
        await rename(path, disk);
        await symlink(disk, path);
        return `fs.renameSync(${JSON.stringify(disk)}, ${JSON.stringify(join(store, 'gone'))});`;
      },
    },
    {
      state: 'a pipe takes the place of the journal',
      place: judgeJournal,
      reason: noFile('journal'),
      change: async (
        path: string,
        store: string,
        resources: AsyncDisposableStack,
      ) => {
        const made = join(store, 'pipe');
        await pipe(made, store, resources);
        return `fs.renameSync(${JSON.stringify(made)}, ${JSON.stringify(path)});`;
      },
    },
  ],
  ({ state, place, reason, change }) =>
    test(
      `confirm ends in one line and writes no record when ${state} while the systems run and a stopped judge left a paid grade`,
      withinLimit,
      async (t) => {
        // Arrange
        await using resources = new AsyncDisposableStack();
        const store = resources.use(
          await new TemporaryFiles().directory('capricious-store-'),
        );
        const root = resources.use(await stoppedJudgeRoot());
        const path = join(root.path, place);
        await writeFile(
          join(root.path, 'src/systems/second.ts'),
          whenBuilt('d2', await change(path, store.path, resources)),
        );

        // Act
        const { exitCode, stderr } = await seen(
          t.signal,
          root.path,
          ...confirming.args,
        );

        // Assert
        assert.deepEqual(
          { exitCode, stderr },
          {
            exitCode: 1,
            stderr: `capricious: The stage "confirm:pick@test" failed: ${relative(process.cwd(), path)}: ${reason}\n`,
          },
        );
        assert.equal(await isThere(join(root.path, 'output/decisions')), false);
      },
    ),
);

void test(
  'confirm decides with no permission to write in the judgments folder when no judge left a journal',
  withinLimit,
  async (t) => {
    // Arrange
    await using resources = new AsyncDisposableStack();
    const root = resources.use(await markedRoot(judgedFiles));
    await obstruct(
      resources,
      join(root.path, 'output/judgments/tiny/test/judge'),
      lockedForWrites,
    );

    // Act
    const { exitCode, stderr } = await seen(
      t.signal,
      root.path,
      ...confirming.args,
    );

    // Assert
    assert.deepEqual({ exitCode, stderr }, { exitCode: 3, stderr: '' });
  },
);

void test(
  'a damaged journal of the held-out judge stops no other command, and confirm ends in one line that names the damaged line',
  withinLimit,
  async (t) => {
    // Arrange
    await using root = await stoppedJudgeRoot();
    await writeFile(join(root.path, judgeJournal), '{}\n');

    // Act
    const run = await seen(t.signal, root.path, ...running.args);
    const confirmed = await seen(t.signal, root.path, ...confirming.args);

    // Assert
    assert.deepEqual([run.exitCode, run.stderr], [0, '']);
    assert.equal(confirmed.exitCode, 1);
    assert.match(
      confirmed.stderr,
      /^capricious: The stage "confirm:pick@test" failed: [^\n]*judge\.jsonl[^\n]*; repair or delete that line, [^\n]*\n$/,
    );
  },
);

void test.each(
  [
    {
      place: 'output/judgments',
      reason: leadsToNothing('folder')('judgments'),
    },
    {
      place: 'output/scores/tiny-eval/dev/first.txt',
      reason: leadsToNothing('file')('scores'),
    },
  ],
  ({ place, reason }) =>
    test(
      `confirm ends in one line and writes no record when a link to nothing takes the place of ${place} while the systems run`,
      withinLimit,
      async (t) => {
        // Arrange
        await using resources = new AsyncDisposableStack();
        const root = resources.use(await markedRoot(judgedFiles));
        const path = join(root.path, place);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(
          join(root.path, 'src/systems/second.ts'),
          whenBuilt(
            'd2',
            `fs.symlinkSync('nowhere', ${JSON.stringify(path)});`,
          ),
        );

        // Act
        const { exitCode, stderr } = await seen(
          t.signal,
          root.path,
          ...confirming.args,
        );

        // Assert
        assert.deepEqual(
          { exitCode, stderr },
          {
            exitCode: 1,
            stderr: `capricious: The stage "confirm:pick@test" failed: ${relative(process.cwd(), path)}: ${reason}\n`,
          },
        );
        assert.equal(await isThere(join(root.path, 'output/decisions')), false);
      },
    ),
);

void test(
  'the blocked line of plan names the root by a dot when the user has no permission to write in it',
  withinLimit,
  async (t) => {
    // Arrange
    await using resources = new AsyncDisposableStack();
    const root = resources.use(await markedRoot());
    await chmod(root.path, 0o555);
    resources.defer(() => chmod(root.path, 0o755));

    // Act
    const { exitCode, stdout } = await seen(
      t.signal,
      root.path,
      'plan',
      'pick',
    );

    // Assert
    assert.deepEqual(
      { exitCode, stdout },
      {
        exitCode: 0,
        stdout: `confirm:pick@test: blocked (manual): .: ${cannotWrite()}\n`,
      },
    );
  },
);

void test(
  'the line of a run stage names the current folder by a dot when the user has no permission to write in it',
  withinLimit,
  async (t) => {
    // Arrange
    await using resources = new AsyncDisposableStack();
    const root = resources.use(await markedRoot());
    const path = join(root.path, 'output');
    await obstruct(resources, path, lockedForWrites);

    // Act
    const { exitCode, stderr } = await new Command(
      process.execPath,
      [cli, ...running.args, '--root', root.path],
      { cwd: path, env: process.env, clock: globalThis },
    ).run({ signal: t.signal });

    // Assert
    assert.deepEqual(
      { exitCode, stderr },
      {
        exitCode: 1,
        stderr: `capricious: The stage "run:tiny@dev/first" failed: .: ${cannotWrite()}\n`,
      },
    );
  },
);

void test(
  'confirm runs its systems and decides when each folder of its outputs is there and empty, and a link to nothing is in place of a run file, which the run replaces',
  withinLimit,
  async (t) => {
    // Arrange
    await using root = await markedRoot(judgedFiles);
    for (const place of [
      'output/scores/tiny-eval/dev',
      'output/judgments/tiny/test/judge',
      'output/runs/tiny/test',
      'output/.journal/tiny/test/judgments',
    ])
      await mkdir(join(root.path, place), { recursive: true });
    const run = join(root.path, 'output/runs/tiny/test/first.txt');
    await symlink('nowhere', run);

    // Act
    const { exitCode, stderr, ran } = await seen(
      t.signal,
      root.path,
      'confirm',
      'pick',
    );

    // Assert
    assert.deepEqual(
      { exitCode, stderr, ran },
      { exitCode: 3, stderr: '', ran: true },
    );
    assert.match(await readFile(run, 'utf8'), /^q2 Q0 d1 /m);
  },
);

void test.each(
  [
    { name: 'run file', at: 'first.txt' },
    { name: 'speed record', at: 'first.json' },
  ],
  ({ name, at }) =>
    test(
      `run ends in one line when a folder is in place of a ${name}`,
      withinLimit,
      async (t) => {
        // Arrange
        await using resources = new AsyncDisposableStack();
        const root = resources.use(await markedRoot());
        const path = join(root.path, 'output/runs/tiny/dev', at);
        await obstruct(resources, path, folder);

        // Act
        const { exitCode, stderr } = await seen(
          t.signal,
          root.path,
          'run',
          'tiny-eval',
        );

        // Assert
        assert.deepEqual(
          { exitCode, stderr },
          {
            exitCode: 1,
            stderr: `capricious: The stage "run:tiny@dev/first" failed: ${relative(process.cwd(), path)}: ${isFolder('run')}\n`,
          },
        );
      },
    ),
);

void test(
  'confirm ends in one line and writes no record when a file is in place of the scores of another evaluation of the same data',
  withinLimit,
  async (t) => {
    // Arrange
    await using resources = new AsyncDisposableStack();
    const root = resources.use(
      await markedRoot({ 'src/evaluations/other-eval.ts': evaluation(false) }),
    );
    const path = join(root.path, 'output/scores/other-eval');
    await obstruct(resources, path, file);

    // Act
    const { exitCode, stderr } = await seen(
      t.signal,
      root.path,
      'confirm',
      'pick',
    );

    // Assert
    assert.deepEqual(
      { exitCode, stderr },
      {
        exitCode: 1,
        stderr: `capricious: The stage "confirm:pick@test" failed: ${relative(process.cwd(), path)}: ${noFolder('scores')}\n`,
      },
    );
    assert.deepEqual((await readdir(join(root.path, 'output'))).toSorted(), [
      '.journal',
      'runs',
      'scores',
    ]);
  },
);

void test(
  'score ends in one line when a file is in place of the scores folder',
  withinLimit,
  async (t) => {
    // Arrange
    await using resources = new AsyncDisposableStack();
    const root = resources.use(await markedRoot());
    const path = join(root.path, 'output/scores');
    await obstruct(resources, path, file);

    // Act
    const { exitCode, stderr } = await seen(
      t.signal,
      root.path,
      'score',
      'tiny-eval',
    );

    // Assert
    assert.deepEqual(
      { exitCode, stderr },
      {
        exitCode: 1,
        stderr: `capricious: The stage "score:tiny-eval@dev" failed: ${relative(process.cwd(), path)}: ${noFolder('scores')}\n`,
      },
    );
  },
);

void test(
  'plan names what is in place of the scores folder as the reason that a decision with no change set is blocked',
  withinLimit,
  async (t) => {
    // Arrange
    await using resources = new AsyncDisposableStack();
    const root = resources.use(await markedRoot());
    const decision = join(root.path, 'src/decisions/pick.ts');
    await writeFile(
      decision,
      (await readFile(decision, 'utf8')).replace("change: 'second',", ''),
    );
    const path = join(root.path, 'output/scores');
    await obstruct(resources, path, file);

    // Act
    const { exitCode, stderr, stdout } = await seen(
      t.signal,
      root.path,
      'plan',
      'pick',
    );

    // Assert
    assert.deepEqual(
      { exitCode, stderr, stdout },
      {
        exitCode: 0,
        stderr: '',
        stdout: `confirm:pick@test: blocked (manual): ${relative(process.cwd(), path)}: ${noFolder('scores')}\n`,
      },
    );
  },
);
