import assert from 'node:assert/strict';
import { chmod, lstat, mkdir, readFile, rm, symlink } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { test } from '@testrig/parameterized';
import { TemporaryFiles } from '@zukhruf/fs';
import { Command } from '@zukhruf/process';

import { FileContentError, openRoot } from './index.ts';

const nodeModules = fileURLToPath(
  new URL('../../../node_modules', import.meta.url),
);

// The decision pick between two names of one system, whose held-out split is
// test. People graded each pair, so its confirm needs no judge.
const files = {
  'package.json': '{"type":"module","private":true}\n',
  'data/corpus.jsonl': '{"_id":"d1","title":"","text":"apple pie"}\n',
  'data/queries.jsonl':
    '{"_id":"q1","text":"apple"}\n{"_id":"q2","text":"pie"}\n',
  'data/qrels/dev.tsv': 'query-id\tcorpus-id\tscore\nq1\td1\t1\n',
  'data/qrels/test.tsv': 'query-id\tcorpus-id\tscore\nq2\td1\t1\n',
  'src/collections/tiny.ts': `import { fileURLToPath } from 'node:url';
import { BeirLayout } from '@capricious/collections';
import { DirFileSystem } from '@zukhruf/fs';
import { CollectionLoader, HumanGrades } from '@capricious/declarations/collection';

export default new CollectionLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  (split) => new BeirLayout({ split }),
  new HumanGrades({ relevance: 'binary', relevanceLevel: 1 }),
  { ignoreIdenticalIds: false, splits: ['dev', 'test'] },
);
`,
  'src/systems/first.ts': `export default async function first() {
  return {
    unavailable: [],
    retrieve: async () => ({
      passages: [{ passage: { id: 'd1', source: 'd1', content: '' } }],
      failures: new Map(),
    }),
  };
}
`,
  'src/evaluations/tiny-eval.ts': `import { NormalizedDcg } from '@zukhruf/evals/ranking';
import tiny from '../collections/tiny.ts';
import first from '../systems/first.ts';

export default {
  collection: tiny,
  systems: { first, second: first },
  depth: 1,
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
  test: { resamples: 100, seed: 1 },
};
`,
};

async function run(command: string, ...args: string[]): Promise<void> {
  const { exitCode, stderr } = await new Command(command, args, {
    env: process.env,
    clock: globalThis,
  }).run();
  assert.equal(exitCode, 0, stderr);
}

void test.each(
  [
    {
      entry: 'a folder',
      make: async (record: string) => {
        await mkdir(record);
      },
    },
    {
      entry: 'a link to a named pipe',
      make: async (record: string, root: string) => {
        const pipe = join(root, 'pipe');
        await run('mkfifo', pipe);
        await symlink(pipe, record);
      },
      options: { skip: process.platform === 'win32' },
    },
  ],
  ({ entry, make, options = {} }) =>
    test(
      `plan gives a Blocked of a held-out split while ${entry} is in place of its decision record, and its reason is a FileContentError that names the record`,
      options,
      async () => {
        // Arrange: only the confirm tells the path of the record.
        await using folder = await new TemporaryFiles().directory('ledger-', {
          files,
        });
        await symlink(
          nodeModules,
          join(folder.path, 'node_modules'),
          'junction',
        );
        await run('git', 'init', '--quiet', folder.path);
        const confirming = await openRoot(folder.path);
        const events = await Array.fromAsync(
          confirming.confirm(
            'pick',
            { workers: 1, concurrency: 1 },
            new AbortController().signal,
          ),
        );
        const written = events.find(({ type }) => type === 'record-written');
        assert.equal(written?.type, 'record-written');
        await rm(written.path);
        await make(written.path, folder.path);
        const root = await openRoot(folder.path);

        // Act
        const plan = await root.plan({ kind: 'root' }, 'estimate');

        // Assert
        const record = `output/decisions/pick/${basename(written.path)}`;
        const [blocked, ...others] = plan.blocked;
        assert.deepEqual(others, []);
        assert.equal(blocked?.stage, 'confirm:pick@test');
        assert.ok(blocked.reason instanceof FileContentError);
        assert.equal(blocked.reason.file, record);
        assert.ok(
          blocked.reason.message.startsWith(
            `${record}: does not read as a decision record`,
          ),
          blocked.reason.message,
        );
      },
    ),
);

void test(
  'a confirm whose committed record is a file that the user has no permission to read rejects with a FileContentError that names the file, and leaves the file as it is',
  { skip: process.platform === 'win32' || process.getuid?.() === 0 },
  async () => {
    // Arrange
    await using folder = await new TemporaryFiles().directory('ledger-', {
      files,
    });
    await symlink(nodeModules, join(folder.path, 'node_modules'), 'junction');
    await run('git', 'init', '--quiet', folder.path);
    const confirming = await openRoot(folder.path);
    const events = await Array.fromAsync(
      confirming.confirm(
        'pick',
        { workers: 1, concurrency: 1 },
        new AbortController().signal,
      ),
    );
    const written = events.find(({ type }) => type === 'record-written');
    assert.equal(written?.type, 'record-written');
    const { path } = written;
    await run('git', '-C', folder.path, 'add', '--', path);
    await run(
      'git',
      '-C',
      folder.path,
      '-c',
      'user.name=test',
      '-c',
      'user.email=test@example.com',
      'commit',
      '--quiet',
      '--message',
      'record',
    );
    const text = await readFile(path, 'utf8');
    await chmod(path, 0);
    const before = await lstat(path);
    const root = await openRoot(folder.path);

    // Act
    const confirmed = Array.fromAsync(
      root.confirm(
        'pick',
        { workers: 1, concurrency: 1 },
        new AbortController().signal,
      ),
    );

    // Assert
    const record = `output/decisions/pick/${basename(path)}`;
    await assert.rejects(confirmed, (error) => {
      assert.ok(error instanceof FileContentError);
      assert.equal(error.file, record);
      assert.equal(
        error.message,
        `${record}: this split's record cannot be read, as you have no permission to read it: give yourself the permission, or move it away`,
      );
      return true;
    });
    const after = await lstat(path);
    assert.deepEqual([after.ino, after.mode], [before.ino, before.mode]);
    await chmod(path, 0o600);
    assert.equal(await readFile(path, 'utf8'), text);
  },
);
