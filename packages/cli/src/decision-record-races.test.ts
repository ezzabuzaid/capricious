import assert from 'node:assert/strict';
import { mkdir, rename, symlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { TemporaryFiles } from '@zukhruf/fs';
import { test } from '@zukhruf/parameterized-test';

import {
  blocksAsDeadLink,
  blocksAsLoop,
  blocksAsNoFolder,
  blocksAsReplaced,
  blocksAsSilentDisk,
  blocksAsTooLong,
  blocksAsUnreadable,
  hides,
  ownKeyIsCut,
} from './testing/blocked-lines.ts';
import {
  confirmedRoot,
  decisionRoot,
  runDecision,
} from './testing/decision-root.ts';
import { type Turn, meeting, put, untyped } from './testing/faults.ts';

type Reason = (path: string) => string;

const own = 'output/decisions/pick';
const other = 'other/output/decisions/pick';

// Each entry that the walk for the records opens on the way to the one whole
// record: the folder that holds the record, the entry itself, and the folder
// whose list names it. The root's own outDir is read with no list above it.
const folders = [
  {
    entry: "the root's own folder of all decisions",
    holds: own,
    at: dirname(own),
    after: undefined,
    asNoFolder: blocksAsNoFolder,
  },
  {
    entry: "a decision's folder under the root's own outDir",
    holds: own,
    at: own,
    after: dirname(own),
    asNoFolder: blocksAsReplaced,
  },
  {
    entry: 'the folder of all decisions of another root',
    holds: other,
    at: dirname(other),
    after: dirname(dirname(other)),
    asNoFolder: blocksAsReplaced,
  },
  {
    entry: "a decision's folder under another root",
    holds: other,
    at: other,
    after: dirname(other),
    asNoFolder: blocksAsReplaced,
  },
];
const records = [
  { entry: "the record under the root's own outDir", holds: own },
  { entry: 'the record under another root', holds: other },
];

const codes: Readonly<Record<string, Reason>> = {
  EACCES: blocksAsUnreadable,
  EPERM: blocksAsUnreadable,
  EIO: blocksAsSilentDisk,
  ESTALE: blocksAsSilentDisk,
  ENOTCONN: blocksAsSilentDisk,
  ETIMEDOUT: blocksAsSilentDisk,
  EHOSTDOWN: blocksAsSilentDisk,
  ENOTDIR: blocksAsReplaced,
  ENAMETOOLONG: blocksAsTooLong,
  ELOOP: blocksAsLoop,
  EMFILE: hides('the system gives EMFILE for', 'put its cause right'),
};

const failing = Object.entries(codes).flatMap(([code, reason]) => [
  {
    turn: `fails with ${code} and stays`,
    turns: { kind: 'error', code, isGone: false } as const,
    reason,
  },
  {
    turn: `fails with ${code} and is gone a moment later`,
    turns: { kind: 'error', code, isGone: true } as const,
    reason,
  },
]);

// The entry is a link from the start, and its folder's list says no more than
// that: the look at what it leads to then finds no record behind it.
const links = [
  ...records.flatMap((record) =>
    (['folder', 'pipe'] as const).map((kind) => ({
      ...record,
      at: undefined,
      after: record.holds,
      kind,
      reason: ownKeyIsCut,
    })),
  ),
  ...(['file', 'pipe'] as const).map((kind) => ({
    entry: "a decision's folder under the root's own outDir",
    holds: own,
    at: own,
    after: dirname(own),
    kind,
    reason: blocksAsNoFolder,
  })),
].map(({ entry, kind, ...row }) => ({
  ...row,
  entry: `a link to ${entry}`,
  isLink: true,
  turn: `becomes a ${kind}`,
  turns: { kind },
}));

const rows: readonly {
  readonly entry: string;
  readonly holds: string;
  // Whether the entry that turns is a link to what it holds.
  readonly isLink?: boolean;
  // The entry that turns; undefined: the record.
  readonly at: string | undefined;
  readonly after: string | undefined;
  readonly turn: string;
  readonly turns: Turn;
  readonly reason: Reason;
}[] = [
  ...folders.flatMap(({ asNoFolder, ...folder }) =>
    [
      {
        turn: 'becomes a file',
        turns: { kind: 'file' } as const,
        reason: asNoFolder,
      },
      {
        turn: 'becomes a pipe',
        turns: { kind: 'pipe' } as const,
        reason: asNoFolder,
      },
      {
        turn: 'becomes a link to nothing',
        turns: { kind: 'dead link' } as const,
        reason: blocksAsDeadLink,
      },
      ...failing,
    ].map((each) => ({ ...folder, ...each })),
  ),
  ...records.flatMap((record) =>
    [
      ...(['file', 'folder', 'pipe', 'dead link'] as const).map((kind) => ({
        turn: `becomes ${kind === 'file' ? 'an empty' : 'a'} ${kind}`,
        turns: { kind },
      })),
      ...failing,
    ].map(({ turn, turns }) => ({
      ...record,
      at: undefined,
      after: record.holds,
      turn,
      turns,
      reason: ownKeyIsCut,
    })),
  ),
  ...links,
];

// Confirms a second decision on the split that pick confirmed, while the entry
// on the way to the only record of it turns under the walk.
async function confirmTwin(
  signal: AbortSignal,
  {
    holds,
    at,
    after,
    turns,
    isLink = false,
  }: Pick<(typeof rows)[number], 'holds' | 'at' | 'after' | 'turns' | 'isLink'>,
) {
  await using resources = new AsyncDisposableStack();
  const folder = resources.use(await confirmedRoot(signal));
  const { path: store } = resources.use(
    await new TemporaryFiles().directory('capricious-store-'),
  );
  const record = folder.record.replace(own, holds);
  if (holds !== own) {
    await mkdir(join(folder.path, dirname(holds)), { recursive: true });
    await rename(join(folder.path, own), join(folder.path, holds));
  }
  const path = at ?? record;
  const aside = join(store, 'aside');
  if (isLink) {
    const target = join(store, 'target');
    await rename(join(folder.path, path), target);
    await symlink(target, join(folder.path, path));
  }
  if (turns.kind === 'back') {
    await rename(join(folder.path, path), aside);
    put(turns.standIn, join(folder.path, path));
  }
  const { exitCode, stderr, stdout } = await runDecision(
    signal,
    'confirm',
    'twin',
    folder.path,
    meeting({ path, after, aside, turns }),
  );
  return { path, record, said: [exitCode, stderr, stdout] };
}

const spentLine = (record: string) =>
  `split 'test' of tiny is spent: decision pick confirmed tiny@test in ${record}; replace it in confirm.splits with a new held-out split\n`;
const blocksAsSpent = (record: string) =>
  `capricious: confirm:twin@test: blocked (manual): ${spentLine(record)}`;
const failsAsSpent = (record: string) =>
  `capricious: The stage "confirm:twin@test" failed: ${spentLine(record)}`;

void test.each(rows, ({ entry, turn, reason, ...row }) =>
  test(`confirm of a second decision is refused in one line when ${entry} ${turn} as the walk comes to it`, async (t) => {
    // Act
    const { path, said } = await confirmTwin(t.signal, row);

    // Assert
    assert.deepEqual(said, [
      1,
      `capricious: confirm:twin@test: blocked (manual): ${reason(path)}\n`,
      '',
    ]);
  }),
);

// The walk for the records right before the stage is the second one of a
// confirm. Each walk lists a folder of the root's own outDir twice, first on its
// own and then with the whole tree, and a folder of another root once.
const ownList = 3;
const treeList = 2;
// Something else with a record's name blocks at the first walk, so the record is
// back within that one.
const firstList = 1;

void test.each(
  [
    {
      entry: "the record under the root's own outDir",
      holds: own,
      at: undefined,
      after: own,
      list: firstList,
      refusal: blocksAsSpent,
      standIns: ['folder', 'pipe'] as const,
    },
    {
      entry: 'the record under another root',
      holds: other,
      at: undefined,
      after: other,
      list: firstList,
      refusal: blocksAsSpent,
      standIns: ['pipe'] as const,
    },
    {
      entry: "a decision's folder under the root's own outDir",
      holds: own,
      at: own,
      after: dirname(own),
      list: ownList,
      refusal: failsAsSpent,
      standIns: ['file', 'pipe'] as const,
    },
    {
      entry: 'the folder of all decisions of another root',
      holds: other,
      at: dirname(other),
      after: dirname(dirname(other)),
      list: treeList,
      refusal: failsAsSpent,
      standIns: ['file', 'pipe', 'dead link'] as const,
    },
    {
      entry: "a decision's folder under another root",
      holds: other,
      at: other,
      after: dirname(other),
      list: treeList,
      refusal: failsAsSpent,
      standIns: ['file', 'pipe', 'dead link'] as const,
    },
  ].flatMap(({ standIns, ...row }) =>
    standIns.map((standIn) => ({ ...row, standIn })),
  ),
  ({ entry, holds, at, after, list, refusal, standIn }) =>
    test(`confirm of a second decision is refused when ${entry} is back right after a list that gives a ${standIn} in its place`, async (t) => {
      // Act
      const { record, said } = await confirmTwin(t.signal, {
        holds,
        at,
        after,
        turns: { kind: 'back', standIn, list },
      });

      // Assert
      assert.deepEqual(said.slice(0, 2), [1, refusal(record)]);
    }),
);

void test('confirm of a second decision is refused on a disk that lists each entry without its type', async (t) => {
  // Arrange
  await using folder = await confirmedRoot(t.signal);

  // Act
  const { exitCode, stderr } = await runDecision(
    t.signal,
    'confirm',
    'twin',
    folder.path,
    untyped(),
  );

  // Assert
  assert.deepEqual([exitCode, stderr], [1, blocksAsSpent(folder.record)]);
});

void test('a decision is confirmed on a disk that lists each entry without its type', async (t) => {
  // Arrange
  await using folder = await decisionRoot();

  // Act
  const { exitCode, stderr } = await runDecision(
    t.signal,
    'confirm',
    'pick',
    folder.path,
    untyped(),
  );

  // Assert
  assert.deepEqual([exitCode, stderr], [3, '']);
});

// The one silence: nothing on disk or in git says that the split is spent.
void test.each(
  [
    ...folders,
    ...records.map((record) => ({
      ...record,
      at: undefined,
      after: record.holds,
    })),
  ],
  ({ entry, holds, at, after }) =>
    test(`confirm of a second decision goes through when ${entry} is gone as the walk comes to it`, async (t) => {
      // Act
      const { said } = await confirmTwin(t.signal, {
        holds,
        at,
        after,
        turns: { kind: 'gone' },
      });

      // Assert
      assert.deepEqual(said.slice(0, 2), [3, '']);
    }),
);
