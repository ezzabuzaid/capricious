import assert from 'node:assert/strict';
import {
  chmod,
  cp,
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:net';
import { basename, dirname, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

import { TemporaryFiles } from '@zukhruf/fs';
import { test } from '@zukhruf/parameterized-test';
import { Command, ExitError } from '@zukhruf/process';

import {
  blocksAsCut,
  blocksAsDeadLink,
  blocksAsLoop,
  blocksAsNoFolder,
  blocksAsReplaced,
  blocksAsSilentDisk,
  blocksAsTooLong,
  blocksAsUnreadable,
  ownKeyIsCut,
} from './testing/blocked-lines.ts';
import {
  confirmedRoot,
  decisionRoot,
  runDecision,
  withinLimit,
} from './testing/decision-root.ts';
import { git } from './testing/git.ts';

const runPick = (
  signal: AbortSignal,
  command: 'plan' | 'confirm',
  root: string,
) => runDecision(signal, command, 'pick', root);

// What a user reads of plan pick and then of confirm pick, in the form of
// outcome.
async function planAndConfirm(signal: AbortSignal, root: string) {
  const planned = await runPick(signal, 'plan', root);
  const confirmed = await runPick(signal, 'confirm', root);
  return {
    plan: [planned.exitCode, planned.stderr, planned.stdout],
    confirm: [
      confirmed.exitCode,
      confirmed.stderr,
      confirmed.stdout.split('\n').slice(-3).join('\n'),
    ],
  };
}

const recordName = 'a.0123456789abcdef.json';

// Makes an entry at a path, whose folder is there. The folder store has what a
// link leads to: a file with no record in it, and a folder with such a file by
// the name of a record.
type Make = (
  path: string,
  store: string,
  resources: AsyncDisposableStack,
) => Promise<void>;

async function pipe(path: string): Promise<void> {
  const made = await new Command('mkfifo', [path], {
    env: process.env,
    clock: globalThis,
  }).run();
  if (made.exitCode !== 0) throw new ExitError('mkfifo', made);
}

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

const locked =
  (make: Make): Make =>
  async (path, store, resources) => {
    await make(path, store, resources);
    await chmod(path, 0);
  };

const file: Make = (path) => writeFile(path, '');
const emptyFolder: Make = async (path) => {
  await mkdir(path);
};
const linkTo =
  (target: (store: string, path: string) => string): Make =>
  (path, store) =>
    symlink(target(store, path), path);
const linkToPipe: Make = async (path, store) => {
  await pipe(join(store, 'pipe'));
  await symlink(join(store, 'pipe'), path);
};
const linkBehindLockedFolder: Make = async (path, store, resources) => {
  await mkdir(join(store, 'locked'));
  await writeFile(join(store, 'locked/file'), '');
  await symlink(join(store, 'locked/file'), path);
  await chmod(join(store, 'locked'), 0);
  resources.defer(() => chmod(join(store, 'locked'), 0o755));
};
const fileInListedFolder: Make = async (path, _store, resources) => {
  await writeFile(path, '');
  await chmod(dirname(path), 0o444);
  resources.defer(() => chmod(dirname(path), 0o755));
};

// The plan of a decision that nothing blocks.
const openStage = `run:tiny@test/first: run (automatic): never run
run:tiny@test/second: run (automatic): never run
confirm:pick@test: run (manual): never run, upstream "run:tiny@test/first", upstream "run:tiny@test/second"
`;
// The last lines of a confirmation of pick.
const verdict = `test: dont-ship, second against first
  success nDCG@10: untested
`;
const nothing = () => undefined;
const blocksByItsRecord = (path: string) =>
  blocksAsCut(`${path}/${recordName}`);

// What plan and confirm give, by the reason that blocks the confirm stage.
function outcome(blocking: string | undefined) {
  if (blocking === undefined)
    return { plan: [0, '', openStage], confirm: [3, '', verdict] };
  const line = `confirm:pick@test: blocked (manual): ${blocking}\n`;
  return { plan: [0, '', line], confirm: [1, `capricious: ${line}`, ''] };
}

// What an entry does by its place: record, by the name of a record in the
// folder of a decision; own and other, in place of that folder, under the
// root's own outDir and under another root.
const entries = [
  {
    entry: 'a file',
    make: file,
    record: blocksAsCut,
    own: nothing,
    other: nothing,
  },
  {
    entry: 'a folder',
    make: emptyFolder,
    record: blocksAsCut,
    own: nothing,
    other: nothing,
  },
  {
    entry: 'a link to a file',
    make: linkTo((store) => join(store, 'file')),
    record: blocksAsCut,
    own: blocksAsNoFolder,
    other: nothing,
  },
  {
    entry: 'a link to a folder',
    make: linkTo((store) => join(store, 'folder')),
    record: blocksAsCut,
    own: blocksByItsRecord,
    other: nothing,
  },
  {
    entry: 'a link to itself',
    make: linkTo((_, path) => path),
    record: blocksAsCut,
    own: blocksAsLoop,
    other: nothing,
  },
  {
    entry: 'a link to nothing',
    make: linkTo((store) => join(store, 'nowhere')),
    record: blocksAsCut,
    own: blocksAsDeadLink,
    other: nothing,
  },
  {
    entry: 'a link to a name that is too long for a file',
    make: linkTo(() => 'n'.repeat(300)),
    record: blocksAsCut,
    own: blocksAsTooLong,
    other: nothing,
  },
  {
    entry: 'a link through a file',
    make: linkTo((store) => join(store, 'file/record')),
    record: blocksAsCut,
    own: blocksAsDeadLink,
    other: nothing,
  },
  {
    entry: 'a link to a pipe',
    make: linkToPipe,
    record: blocksAsCut,
    own: blocksAsNoFolder,
    other: nothing,
  },
  {
    entry: 'a link into a folder of mode 000',
    make: linkBehindLockedFolder,
    record: blocksAsCut,
    own: blocksAsUnreadable,
    other: nothing,
  },
  {
    entry: 'a pipe',
    make: pipe,
    record: blocksAsCut,
    own: nothing,
    other: nothing,
  },
  {
    entry: 'a socket',
    make: socket,
    record: blocksAsCut,
    own: nothing,
    other: nothing,
  },
  {
    entry: 'a file of mode 000',
    make: locked(file),
    record: blocksAsCut,
    own: nothing,
    other: nothing,
  },
  {
    entry: 'a folder of mode 000',
    make: locked(emptyFolder),
    record: blocksAsUnreadable,
    own: blocksAsUnreadable,
    other: blocksAsUnreadable,
  },
  {
    entry: 'a file in a folder of mode 444',
    make: fileInListedFolder,
    record: blocksAsCut,
    own: blocksAsUnreadable,
    other: blocksAsUnreadable,
  },
  {
    entry: 'a pipe of mode 000',
    make: locked(pipe),
    record: blocksAsCut,
    own: nothing,
    other: nothing,
  },
  {
    entry: 'a socket of mode 000',
    make: locked(socket),
    record: blocksAsCut,
    own: nothing,
    other: nothing,
  },
];

void test.each(
  entries.flatMap(({ entry, make, record, own, other }) => [
    {
      name: `${entry} with a record's name under the root's own decisions folder`,
      path: `output/decisions/x/${recordName}`,
      make,
      reason: record,
    },
    {
      name: `${entry} with a record's name under another root`,
      path: `other/output/decisions/x/${recordName}`,
      make,
      reason: record,
    },
    {
      name: `${entry} in place of a decision's folder under the root's own decisions folder`,
      path: 'output/decisions/x',
      make,
      reason: own,
    },
    {
      name: `${entry} in place of a decision's folder under another root`,
      path: 'other/output/decisions/x',
      make,
      reason: other,
    },
  ]),
  ({ name, path, make, reason }) => {
    const blocking = reason(path);
    return test(
      `${name} ${blocking === undefined ? 'is passed over: confirm goes through' : 'blocks the confirm stage in one line that names it'}`,
      withinLimit,
      async (t) => {
        // Arrange
        await using resources = new AsyncDisposableStack();
        const folder = resources.use(await decisionRoot());
        const { path: store } = resources.use(
          await new TemporaryFiles().directory('capricious-store-'),
        );
        await mkdir(join(store, 'folder'));
        await writeFile(join(store, 'file'), '');
        await writeFile(join(store, 'folder', recordName), '');
        const at = join(folder.path, path);
        await mkdir(dirname(at), { recursive: true });
        await make(at, store, resources);

        // Act
        const read = await planAndConfirm(t.signal, folder.path);

        // Assert
        assert.deepEqual(read, outcome(blocking));
      },
    );
  },
);

void test.each(
  [
    { place: "the root's own decisions folder", under: '' },
    { place: 'another root', under: 'other/' },
  ],
  ({ place, under }) =>
    test(
      `the whole record that a link under ${place} leads to confirms its split`,
      withinLimit,
      async (t) => {
        // Arrange
        await using resources = new AsyncDisposableStack();
        const folder = resources.use(await confirmedRoot(t.signal));
        const { path: store } = resources.use(
          await new TemporaryFiles().directory('capricious-store-'),
        );
        await rename(join(folder.path, folder.record), join(store, 'record'));
        const link = `${under}${folder.record}`;
        await mkdir(dirname(join(folder.path, link)), { recursive: true });
        await symlink(join(store, 'record'), join(folder.path, link));

        // Act
        const planned = await runPick(t.signal, 'plan', folder.path);

        // Assert
        assert.equal(planned.exitCode, 0, planned.stderr);
        assert.equal(
          planned.stdout,
          `confirm:pick@test: confirmed in ${link}\n`,
        );
      },
    ),
);

void test(
  "the whole record in a folder that a decision's folder under the root's own decisions folder links to confirms its split",
  withinLimit,
  async (t) => {
    // Arrange
    await using resources = new AsyncDisposableStack();
    const folder = resources.use(await confirmedRoot(t.signal));
    const { path: store } = resources.use(
      await new TemporaryFiles().directory('capricious-store-'),
    );
    const decision = dirname(join(folder.path, folder.record));
    await rename(decision, join(store, 'pick'));
    await symlink(join(store, 'pick'), decision);

    // Act
    const planned = await runPick(t.signal, 'plan', folder.path);

    // Assert
    assert.equal(planned.exitCode, 0, planned.stderr);
    assert.equal(
      planned.stdout,
      `confirm:pick@test: confirmed in ${folder.record}\n`,
    );
  },
);

void test.each(
  [
    {
      entry: 'a file',
      make: file,
      line: (record: string) =>
        `${dirname(record)}: the folder of this split's record cannot be made, as something that is no folder is in its place or above it: move it away`,
    },
    {
      entry: 'a link to itself',
      make: linkTo((_, path) => path),
      line: (record: string) =>
        `${record}: this split's record cannot be written, as a link that leads to itself, or through too many links, is on its path: correct the link`,
    },
    {
      entry: 'a pipe',
      make: pipe,
      line: (record: string) =>
        `${dirname(record)}: the folder of this split's record cannot be made, as something that is no folder is in its place or above it: move it away`,
    },
  ],
  ({ entry, make, line }) =>
    test(
      `confirm names the commit of the record and ends in one line when ${entry} is in place of the folder of its file`,
      withinLimit,
      async (t) => {
        // Arrange
        await using resources = new AsyncDisposableStack();
        const folder = resources.use(await confirmedRoot(t.signal));
        await git(folder.path, 'add', '--all');
        await git(folder.path, 'commit', '--quiet', '--message', 'state');
        const commit = await git(folder.path, 'rev-parse', 'HEAD');
        const decision = dirname(join(folder.path, folder.record));
        await rm(decision, { recursive: true });
        await make(decision, folder.path, resources);

        // Act
        const confirmed = await runPick(t.signal, 'confirm', folder.path);

        // Assert
        assert.deepEqual(
          [confirmed.exitCode, confirmed.stderr, confirmed.stdout],
          [
            1,
            `capricious: ${line(folder.record)}\n`,
            `confirm:pick@test: confirmed at ${commit.slice(0, 12)} (${folder.record})\n`,
          ],
        );
      },
    ),
);

const executable: Make = (path) => writeFile(path, '', { mode: 0o755 });
const submodule: Make = async (path) => {
  await mkdir(path);
  await git(path, 'init', '--quiet');
  await git(path, 'commit', '--quiet', '--allow-empty', '--message', 'state');
};

void test.each(
  [
    { entry: 'a file', make: file, reason: blocksAsCut },
    {
      entry: 'a file that can be run',
      make: executable,
      reason: blocksAsCut,
    },
    {
      entry: 'a link to nothing',
      make: linkTo(() => 'nowhere'),
      reason: blocksAsCut,
    },
    { entry: 'a submodule', make: submodule, reason: nothing },
  ].flatMap((each) =>
    ['output', 'other/output'].map((outDir) => ({
      ...each,
      path: `${outDir}/decisions/x/${recordName}`,
    })),
  ),
  ({ entry, make, reason, path }) =>
    test(
      `${entry} at ${path} that only a commit holds ${reason(path) === undefined ? 'is passed over: confirm goes through' : 'blocks the confirm stage in one line that names the commit'}`,
      withinLimit,
      async (t) => {
        // Arrange
        await using resources = new AsyncDisposableStack();
        const folder = resources.use(await decisionRoot());
        const at = join(folder.path, path);
        await mkdir(dirname(at), { recursive: true });
        await make(at, folder.path, resources);
        await git(folder.path, 'add', '--all');
        await git(folder.path, 'commit', '--quiet', '--message', 'state');
        const commit = (await git(folder.path, 'rev-parse', 'HEAD')).trim();
        await rm(at, { recursive: true });

        // Act
        const read = await planAndConfirm(t.signal, folder.path);

        // Assert
        assert.deepEqual(read, outcome(reason(`${commit}:${path}`)));
      },
    ),
);

void test(
  'the whole record in a commit confirms its split when an earlier commit held a link at its path',
  withinLimit,
  async (t) => {
    // Arrange
    await using folder = await confirmedRoot(t.signal);
    const at = join(folder.path, folder.record);
    const text = await readFile(at);
    await rm(at);
    await symlink('nowhere', at);
    await git(folder.path, 'add', '--all');
    await git(folder.path, 'commit', '--quiet', '--message', 'link');
    await rm(at);
    await writeFile(at, text);
    await git(folder.path, 'add', '--all');
    await git(folder.path, 'commit', '--quiet', '--message', 'record');
    const commit = await git(folder.path, 'rev-parse', 'HEAD');
    await rm(at);

    // Act
    const planned = await runPick(t.signal, 'plan', folder.path);

    // Assert
    assert.deepEqual(
      [planned.exitCode, planned.stderr, planned.stdout],
      [
        0,
        '',
        `confirm:pick@test: confirmed at ${commit.slice(0, 12)} (${folder.record})\n`,
      ],
    );
  },
);

// The most bytes that a path can have, its last NUL too (PATH_MAX).
const longestPath = process.platform === 'darwin' ? 1024 : 4096;

// Makes a folder under another, whose own path has this many characters.
async function deepFolder(under: string, length: number): Promise<string> {
  let path = under;
  while (path.length < length) {
    const left = length - path.length - 1;
    path = join(path, 'd'.repeat(left > 200 ? Math.min(200, left - 2) : left));
  }
  await mkdir(path, { recursive: true });
  return path;
}

void test.each(
  [
    {
      entry: 'a record',
      long: `${'n'.repeat(100)}.0123456789abcdef.json`,
      below: '',
      reason: blocksAsCut,
    },
    {
      entry: 'a folder',
      long: 'n'.repeat(100),
      below: `decisions/x/${recordName}`,
      reason: blocksAsTooLong,
    },
  ],
  ({ entry, long, below, reason }) =>
    test(
      `${entry} whose path is too long for the system to look at blocks the confirm stage in one line that names it`,
      withinLimit,
      async (t) => {
        // Arrange
        await using resources = new AsyncDisposableStack();
        const folder = resources.use(await decisionRoot());
        const { path: store } = resources.use(
          await new TemporaryFiles().directory('capricious-store-'),
        );
        // A path this long is made only by a move of a folder above it.
        const source = join(store, 'x');
        const record = join(source, long, below);
        await mkdir(dirname(record), { recursive: true });
        await writeFile(record, '');
        const deep = await deepFolder(folder.path, longestPath - 40);
        const at = join(deep, 'decisions/x');
        await mkdir(dirname(at));
        await rename(source, at);
        resources.defer(() => rename(at, source));

        // Act
        const read = await planAndConfirm(t.signal, folder.path);

        // Assert
        const path = join(at, long).slice(folder.path.length + 1);
        assert.deepEqual(read, outcome(reason(path)));
      },
    ),
);

// The environment of a bin that runs a statement right before its nth call of
// a function of node:fs/promises on a path that ends so. The statement can use
// at, that path, and node:fs as fs.
async function racing(
  store: string,
  {
    before,
    nth,
    path,
    run,
  }: {
    readonly before: 'mkdir' | 'open' | 'readFile' | 'readdir' | 'stat';
    readonly nth: number;
    readonly path: string;
    readonly run: string;
  },
): Promise<NodeJS.ProcessEnv> {
  const module = join(store, 'race.mjs');
  await writeFile(
    module,
    `import fs from 'node:fs';
import promises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';

const { ${before}: call } = promises;
let calls = 0;
promises.${before} = async (path, ...rest) => {
  const at = String(path);
  if (at.endsWith(${JSON.stringify(path)})) {
    calls += 1;
    if (calls === ${String(nth)}) {
      ${run}
    }
  }
  return call(path, ...rest);
};
syncBuiltinESMExports();
`,
  );
  return {
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(module).href}`,
  };
}

const runsOfTwin = `run:tiny@test/first: up to date
run:tiny@test/second: up to date
confirm:twin@test: running
`;

// Each command reads the records when it opens the root, and confirm again
// before it scores: the second read.
void test.each(
  [
    {
      change:
        'the file that a link with the name of the record leads to goes away',
      linked: true,
      run: "const to = fs.realpathSync(at); fs.renameSync(to, to + '.away');",
    },
    {
      change:
        'a folder takes the place of the file that a link with the name of the record leads to',
      linked: true,
      run: "const to = fs.realpathSync(at); fs.renameSync(to, to + '.away'); fs.mkdirSync(to);",
    },
    {
      change: 'a link to itself takes the place of the record',
      linked: false,
      run: 'fs.rmSync(at); fs.symlinkSync(at, at);',
    },
  ],
  ({ change, linked, run }) =>
    test(
      `confirm of a second decision is refused in one line when ${change} right before the read`,
      withinLimit,
      async (t) => {
        // Arrange
        await using resources = new AsyncDisposableStack();
        const folder = resources.use(await confirmedRoot(t.signal));
        const { path: store } = resources.use(
          await new TemporaryFiles().directory('capricious-store-'),
        );
        const at = join(folder.path, folder.record);
        if (linked) {
          await rename(at, join(store, 'record'));
          await symlink(join(store, 'record'), at);
        }
        const environment = await racing(store, {
          before: 'readFile',
          nth: 2,
          path: folder.record,
          run,
        });

        // Act
        const confirmed = await runDecision(
          t.signal,
          'confirm',
          'twin',
          folder.path,
          environment,
        );

        // Assert
        assert.deepEqual(
          [confirmed.exitCode, confirmed.stderr, confirmed.stdout],
          [
            1,
            `capricious: The stage "confirm:twin@test" failed: ${ownKeyIsCut(folder.record)}\n`,
            runsOfTwin,
          ],
        );
      },
    ),
);

void test.each(
  [
    {
      change: 'the folder that the folder of the decision links to goes away',
      reason: blocksAsDeadLink,
      linked: true,
      run: "const to = fs.realpathSync(at); fs.renameSync(to, to + '.away');",
    },
    {
      change: 'a file takes the place of the folder of the decision',
      reason: blocksAsReplaced,
      linked: false,
      run: "fs.renameSync(at, at + '.away'); fs.writeFileSync(at, '');",
    },
  ],
  ({ change, reason, linked, run }) =>
    test(
      `confirm of a second decision is refused in one line when ${change} right before it is listed`,
      withinLimit,
      async (t) => {
        // Arrange
        await using resources = new AsyncDisposableStack();
        const folder = resources.use(await confirmedRoot(t.signal));
        const { path: store } = resources.use(
          await new TemporaryFiles().directory('capricious-store-'),
        );
        const own = dirname(folder.record);
        if (linked) {
          await rename(join(folder.path, own), join(store, 'pick'));
          await symlink(join(store, 'pick'), join(folder.path, own));
        }
        const environment = await racing(store, {
          before: 'readdir',
          nth: 1,
          path: own,
          run,
        });

        // Act
        const confirmed = await runDecision(
          t.signal,
          'confirm',
          'twin',
          folder.path,
          environment,
        );

        // Assert
        assert.deepEqual(
          [confirmed.exitCode, confirmed.stderr, confirmed.stdout],
          [
            1,
            `capricious: confirm:twin@test: blocked (manual): ${reason(own)}\n`,
            '',
          ],
        );
      },
    ),
);

void test(
  'a record that is deleted right before the read is passed over',
  withinLimit,
  async (t) => {
    // Arrange
    await using resources = new AsyncDisposableStack();
    const folder = resources.use(await decisionRoot());
    const { path: store } = resources.use(
      await new TemporaryFiles().directory('capricious-store-'),
    );
    const at = `output/decisions/x/${recordName}`;
    await mkdir(dirname(join(folder.path, at)), { recursive: true });
    await writeFile(join(folder.path, at), '');
    const environment = await racing(store, {
      before: 'readFile',
      nth: 1,
      path: at,
      run: 'fs.rmSync(at);',
    });

    // Act
    const planned = await runDecision(
      t.signal,
      'plan',
      'pick',
      folder.path,
      environment,
    );

    // Assert
    assert.deepEqual(
      [planned.exitCode, planned.stderr, planned.stdout],
      outcome(undefined).plan,
    );
  },
);

void test.each(
  ['EIO', 'ESTALE'].flatMap((code) => [
    {
      code,
      entry: 'a record',
      path: `output/decisions/x/${recordName}`,
      reason: blocksAsCut,
    },
    {
      code,
      entry: "a decision's folder",
      path: 'output/decisions/x',
      reason: blocksAsSilentDisk,
    },
  ]),
  ({ code, entry, path, reason }) =>
    test(
      `${entry} that the system gives ${code} for blocks the confirm stage in one line that names it`,
      withinLimit,
      async (t) => {
        // Arrange
        await using resources = new AsyncDisposableStack();
        const folder = resources.use(await decisionRoot());
        const { path: store } = resources.use(
          await new TemporaryFiles().directory('capricious-store-'),
        );
        const record = join(folder.path, 'output/decisions/x', recordName);
        await mkdir(dirname(record), { recursive: true });
        await writeFile(record, '');
        const environment = await racing(store, {
          before: path.endsWith('.json') ? 'readFile' : 'readdir',
          nth: 1,
          path,
          run: `throw Object.assign(new Error('${code}'), { code: '${code}' });`,
        });

        // Act
        const planned = await runDecision(
          t.signal,
          'plan',
          'pick',
          folder.path,
          environment,
        );

        // Assert
        assert.deepEqual(
          [planned.exitCode, planned.stderr, planned.stdout],
          outcome(reason(path)).plan,
        );
      },
    ),
);

// A system whose build leaves a file at the root.
const tellsItsBuild = `import { writeFileSync } from 'node:fs';
import finds from './second.ts';

export default async function tells() {
  writeFileSync(new URL('../../built.txt', import.meta.url), '');
  return finds();
}
`;

async function isBuilt(root: string): Promise<boolean> {
  return (await readdir(root)).includes('built.txt');
}

void test.each(
  [
    { entry: 'a file', make: file, reason: blocksAsNoFolder },
    {
      entry: 'a link to a file',
      make: linkTo((store) => join(store, 'file')),
      reason: blocksAsNoFolder,
    },
    { entry: 'a pipe', make: pipe, reason: blocksAsNoFolder },
    { entry: 'a socket', make: socket, reason: blocksAsNoFolder },
    {
      entry: 'a link to itself',
      make: linkTo((_, path) => path),
      reason: blocksAsLoop,
    },
    {
      entry: 'a link to nothing',
      make: linkTo((store) => join(store, 'nowhere')),
      reason: blocksAsDeadLink,
    },
    {
      entry: 'a link to a name that is too long for a file',
      make: linkTo(() => 'n'.repeat(300)),
      reason: blocksAsTooLong,
    },
  ].flatMap((each) =>
    ['output/decisions/pick', 'output/decisions', 'output'].map((path) => ({
      ...each,
      path,
    })),
  ),
  ({ entry, make, reason, path }) =>
    test(
      `${entry} in place of ${path}, where the record goes, blocks the confirm stage in one line before a system runs`,
      withinLimit,
      async (t) => {
        // Arrange
        await using resources = new AsyncDisposableStack();
        const folder = resources.use(await decisionRoot());
        const { path: store } = resources.use(
          await new TemporaryFiles().directory('capricious-store-'),
        );
        await writeFile(join(store, 'file'), '');
        await writeFile(
          join(folder.path, 'src/systems/first.ts'),
          tellsItsBuild,
        );
        const at = join(folder.path, path);
        await mkdir(dirname(at), { recursive: true });
        await make(at, store, resources);

        // Act
        const read = await planAndConfirm(t.signal, folder.path);

        // Assert
        assert.deepEqual(read, outcome(reason(path)));
        assert.equal(await isBuilt(folder.path), false);
      },
    ),
);

void test.each(
  [
    { entry: 'a file', make: file, reason: blocksAsNoFolder },
    {
      entry: 'a link to nothing',
      make: linkTo(() => 'nowhere'),
      reason: blocksAsDeadLink,
    },
  ],
  ({ entry, make, reason }) =>
    test(
      `the line of ${entry} in place of a decision's folder names it from the top of the repository when the root is a folder below`,
      withinLimit,
      async (t) => {
        // Arrange
        await using resources = new AsyncDisposableStack();
        const folder = resources.use(await decisionRoot());
        const { path: top } = resources.use(
          await new TemporaryFiles().directory('capricious-top-'),
        );
        const root = join(top, 'apps/one');
        await cp(folder.path, root, {
          recursive: true,
          verbatimSymlinks: true,
          filter: (source) => basename(source) !== '.git',
        });
        await git(top, 'init', '--quiet');
        await mkdir(join(root, 'output/decisions'), { recursive: true });
        await make(join(root, 'output/decisions/pick'), top, resources);

        // Act
        const read = await planAndConfirm(t.signal, root);

        // Assert
        assert.deepEqual(
          read,
          outcome(reason('apps/one/output/decisions/pick')),
        );
      },
    ),
);

void test(
  "a file in place of a decision's folder blocks no other decision",
  withinLimit,
  async (t) => {
    // Arrange
    await using folder = await decisionRoot();
    await mkdir(join(folder.path, 'output/decisions'), { recursive: true });
    await writeFile(join(folder.path, 'output/decisions/twin'), '');

    // Act
    const read = await planAndConfirm(t.signal, folder.path);

    // Assert
    assert.deepEqual(read, outcome(undefined));
  },
);

void test.each(
  ['output/decisions/pick', 'output/decisions', 'output'],
  (path) =>
    test(
      `confirm of a second decision is refused in one line while the drive that ${path} links to is away with the record`,
      withinLimit,
      async (t) => {
        // Arrange
        await using resources = new AsyncDisposableStack();
        const folder = resources.use(await confirmedRoot(t.signal));
        const { path: store } = resources.use(
          await new TemporaryFiles().directory('capricious-store-'),
        );
        const at = join(folder.path, path);
        await rename(at, join(store, 'away'));
        await symlink(join(store, 'drive'), at);

        // Act
        const confirmed = await runDecision(
          t.signal,
          'confirm',
          'twin',
          folder.path,
        );

        // Assert
        assert.deepEqual(
          [confirmed.exitCode, confirmed.stderr, confirmed.stdout],
          [
            1,
            `capricious: confirm:twin@test: blocked (manual): ${blocksAsDeadLink(path)}\n`,
            '',
          ],
        );
      },
    ),
);

void test(
  'the blocked line tells of each folder that is out of sight what hides it',
  withinLimit,
  async (t) => {
    // Arrange
    await using folder = await decisionRoot();
    await mkdir(join(folder.path, 'output'));
    await symlink('nowhere', join(folder.path, 'output/decisions'));
    for (const name of ['cache', 'pgdata'])
      await mkdir(join(folder.path, name), { mode: 0 });

    // Act
    const read = await planAndConfirm(t.signal, folder.path);

    // Assert
    assert.deepEqual(
      read,
      outcome(
        'output/decisions: a link that leads to nothing is in place of this folder, and you have no permission to read cache and pgdata, which can hold the record of a spent split: bring back what the link leads to, or delete the link when no record was behind it; and give yourself the permission, or commit every record and confirm in a git worktree outside these folders',
      ),
    );
  },
);

void test(
  'confirm ends in one line when a file takes the place of the folder of its record while the systems run',
  withinLimit,
  async (t) => {
    // Arrange
    await using resources = new AsyncDisposableStack();
    const folder = resources.use(await decisionRoot());
    const { path: store } = resources.use(
      await new TemporaryFiles().directory('capricious-store-'),
    );
    await writeFile(join(folder.path, 'src/systems/first.ts'), tellsItsBuild);
    const environment = await racing(store, {
      before: 'mkdir',
      nth: 1,
      path: 'output/decisions/pick',
      run: "fs.mkdirSync(at, { recursive: true }); fs.rmdirSync(at); fs.writeFileSync(at, '');",
    });

    // Act
    const confirmed = await runDecision(
      t.signal,
      'confirm',
      'pick',
      folder.path,
      environment,
    );

    // Assert
    assert.deepEqual(
      [confirmed.exitCode, confirmed.stderr],
      [
        1,
        `capricious: The stage "confirm:pick@test" failed: output/decisions/pick: the folder of this split's record cannot be made, as something that is no folder is in its place or above it: move it away\n`,
      ],
    );
    assert.equal(await isBuilt(folder.path), true);
  },
);

void test(
  'no permission to write in the folder of its record blocks the confirm stage in one line, before a system runs',
  withinLimit,
  async (t) => {
    // Arrange
    await using folder = await decisionRoot();
    await writeFile(join(folder.path, 'src/systems/first.ts'), tellsItsBuild);
    const own = join(folder.path, 'output/decisions/pick');
    await mkdir(own, { recursive: true });
    await chmod(own, 0o555);

    // Act
    const read = await planAndConfirm(t.signal, folder.path);

    // Assert
    assert.deepEqual(
      read,
      outcome(
        'output/decisions/pick: you have no permission to write in this folder: give yourself the permission',
      ),
    );
    assert.equal(await isBuilt(folder.path), false);
  },
);

void test(
  'confirm ends in one line and writes no record when a scores file appears between its failed look and the search for the cause',
  withinLimit,
  async (t) => {
    // Arrange
    await using resources = new AsyncDisposableStack();
    const folder = resources.use(await decisionRoot());
    const { path: store } = resources.use(
      await new TemporaryFiles().directory('capricious-store-'),
    );
    const scores = 'output/scores/tiny-eval/dev/first.txt';
    const environment = await racing(store, {
      before: 'stat',
      nth: 1,
      path: scores,
      run: `const missing = await call(path, ...rest).catch((error) => error);
      fs.mkdirSync(at.slice(0, at.lastIndexOf('/')), { recursive: true });
      fs.writeFileSync(at, '');
      throw missing;`,
    });

    // Act
    const confirmed = await runDecision(
      t.signal,
      'confirm',
      'pick',
      folder.path,
      environment,
    );

    // Assert
    assert.deepEqual(
      [confirmed.exitCode, confirmed.stderr],
      [
        1,
        `capricious: The stage "confirm:pick@test" failed: ${relative(process.cwd(), join(folder.path, scores))}: during the read, something else took the place of this file: run the command again\n`,
      ],
    );
    assert.ok(
      !(await readdir(join(folder.path, 'output'))).includes('decisions'),
    );
  },
);

void test(
  'confirm ends in one line when its record is found under another root while the systems run and a file is in place of its folder',
  withinLimit,
  async (t) => {
    // Arrange
    await using resources = new AsyncDisposableStack();
    const folder = resources.use(await confirmedRoot(t.signal));
    const { path: store } = resources.use(
      await new TemporaryFiles().directory('capricious-store-'),
    );
    const own = dirname(folder.record);
    await rename(join(folder.path, own), join(store, 'pick'));
    const environment = await racing(store, {
      before: 'readdir',
      nth: 3,
      path: 'output/decisions',
      run: `fs.mkdirSync(at + '/../../other/decisions', { recursive: true }); fs.renameSync(${JSON.stringify(join(store, 'pick'))}, at + '/../../other/decisions/pick'); fs.writeFileSync(at + '/pick', '');`,
    });

    // Act
    const confirmed = await runDecision(
      t.signal,
      'confirm',
      'pick',
      folder.path,
      environment,
    );

    // Assert
    assert.deepEqual(
      [confirmed.exitCode, confirmed.stderr],
      [
        1,
        `capricious: The stage "confirm:pick@test" failed: output/decisions/pick: the folder of this split's record cannot be made, as something that is no folder is in its place or above it: move it away\n`,
      ],
    );
  },
);

void test.each(
  [
    { code: 'EIO', way: 'the disk does not answer: connect or repair it' },
    {
      code: 'EPERM',
      way: 'you have no permission to write in its folder or in one above it: give yourself the permission',
    },
  ],
  ({ code, way }) =>
    test(
      `confirm ends in one line when the write of a committed record back over its cut file fails with ${code}`,
      withinLimit,
      async (t) => {
        // Arrange
        await using resources = new AsyncDisposableStack();
        const folder = resources.use(await confirmedRoot(t.signal));
        const { path: store } = resources.use(
          await new TemporaryFiles().directory('capricious-store-'),
        );
        await git(folder.path, 'add', '--all');
        await git(folder.path, 'commit', '--quiet', '--message', 'state');
        const record = join(folder.path, folder.record);
        await writeFile(record, '{');
        // The write opens a draft beside the record, whose name is random.
        const environment = await racing(store, {
          before: 'open',
          nth: 1,
          path: '',
          run: `if (at.includes('decisions/pick/')) throw Object.assign(new Error('${code}'), { code: '${code}' });
      calls = 0;`,
        });

        // Act
        const confirmed = await runDecision(
          t.signal,
          'confirm',
          'pick',
          folder.path,
          environment,
        );

        // Assert
        assert.deepEqual(
          [confirmed.exitCode, confirmed.stderr],
          [
            1,
            `capricious: ${folder.record}: this split's record cannot be written, as ${way}\n`,
          ],
        );
        assert.equal(await readFile(record, 'utf8'), '{');
      },
    ),
);

void test.each(
  [
    {
      state: 'a cut file is there',
      run: "fs.writeFileSync(at, '{');",
      line: "a file that does not read as a decision record is at the path of this split's record: restore it from git or a backup, or move it away",
      size: 1,
    },
    {
      state: 'a link to nothing is there',
      run: "fs.symlinkSync('nowhere', at);",
      line: "something that cannot be read is at the path of this split's record or above it: move it away",
      size: 'nowhere'.length,
    },
    {
      state: 'the disk does not answer',
      run: "fs.writeFileSync(at, '{'); throw Object.assign(new Error('EIO'), { code: 'EIO' });",
      line: "this split's record cannot be written, as the disk does not answer: connect or repair it",
      size: 1,
    },
  ],
  ({ state, run, line, size }) =>
    test(
      `confirm ends in one line and writes over nothing when, at the path of its record after the systems ran, ${state}`,
      withinLimit,
      async (t) => {
        // Arrange
        await using resources = new AsyncDisposableStack();
        const folder = resources.use(await decisionRoot());
        const { path: store } = resources.use(
          await new TemporaryFiles().directory('capricious-store-'),
        );
        const own = join(folder.path, 'output/decisions/pick');
        await mkdir(own, { recursive: true });
        const environment = await racing(store, {
          before: 'readFile',
          nth: 1,
          path: '',
          run: `calls = 0;
      if (at.includes('decisions/pick/')) { calls = 1; ${run} }`,
        });

        // Act
        const confirmed = await runDecision(
          t.signal,
          'confirm',
          'pick',
          folder.path,
          environment,
        );

        // Assert
        const [name = ''] = await readdir(own);
        assert.deepEqual(
          [confirmed.exitCode, confirmed.stderr],
          [
            1,
            `capricious: The stage "confirm:pick@test" failed: output/decisions/pick/${name}: ${line}\n`,
          ],
        );
        // What was put there: a record has more bytes.
        assert.equal((await lstat(join(own, name))).size, size);
      },
    ),
);

void test.each(
  [
    { setting: 'log.showRoot', value: 'false' },
    { setting: 'diff.relative', value: 'true' },
    { setting: 'log.showSignature', value: 'true' },
  ],
  ({ setting, value }) =>
    test(
      `a record that only the first commit holds, outside the root, refuses confirm of a second decision with ${setting}=${value} in the git config`,
      withinLimit,
      async (t) => {
        // Arrange
        await using resources = new AsyncDisposableStack();
        const folder = resources.use(await confirmedRoot(t.signal));
        const { path: store } = resources.use(
          await new TemporaryFiles().directory('capricious-store-'),
        );
        const key = join(store, 'key');
        const made = await new Command(
          'ssh-keygen',
          ['-q', '-t', 'ed25519', '-N', '', '-f', key],
          { env: process.env, clock: globalThis },
        ).run();
        if (made.exitCode !== 0) throw new ExitError('ssh-keygen', made);
        const signer = await readFile(`${key}.pub`, 'utf8');
        await writeFile(join(store, 'signers'), `test@example.com ${signer}`);
        // The root in a folder of the repository, and the record outside it.
        const top = join(store, 'top');
        await cp(folder.path, join(top, 'root'), {
          recursive: true,
          verbatimSymlinks: true,
          filter: (source) => basename(source) !== '.git',
        });
        const record = join(top, folder.record);
        await mkdir(dirname(record), { recursive: true });
        await rename(join(top, 'root', folder.record), record);
        await git(top, 'init', '--quiet');
        for (const [name, to] of [
          ['gpg.format', 'ssh'],
          ['user.signingkey', key],
          ['gpg.ssh.allowedSignersFile', join(store, 'signers')],
          [setting, value],
        ] as const)
          await git(top, 'config', name, to);
        await git(top, 'add', '--all');
        await git(top, 'commit', '--quiet', '--gpg-sign', '--message', 'state');
        const commit = await git(top, 'rev-parse', 'HEAD');
        await rm(record);

        // Act
        const confirmed = await runDecision(
          t.signal,
          'confirm',
          'twin',
          join(top, 'root'),
        );

        // Assert
        assert.deepEqual(
          [confirmed.exitCode, confirmed.stderr],
          [
            1,
            `capricious: The stage "confirm:twin@test" failed: split 'test' of tiny is spent: decision pick confirmed tiny@test at ${commit.slice(0, 12)}; add a new held-out split\n`,
          ],
        );
      },
    ),
);

void test.each(
  [
    {
      named: 'a record',
      from: (record: string) => record,
      to: (record: string) => `${dirname(record)}/?.${basename(record)}`,
    },
    {
      named: "a decision's folder",
      from: (record: string) => dirname(record),
      to: (record: string) => `${dirname(record)}?`,
    },
  ],
  ({ named, from, to }) =>
    test(
      `${named} whose name is no UTF-8 text refuses confirm of a second decision`,
      // The file systems of macOS and Windows take no such name.
      { ...withinLimit, skip: process.platform !== 'linux' },
      async (t) => {
        // Arrange
        await using folder = await confirmedRoot(t.signal);
        const { record } = folder;
        // One byte that begins a character which nothing ends.
        const path = join(folder.path, to(record));
        await rename(
          join(folder.path, from(record)),
          Buffer.from(path.replace('?', '\u{E9}'), 'latin1'),
        );

        // Act
        const confirmed = await runDecision(
          t.signal,
          'confirm',
          'twin',
          folder.path,
        );

        // Assert
        const shown = record
          .replace(from(record), to(record))
          .replace('?', '\u{FFFD}');
        assert.deepEqual(
          [confirmed.exitCode, confirmed.stderr, confirmed.stdout],
          [
            1,
            `capricious: The stage "confirm:twin@test" failed: split 'test' of tiny is spent: decision pick confirmed tiny@test in ${shown}; add a new held-out split\n`,
            runsOfTwin,
          ],
        );
      },
    ),
);
