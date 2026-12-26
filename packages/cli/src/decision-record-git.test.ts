import assert from 'node:assert/strict';
import {
  appendFile,
  mkdir,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { devNull } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

import { TemporaryFiles } from '@zukhruf/fs';
import { test } from '@zukhruf/parameterized-test';
import { Command, ProgramNotFoundError } from '@zukhruf/process';

import { capricious, cli } from './testing/capricious.ts';
import {
  confirmedRoot,
  decisionRoot,
  runDecision,
  withinLimit,
} from './testing/decision-root.ts';
import { git } from './testing/git.ts';

const spent = (where: string) =>
  `capricious: The stage "confirm:twin@test" failed: split 'test' of tiny is spent: decision pick confirmed tiny@test ${where}; add a new held-out split\n`;

async function commitAll(folder: string): Promise<string> {
  await git(folder, 'add', '--all');
  await git(folder, 'commit', '--quiet', '--message', 'state');
  return (await git(folder, 'rev-parse', 'HEAD')).trim();
}

// The root after pick confirmed test. Only the first of two commits holds the
// record, and no reflog names that commit.
async function committedRoot(signal: AbortSignal) {
  await using resources = new AsyncDisposableStack();
  const folder = resources.use(await confirmedRoot(signal));
  const confirmedAt = await commitAll(folder.path);
  await rm(join(folder.path, folder.record));
  const head = await commitAll(folder.path);
  await rm(join(folder.path, '.git/logs'), { recursive: true });
  resources.move();
  return Object.assign(folder, { confirmedAt, head });
}

type Committed = Awaited<ReturnType<typeof committedRoot>>;

// Each gives the environment of the bin; the store is an empty folder outside
// the repository.
const inHistory: readonly {
  readonly scene: string;
  readonly arrange: (
    folder: Committed,
    store: string,
  ) => Promise<NodeJS.ProcessEnv>;
}[] = [
  {
    scene: 'GIT_LITERAL_PATHSPECS=1',
    arrange: () => Promise.resolve({ GIT_LITERAL_PATHSPECS: '1' }),
  },
  {
    scene: 'GIT_COMMON_DIR of another repository',
    arrange: async (_, store) => {
      await git(store, 'init', '--quiet');
      return { GIT_COMMON_DIR: join(store, '.git') };
    },
  },
  {
    scene: 'GIT_OBJECT_DIRECTORY of another repository',
    arrange: async (_, store) => {
      await git(store, 'init', '--quiet');
      return { GIT_OBJECT_DIRECTORY: join(store, '.git/objects') };
    },
  },
  {
    scene: 'GIT_REFERENCE_BACKEND of another repository',
    arrange: async (_, store) => {
      await git(store, 'init', '--quiet');
      return { GIT_REFERENCE_BACKEND: `files://${join(store, '.git')}` };
    },
  },
  {
    scene: 'a GIT_SHALLOW_FILE that cuts the history',
    arrange: async ({ head }, store) => {
      const shallow = join(store, 'shallow');
      await writeFile(shallow, `${head}\n`);
      return { GIT_SHALLOW_FILE: shallow };
    },
  },
  {
    scene: "a graft file of the repository's own that cuts the history",
    arrange: async ({ path, head }) => {
      const grafts = join(path, '.git/info/grafts');
      await mkdir(dirname(grafts), { recursive: true });
      await writeFile(grafts, `${head}\n`);
      return {};
    },
  },
  {
    scene: 'a replace ref that cuts the history',
    arrange: async ({ path, head }) => {
      await git(path, 'replace', '--graft', head);
      return {};
    },
  },
  {
    scene: 'safe.directory in the file of GIT_CONFIG_GLOBAL',
    arrange: async (_, store) => {
      const config = join(store, 'config');
      await writeFile(config, '[safe]\n\tdirectory = *\n');
      return {
        ...(await ofAnotherOwner(store)),
        GIT_CONFIG_GLOBAL: config,
      };
    },
  },
  {
    scene: 'safe.directory in the file of GIT_CONFIG_SYSTEM',
    arrange: async (_, store) => {
      const config = join(store, 'config');
      await writeFile(config, '[safe]\n\tdirectory = *\n');
      return {
        ...(await ofAnotherOwner(store)),
        GIT_CONFIG_NOSYSTEM: '0',
        GIT_CONFIG_SYSTEM: config,
      };
    },
  },
  {
    scene: 'GIT_CONFIG_NOSYSTEM=1 and a system config that git cannot read',
    arrange: async (_, store) => {
      const config = join(store, 'config');
      await writeFile(config, '[safe\n');
      return { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_SYSTEM: config };
    },
  },
  {
    scene: 'safe.directory in GIT_CONFIG_COUNT',
    arrange: async (_, store) => ({
      ...(await ofAnotherOwner(store)),
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'safe.directory',
      GIT_CONFIG_VALUE_0: '*',
    }),
  },
  {
    scene: 'safe.directory as git -c hands it on, in GIT_CONFIG_PARAMETERS',
    arrange: async (_, store) => ({
      ...(await ofAnotherOwner(store)),
      GIT_CONFIG_PARAMETERS: "'safe.directory'='*'",
    }),
  },
];

// With no other config, a git first on the PATH that takes each repository for
// another user's, so git opens it only with safe.directory in the user's
// config. A test cannot own a repository as another user.
async function ofAnotherOwner(store: string): Promise<NodeJS.ProcessEnv> {
  const { PATH = '' } = process.env;
  await writeFile(
    join(store, 'git'),
    `#!/bin/sh\nexport PATH='${PATH}' GIT_TEST_ASSUME_DIFFERENT_OWNER=1\nexec git "$@"\n`,
    { mode: 0o755 },
  );
  return {
    PATH: `${store}${delimiter}${PATH}`,
    GIT_CONFIG_GLOBAL: devNull,
    GIT_CONFIG_NOSYSTEM: '1',
  };
}

void test.each(inHistory, ({ scene, arrange }) =>
  test(
    `a record that only an earlier commit holds refuses confirm of a second decision with ${scene}`,
    withinLimit,
    async (t) => {
      // Arrange
      await using folder = await committedRoot(t.signal);
      await using store = await new TemporaryFiles().directory(
        'capricious-store-',
      );
      const environment = await arrange(folder, store.path);

      // Act
      const { exitCode, stderr } = await runDecision(
        t.signal,
        'confirm',
        'twin',
        folder.path,
        environment,
      );

      // Assert
      assert.deepEqual(
        [exitCode, stderr],
        [1, spent(`at ${folder.confirmedAt.slice(0, 12)}`)],
      );
    },
  ),
);

// Puts the root in a partial clone, which lacks the files of the commits, the
// record too. Gives the repository that has them.
async function inPartialClone(root: string, store: string): Promise<string> {
  const origin = join(store, 'origin.git');
  await rename(join(root, '.git'), origin);
  await appendFile(
    join(origin, 'config'),
    '[uploadpack]\n\tallowFilter = true\n\tallowAnySHA1InWant = true\n',
  );
  const from = `file://${origin}`;
  await git(store, 'clone', '-qn', '--filter=blob:none', from, 'clone');
  await rename(join(store, 'clone/.git'), join(root, '.git'));
  return origin;
}

// Each makes a remote of the origin that git reaches only with the environment
// that it gives.
async function overSsh(
  root: string,
  store: string,
  origin: string,
): Promise<NodeJS.ProcessEnv> {
  await git(root, 'remote', 'set-url', 'origin', 'ssh://127.0.0.1:1/origin');
  const ssh = join(store, 'ssh');
  await writeFile(ssh, `#!/bin/sh\nexec git upload-pack '${origin}'\n`, {
    mode: 0o755,
  });
  return { GIT_SSH_COMMAND: ssh };
}

async function overExt(
  root: string,
  _: string,
  origin: string,
): Promise<NodeJS.ProcessEnv> {
  const url = `ext::git upload-pack ${origin}`;
  await git(root, 'remote', 'set-url', 'origin', url);
  return { GIT_ALLOW_PROTOCOL: 'ext' };
}

void test.each(
  [
    {
      command: 'plan',
      variable: 'GIT_SSH_COMMAND',
      lead: overSsh,
      answer: () => [0, ''],
    },
    {
      command: 'confirm',
      variable: 'GIT_SSH_COMMAND',
      lead: overSsh,
      answer: (where: string) => [1, spent(where)],
    },
    {
      command: 'confirm',
      variable: 'GIT_ALLOW_PROTOCOL',
      lead: overExt,
      answer: (where: string) => [1, spent(where)],
    },
  ] as const,
  ({ command, variable, lead, answer }) =>
    test(
      `${command} of a second decision reads a record that only an earlier commit holds, in a partial clone whose remote only ${variable} leads to`,
      withinLimit,
      async (t) => {
        // Arrange
        await using folder = await committedRoot(t.signal);
        await using store = await new TemporaryFiles().directory(
          'capricious-store-',
        );
        const origin = await inPartialClone(folder.path, store.path);
        const environment = await lead(folder.path, store.path, origin);

        // Act
        const { exitCode, stderr } = await runDecision(
          t.signal,
          command,
          'twin',
          folder.path,
          environment,
        );

        // Assert
        assert.deepEqual(
          [exitCode, stderr],
          answer(`at ${folder.confirmedAt.slice(0, 12)}`),
        );
      },
    ),
);

// Why this machine lets the user mount nothing in a namespace of their own, as
// macOS, which has none, or undefined when it does.
async function mountRefusal(folder: string): Promise<string | undefined> {
  try {
    const tried = await new Command(
      'unshare',
      ['-rm', 'mount', '-t', 'tmpfs', 'tmpfs', folder],
      { env: process.env, clock: globalThis },
    ).run();
    return tried.exitCode === 0 ? undefined : tried.stderr.trim();
  } catch (error) {
    if (error instanceof ProgramNotFoundError) return error.message;
    throw error;
  }
}

void test(
  'a record that only an earlier commit holds refuses confirm of a second decision when the root is on another mount than the top of its repository',
  withinLimit,
  async (t) => {
    // Arrange: the files of the root are copied to a file system of its own,
    // which only the shell and the bin it becomes see.
    await using folder = await committedRoot(t.signal);
    const names = await readdir(folder.path);
    const root = join(folder.path, 'root');
    await mkdir(root);
    const refusal = await mountRefusal(root);
    if (refusal !== undefined) {
      t.skip(`no private mount namespace: ${refusal}`);
      return;
    }

    // Act
    const { exitCode, stderr } = await new Command(
      'unshare',
      [
        '-rm',
        'sh',
        '-c',
        'mount -t tmpfs tmpfs "$ROOT" && cp -a "$@" "$ROOT" && exec "$NODE" "$CLI" confirm twin --root "$ROOT"',
        'sh',
        ...names
          .filter((name) => name !== '.git' && name !== 'output')
          .map((name) => join(folder.path, name)),
      ],
      {
        env: {
          ...process.env,
          ROOT: root,
          NODE: process.execPath,
          CLI: cli,
        },
        clock: globalThis,
      },
    ).run({ signal: t.signal });

    // Assert
    assert.deepEqual(
      [exitCode, stderr],
      [1, spent(`at ${folder.confirmedAt.slice(0, 12)}`)],
    );
  },
);

void test.each(
  [
    {
      scene: 'GIT_DIR, as git sets it for a hook',
      environment: (top: string) => ({ GIT_DIR: join(top, '.git') }),
    },
    {
      scene: 'GIT_WORK_TREE at the root',
      environment: (top: string) => ({ GIT_WORK_TREE: join(top, 'root') }),
    },
    {
      scene: 'GIT_CEILING_DIRECTORIES at the top of the repository',
      environment: (top: string) => ({ GIT_CEILING_DIRECTORIES: top }),
    },
  ],
  ({ scene, environment }) =>
    test(
      `a record that no commit holds, outside a root below the top, refuses confirm of a second decision with ${scene}`,
      withinLimit,
      async (t) => {
        // Arrange: all but the repository and the record goes down a folder.
        await using folder = await confirmedRoot(t.signal);
        const names = await readdir(folder.path);
        const root = join(folder.path, 'root');
        await mkdir(root);
        for (const name of names)
          if (name !== '.git' && name !== 'output')
            await rename(join(folder.path, name), join(root, name));

        // Act
        const { exitCode, stderr } = await runDecision(
          t.signal,
          'confirm',
          'twin',
          root,
          environment(folder.path),
        );

        // Assert
        assert.deepEqual([exitCode, stderr], [1, spent(`in ${folder.record}`)]);
      },
    ),
);

const otherRepository = (found: string, named: string) =>
  `capricious: capricious reads the repository that the root's folder is in, which is ${found}, and GIT_DIR names the repository ${named}: unset GIT_DIR, or keep the root in the repository that holds its records\n`;

// Each leaves the repository that holds the record where only GIT_DIR names it,
// and gives the one that the root is in then.
void test.each(
  [
    {
      scene: 'the root is in another repository',
      leave: async (path: string) => {
        await git(path, 'init', '--quiet');
        return join(await realpath(path), '.git');
      },
    },
    {
      scene: 'the root is in no repository',
      leave: () => Promise.resolve('none'),
    },
  ],
  ({ scene, leave }) =>
    test(
      `confirm is refused in one line, before a system runs, when only GIT_DIR names the repository of the record and ${scene}`,
      withinLimit,
      async (t) => {
        // Arrange
        await using folder = await committedRoot(t.signal);
        await using store = await new TemporaryFiles().directory(
          'capricious-store-',
        );
        const named = join(await realpath(store.path), 'records.git');
        await rename(join(folder.path, '.git'), named);
        const found = await leave(folder.path);

        // Act
        const { exitCode, stdout, stderr } = await runDecision(
          t.signal,
          'confirm',
          'twin',
          folder.path,
          { GIT_DIR: named, GIT_WORK_TREE: folder.path },
        );

        // Assert
        assert.deepEqual(
          [exitCode, stdout, stderr],
          [1, '', otherRepository(found, named)],
        );
        assert.deepEqual(await readdir(join(folder.path, 'output/decisions')), [
          'pick',
        ]);
      },
    ),
);

void test(
  'confirm is refused in one line, before a system runs, when the process is in another repository and GIT_DIR=.git names that one, not the one of the root',
  withinLimit,
  async (t) => {
    // Arrange
    await using folder = await committedRoot(t.signal);
    await using other = await new TemporaryFiles().directory(
      'capricious-other-',
    );
    await git(other.path, 'init', '--quiet');

    // Act
    const { exitCode, stdout, stderr } = await new Command(
      process.execPath,
      [cli, 'confirm', 'twin', '--root', folder.path],
      {
        env: { ...process.env, GIT_DIR: '.git' },
        clock: globalThis,
        cwd: other.path,
      },
    ).run({ signal: t.signal });

    // Assert
    const found = join(await realpath(folder.path), '.git');
    const named = join(await realpath(other.path), '.git');
    assert.deepEqual(
      [exitCode, stdout, stderr],
      [1, '', otherRepository(found, named)],
    );
  },
);

const missingRepository = (gitDir: string, folder: string) =>
  `capricious: GIT_DIR is "${gitDir}", which leads to no repository from the folder ${folder}: unset GIT_DIR, or set it to the repository that the root's folder is in\n`;

void test(
  'confirm is refused in one line, before a system runs, when the repository that GIT_DIR names is away, as on a disk that is not mounted, and the root is in no repository',
  withinLimit,
  async (t) => {
    // Arrange
    await using folder = await committedRoot(t.signal);
    const named = join(folder.path, '.git');
    await rm(named, { recursive: true });

    // Act
    const { exitCode, stdout, stderr } = await runDecision(
      t.signal,
      'confirm',
      'twin',
      folder.path,
      { GIT_DIR: named },
    );

    // Assert
    assert.deepEqual(
      [exitCode, stdout, stderr],
      [1, '', missingRepository(named, process.cwd())],
    );
  },
);

void test.each([{ gitDir: '.git' }, { gitDir: '' }], ({ gitDir }) =>
  test(
    `confirm is refused in one line that gives the folder of the process, when GIT_DIR is "${gitDir}" and the process is below the top of the root's repository`,
    withinLimit,
    async (t) => {
      // Arrange
      await using folder = await committedRoot(t.signal);
      const below = join(await realpath(folder.path), 'src');

      // Act
      const { exitCode, stdout, stderr } = await new Command(
        process.execPath,
        [cli, 'confirm', 'twin', '--root', folder.path],
        {
          env: { ...process.env, GIT_DIR: gitDir },
          clock: globalThis,
          cwd: below,
        },
      ).run({ signal: t.signal });

      // Assert
      assert.deepEqual(
        [exitCode, stdout, stderr],
        [1, '', missingRepository(gitDir, below)],
      );
    },
  ),
);

void test.each(
  [
    {
      scene: 'GIT_DIR',
      environment: (other: string) => ({ GIT_DIR: other }),
      refusal: (_: string, found: string, other: string) =>
        otherRepository(found, other),
    },
    {
      scene: 'GIT_REFERENCE_BACKEND',
      environment: (other: string) => ({
        GIT_REFERENCE_BACKEND: `files://${other}`,
      }),
      refusal: (file: string) =>
        `${file} has 1 problem:\n- design.baseline: first@feature is at the branch feature, which moves with each commit: name a commit sha or a tag, or compare first as it runs now with feature by capricious diff <comparison> --at feature, of a comparison that names first\ncapricious: 1 of 1 comparisons do not load\n`,
    },
  ],
  ({ scene, environment, refusal }) =>
    test(
      `compare with a system at a branch, whose run the branch holds, is refused with ${scene} of another repository, which has no such branch`,
      withinLimit,
      async (t) => {
        // Arrange
        await using folder = await decisionRoot();
        await using store = await new TemporaryFiles().directory(
          'capricious-store-',
        );
        await git(store.path, 'init', '--quiet');
        const other = join(await realpath(store.path), '.git');
        const run = await capricious('run', 'tiny-eval', '--root', folder.path);
        assert.equal(run.exitCode, 0, run.stderr);
        await commitAll(folder.path);
        await git(folder.path, 'branch', 'feature');
        const file = join(folder.path, 'src/comparisons/then.ts');
        await mkdir(dirname(file));
        await writeFile(
          file,
          `import evaluation from '../evaluations/tiny-eval.ts';

export default {
  evaluation,
  split: 'dev',
  design: {
    kind: 'many-to-one',
    baseline: { system: 'first', at: 'feature' },
    changes: ['second'],
    primary: 'nDCG@10',
    secondaries: [],
  },
  test: { resamples: 100, seed: 1 },
};
`,
        );

        // Act
        const { exitCode, stdout, stderr } = await new Command(
          process.execPath,
          [cli, 'compare', 'then', '--root', folder.path],
          {
            env: { ...process.env, ...environment(other) },
            clock: globalThis,
          },
        ).run({ signal: t.signal });

        // Assert
        const found = join(await realpath(folder.path), '.git');
        assert.deepEqual(
          [exitCode, stdout, stderr],
          [1, '', refusal(file, found, other)],
        );
      },
    ),
);

void test(
  'GIT_REF_PARANOIA=0 passes over no broken ref, which can have led to a record: confirm of a second decision fails as it does without the variable',
  withinLimit,
  async (t) => {
    // Arrange: a branch names no commit, and the other one lacks the record.
    await using folder = await committedRoot(t.signal);
    const { path, head } = folder;
    const tree = (await git(path, 'rev-parse', `${head}^{tree}`)).trim();
    const alone = await git(path, 'commit-tree', '-m', 'alone', tree);
    await git(path, 'update-ref', 'HEAD', alone.trim());
    await writeFile(join(path, '.git/refs/heads/old'), `${'1'.repeat(40)}\n`);
    await rm(join(path, '.git/logs'), { recursive: true, force: true });
    const confirm = (environment: NodeJS.ProcessEnv) =>
      runDecision(t.signal, 'confirm', 'twin', path, environment);

    // Act
    const without = await confirm({});
    const paranoid = await confirm({ GIT_REF_PARANOIA: '0' });

    // Assert
    assert.deepEqual([without.exitCode, without.stdout], [1, '']);
    assert.match(without.stderr, /refs\/heads\/old/);
    assert.deepEqual(
      [paranoid.exitCode, paranoid.stdout, paranoid.stderr],
      [without.exitCode, without.stdout, without.stderr],
    );
  },
);
