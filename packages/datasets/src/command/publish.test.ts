import assert from 'node:assert/strict';
import {
  appendFile,
  chmod,
  mkdir,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';

import { poll } from '@zukhruf/async';
import { test } from '@zukhruf/parameterized-test';

import { ReleaseLock } from '../index.ts';
import { lockFile } from '../release/release-lock.ts';
import { faqProject } from '../testing/dataset-project.ts';
import { hubProject } from '../testing/hub-project.ts';

const name = 'help-desk-faq';
const repo = `example/${name}`;
const output = `output/${name}`;
const releases = `releases/${name}`;
const lockPath = `${output}/release.lock.json`;

type HubProject = Awaited<ReturnType<typeof hubProject>>;

async function succeed(project: HubProject, ...args: readonly string[]) {
  const run = await project.command(args).run();
  assert.equal(run.exitCode, 0, run.stderr);
  return run.stdout;
}

async function readLock(project: HubProject) {
  return lockFile.parse(JSON.parse(await project.read(lockPath)));
}

async function uploads(project: HubProject) {
  return (await project.calls()).filter(({ args }) => args[0] === 'upload');
}

async function records(project: HubProject) {
  return (await readdir(join(project.path, releases))).filter((file) =>
    file.endsWith('.json'),
  );
}

void test('without --yes the plan says what an upload would do, and nothing is uploaded or recorded', async () => {
  await using project = await hubProject(faqProject);
  await project.hub.create(repo, { private: true });
  await succeed(project, 'build');
  const { release, digest } = await readLock(project);

  const run = await project.command(['publish', name]).run();

  assert.equal(run.exitCode, 0, run.stderr);
  assert.deepEqual(run.stdout.split('\n'), [
    `${name} ${release} -> ${repo} (private)`,
    '  asked: dev 2, test 1',
    `  digest ${digest}`,
    '  7 files to upload, 0 to delete',
    'Nothing is uploaded. Run it again with --yes to publish.',
    '',
  ]);
  assert.deepEqual(await uploads(project), []);
  assert.deepEqual(await records(project), []);
});

void test('with --yes the draft is uploaded with the login of the shell and recorded at its commit, and the next build follows it', async () => {
  await using project = await hubProject(faqProject);
  await project.hub.create(repo, { private: false });
  await succeed(project, 'build');
  const lock = await readLock(project);
  const { release, digest } = lock;

  const run = await project
    .command(['publish', name, '--yes'], {
      HF_ENDPOINT: 'https://huggingface.co/',
      HUGGINGFACE_CO_STAGING: '0',
      HF_TOKEN: 'a-real-token',
    })
    .run();

  assert.equal(run.exitCode, 0, run.stderr);
  const { sha } = await project.hub.info(repo);
  const record = `${releases}/${release}.json`;
  assert.deepEqual(run.stdout.split('\n'), [
    `${name} ${release} -> ${repo} (public)`,
    '  asked: dev 2, test 1',
    `  digest ${digest}`,
    '  7 files to upload, 0 to delete',
    `  published https://huggingface.co/datasets/${repo}/commit/${sha}`,
    `  wrote ${record}: commit it to git`,
    `  a consumer reads ${repo}@${sha}`,
    '',
  ]);
  assert.deepEqual(
    [...(await project.hub.files(repo, sha)).keys()].sort(),
    [
      '.gitattributes',
      'README.md',
      'release.lock.json',
      ...Object.keys(lock.tables),
    ].sort(),
  );
  assert.deepEqual(
    (await uploads(project)).map(({ token }) => token),
    ['a-real-token'],
  );
  assert.equal(
    await project.read(record),
    `${JSON.stringify({ commit: sha, lock }, null, 2)}\n`,
  );

  await succeed(project, 'build');
  const next = await readLock(project);
  assert.equal(next.release, `${release}.2`);
  assert.equal(next.previous, digest);
});

void test('a second release deletes only the files that it dropped, and the files of others stay', async () => {
  await using project = await hubProject(faqProject);
  await project.hub.create(repo, { private: true });
  await project.hub.commit(repo, (files) => files.set('before.md', ''));
  await succeed(project, 'build');
  await succeed(project, 'publish', name, '--yes');
  await project.hub.commit(repo, (files) => files.set('after.md', ''));
  const declaration = 'src/gold/faq/faq.ts';
  const twoSplits = await project.read(declaration);
  const oneSplit = twoSplits.replace(/new Split\(\{ name: 'test'.*\n/, '');
  assert.notEqual(oneSplit, twoSplits);
  await writeFile(join(project.path, declaration), oneSplit);
  await succeed(project, 'build');

  const stdout = await succeed(project, 'publish', name, '--yes');

  assert.deepEqual(stdout.split('\n').slice(3, 6), [
    '  5 files to upload, 2 to delete',
    '  delete queries/asked/test.parquet',
    '  delete qrels/asked/test.parquet',
  ]);
  const { sha } = await project.hub.info(repo);
  assert.deepEqual([...(await project.hub.files(repo, sha)).keys()].sort(), [
    '.gitattributes',
    'README.md',
    'after.md',
    'before.md',
    'corpus.parquet',
    'qrels/asked/dev.parquet',
    'queries/asked/dev.parquet',
    'release.lock.json',
  ]);
  assert.equal((await records(project)).length, 2);
});

void test('the plan of a first release names each file of the repository that it replaces', async () => {
  await using project = await hubProject(faqProject);
  await project.hub.create(repo, { private: true });
  await project.hub.commit(repo, (files) =>
    files
      .set('README.md', btoa('of others'))
      .set('corpus.parquet', btoa('of others'))
      .set('notes.md', btoa('of others')),
  );
  await succeed(project, 'build');

  const stdout = await succeed(project, 'publish', name);

  assert.deepEqual(stdout.split('\n').slice(3), [
    '  7 files to upload, 0 to delete',
    '  replace README.md',
    '  replace corpus.parquet',
    'Nothing is uploaded. Run it again with --yes to publish.',
    '',
  ]);
});

void test('the plan of a later release names a README.md that was changed after the newest release', async () => {
  await using project = await hubProject(faqProject);
  await project.hub.create(repo, { private: true });
  await succeed(project, 'build');
  const { release } = await readLock(project);
  await publishAndBuild(project);
  const unchanged = await succeed(project, 'publish', name);
  await project.hub.commit(repo, (files) =>
    files.set('README.md', btoa('edited on the website')),
  );

  const changed = await succeed(project, 'publish', name);

  const count = '  7 files to upload, 0 to delete';
  const end = ['Nothing is uploaded. Run it again with --yes to publish.', ''];
  assert.deepEqual(unchanged.split('\n').slice(3), [count, ...end]);
  assert.deepEqual(changed.split('\n').slice(3), [
    count,
    `  replace README.md, which was changed after ${release}`,
    ...end,
  ]);
});

void test('a file that is not of the build stays at home, and the release is right', async () => {
  await using project = await hubProject(faqProject);
  await project.hub.create(repo, { private: true });
  await succeed(project, 'build');
  await writeFile(join(project.path, output, 'queries/.notes'), 'private');

  await succeed(project, 'publish', name, '--yes');

  const { tables } = await readLock(project);
  const { sha } = await project.hub.info(repo);
  assert.deepEqual(
    [...(await project.hub.files(repo, sha)).keys()].sort(),
    [
      '.gitattributes',
      'README.md',
      'release.lock.json',
      ...Object.keys(tables),
    ].sort(),
  );
  assert.equal((await records(project)).length, 1);
});

void test('a draft that changes while hf runs is uploaded as it was checked', async () => {
  await using project = await hubProject(faqProject);
  await project.hub.create(repo, { private: true });
  await succeed(project, 'build');
  const card = await project.read(`${output}/README.md`);

  const run = await project
    .command(['publish', name, '--yes'], {
      HF_FAULT: 'the draft changes before the upload reads it',
    })
    .run();

  assert.equal(run.exitCode, 0, run.stderr);
  assert.equal(await project.read(`${output}/README.md`), `${card}changed`);
  const { sha } = await project.hub.info(repo);
  const files = await project.hub.files(repo, sha);
  assert.equal(files.get('README.md'), Buffer.from(card).toString('base64'));
  assert.equal(files.has('late.txt'), false);
  assert.equal((await records(project)).length, 1);
});

void test('after a stop between the upload and the record, the same command writes the record of the uploaded commit', async () => {
  await using project = await hubProject(faqProject);
  await project.hub.create(repo, { private: true });
  await succeed(project, 'build');
  const stopped = await project
    .command(['publish', name, '--yes'], {
      HF_FAULT: 'server is away after the upload',
    })
    .run();
  assert.equal(stopped.exitCode, 1);
  assert.equal(
    stopped.stderr,
    `capricious-datasets: ${name}: the upload is done but cannot be read back, so no record is written: run the same command again, before another build: hf datasets info ended (exit code 1): Error: the server is away\n`,
  );
  assert.deepEqual(await records(project), []);
  const { sha } = await project.hub.info(repo);

  const stdout = await succeed(project, 'publish', name, '--yes');

  const lock = await readLock(project);
  assert.ok(!stdout.includes('replace'), stdout);
  assert.ok(stdout.endsWith(`  a consumer reads ${repo}@${sha}\n`), stdout);
  assert.equal(
    await project.read(`${releases}/${lock.release}.json`),
    `${JSON.stringify({ commit: sha, lock }, null, 2)}\n`,
  );
});

void test('a draft that is published already is named with its commit, and hf is not asked', async () => {
  await using project = await hubProject(faqProject);
  await project.hub.create(repo, { private: true });
  await succeed(project, 'build');
  await succeed(project, 'publish', name, '--yes');
  const { release } = await readLock(project);
  const before = await project.calls();

  const stdout = await succeed(project, 'publish', name, '--yes');

  const { sha } = await project.hub.info(repo);
  assert.equal(stdout, `${name} ${release} is published: ${repo}@${sha}\n`);
  assert.deepEqual(await project.calls(), before);
});

void test('a server that stores another file than it got gets no record', async () => {
  await using project = await hubProject(faqProject);
  await project.hub.create(repo, { private: true });
  await succeed(project, 'build');

  const run = await project
    .command(['publish', name, '--yes'], {
      HF_FAULT: 'upload stores another README.md',
    })
    .run();

  const { sha } = await project.hub.info(repo);
  assert.equal(run.exitCode, 1);
  assert.equal(
    run.stderr,
    `capricious-datasets: ${name}: ${repo}@${sha} does not hold what was uploaded (README.md), so no record is written: run the same command again, before another build\n`,
  );
  assert.deepEqual(await records(project), []);
});

void test('an upload that fails gives the words of hf, and no record', async () => {
  await using project = await hubProject(faqProject);
  await project.hub.create(repo, { private: true });
  await succeed(project, 'build');

  const run = await project
    .command(['publish', name, '--yes'], { HF_FAULT: 'upload fails' })
    .run();

  assert.equal(run.exitCode, 1);
  assert.equal(
    run.stderr,
    `capricious-datasets: ${name}: hf upload ended (exit code 1): Error: the server refused it\n`,
  );
  assert.deepEqual(await records(project), []);
});

void test('a record that another run wrote during the upload stays', async () => {
  await using project = await hubProject(faqProject);
  await project.hub.create(repo, { private: true });
  await succeed(project, 'build');
  const { release } = await readLock(project);

  const run = await project
    .command(['publish', name, '--yes'], {
      HF_FAULT: 'another run writes the record',
    })
    .run();

  const { sha } = await project.hub.info(repo);
  const record = `${releases}/${release}.json`;
  assert.equal(run.exitCode, 1);
  assert.equal(
    run.stderr,
    `capricious-datasets: ${name}: the upload is done, and another run wrote ${record} in the meantime, which stays: compare it with ${repo}@${sha}\n`,
  );
  assert.equal(await project.read(record), 'of another run');
});

void test('a record that cannot be written says that the upload is done, and the same command writes it later', async () => {
  await using project = await hubProject(faqProject);
  await project.hub.create(repo, { private: true });
  await succeed(project, 'build');
  const { release } = await readLock(project);
  const folder = join(project.path, releases);
  await chmod(folder, 0o555);
  try {
    const run = await project.command(['publish', name, '--yes']).run();

    const { sha } = await project.hub.info(repo);
    assert.equal(run.exitCode, 1);
    const said = `capricious-datasets: ${name}: the upload is done at ${repo}@${sha}, but no record is written: run the same command again, before another build: EACCES: permission denied`;
    assert.equal(run.stderr.slice(0, said.length), said);
    assert.deepEqual(await records(project), []);
  } finally {
    await chmod(folder, 0o755);
  }

  await succeed(project, 'publish', name, '--yes');

  assert.deepEqual(await records(project), [`${release}.json`]);
});

const buildFirst = 'run capricious-datasets build first';

async function publishAndBuild(project: HubProject) {
  await succeed(project, 'publish', name, '--yes');
  await succeed(project, 'build');
}

async function commitOtherLock({ hub }: HubProject) {
  await hub.commit(repo, (files) => files.set('release.lock.json', btoa('{}')));
}

async function unrecorded({ hub }: HubProject) {
  const { sha } = await hub.info(repo);
  return `${repo}@${sha} holds a release that ${releases} has no record of: take the record from git, and run capricious-datasets build again; when no machine has it, see 'A release that no record names' in the README of @capricious/datasets`;
}

type Refusal = {
  readonly why: string;
  /** What happens after the build, and before the command. */
  readonly arrange: (project: HubProject) => Promise<void>;
  readonly env: Readonly<Record<string, string>>;
  readonly message: (project: HubProject) => Promise<string>;
};

const refusals: readonly Refusal[] = [
  {
    why: 'HF_ENDPOINT names another server',
    arrange: async () => {},
    env: { HF_ENDPOINT: 'https://huggingface.co.example.com' },
    message: async () =>
      'HF_ENDPOINT is "https://huggingface.co.example.com", and publish uploads to https://huggingface.co alone: unset it, or run capricious-datasets stage for a trial',
  },
  {
    why: 'HUGGINGFACE_CO_STAGING names the staging server',
    arrange: async () => {},
    env: { HUGGINGFACE_CO_STAGING: '1' },
    message: async () =>
      'HUGGINGFACE_CO_STAGING is "1", and publish uploads to https://huggingface.co alone: unset it, or run capricious-datasets stage for a trial',
  },
  {
    why: 'the dataset is not built',
    arrange: ({ path }) => rm(join(path, output), { recursive: true }),
    env: {},
    message: async () => `it is not built: ${buildFirst}`,
  },
  {
    why: 'the lock was edited',
    arrange: async (project) => {
      const lock = await readLock(project);
      await writeFile(
        join(project.path, lockPath),
        JSON.stringify({ ...lock, release: '2020-01-01' }),
      );
    },
    env: {},
    message: async () =>
      `${lockPath} is not as the build wrote it: ${buildFirst}`,
  },
  {
    why: 'files of the draft were edited and removed',
    arrange: async ({ path }) => {
      await appendFile(join(path, output, 'README.md'), 'edited');
      await rm(join(path, output, 'corpus.parquet'));
    },
    env: {},
    message: async () =>
      `${output} is not as the build wrote it (README.md is changed, corpus.parquet is missing): ${buildFirst}`,
  },
  {
    why: 'a record came after the build',
    arrange: async (project) => {
      const { digest: _, ...content } = await readLock(project);
      const lock = new ReleaseLock({ ...content, release: '2020-01-01' });
      await writeFile(
        join(project.path, releases, '2020-01-01.json'),
        JSON.stringify({ commit: 'a'.repeat(40), lock }),
      );
    },
    env: {},
    message: async () =>
      `the draft was built without 2020-01-01, the newest release of ${releases}: ${buildFirst}`,
  },
  {
    why: 'the draft is of older data than the newest record',
    arrange: async (project) => {
      const { digest: _, ...content } = await readLock(project);
      await new ReleaseLock({ ...content, release: '9999-01-01' }).write(
        join(project.path, lockPath),
      );
      await succeed(project, 'publish', name, '--yes');
      await succeed(project, 'build', '--no-refresh');
    },
    env: {},
    message: async (project) => {
      const { release } = await readLock(project);
      return `the draft ${release} is of older data than 9999-01-01, the newest release of ${releases}: run capricious-datasets build with a refresh first`;
    },
  },
  {
    why: 'the record that the draft follows is gone',
    arrange: async (project) => {
      await publishAndBuild(project);
      for (const record of await records(project))
        await rm(join(project.path, releases, record));
    },
    env: {},
    message: async () =>
      `the draft was built after a release that ${releases} does not have: take its record from git, or ${buildFirst}`,
  },
  {
    why: 'the repository is not there',
    arrange: ({ path }) =>
      rm(join(path, 'hub/repositories'), { recursive: true }),
    env: {},
    message: async () =>
      `hf datasets info ended (exit code 1): Error: Dataset '${repo}' not found.\nif the repository is not there, make a private one first: hf repos create ${repo} --repo-type dataset --private`,
  },
  {
    why: 'the repository has another name now',
    arrange: ({ hub }) => hub.rename(repo, 'example/renamed'),
    env: {},
    message: async () =>
      `${repo} is example/renamed on Hugging Face now: name that repo in the declaration`,
  },
  {
    why: 'the head has a release, and there is no record',
    arrange: commitOtherLock,
    env: {},
    message: unrecorded,
  },
  {
    why: 'the head has another release than the newest record',
    arrange: async (project) => {
      await publishAndBuild(project);
      await commitOtherLock(project);
    },
    env: {},
    message: unrecorded,
  },
];

void test.each(refusals, ({ why, arrange, env, message }) =>
  test(`nothing is uploaded when ${why}, and one message says why`, async () => {
    await using project = await hubProject(faqProject);
    await project.hub.create(repo, { private: true });
    await succeed(project, 'build');
    await arrange(project);
    const before = [await uploads(project), await records(project)];

    const run = await project.command(['publish', name, '--yes'], env).run();

    assert.equal(run.exitCode, 1);
    assert.equal(run.stdout, '');
    assert.equal(
      run.stderr,
      `capricious-datasets: ${name}: ${await message(project)}\n`,
    );
    assert.deepEqual([await uploads(project), await records(project)], before);
  }),
);

void test('a head that lost the release of the newest record is refused, with the commit that has it', async () => {
  await using project = await hubProject(faqProject);
  await project.hub.create(repo, { private: true });
  await succeed(project, 'build');
  const { release } = await readLock(project);
  await publishAndBuild(project);
  const { sha: commit } = await project.hub.info(repo);
  const head = await project.hub.commit(repo, (files) =>
    files.delete('release.lock.json'),
  );

  const run = await project.command(['publish', name, '--yes']).run();

  assert.equal(run.exitCode, 1);
  assert.equal(
    run.stderr,
    `capricious-datasets: ${name}: ${repo}@${head} has no release.lock.json, and ${releases} has the release ${release}: put the files of ${repo}@${commit} back first\n`,
  );
  assert.equal((await uploads(project)).length, 1);
});

void test.each(
  [
    { args: ['publish'], message: 'publish takes the name of one dataset' },
    {
      args: ['publish', name, 'other'],
      message: 'publish takes the name of one dataset',
    },
    {
      args: ['publish', 'faq'],
      message: `the project has no dataset faq; it has: ${name}`,
    },
    {
      args: ['publish', name, '--no-refresh'],
      message: '--no-refresh belongs to build alone',
    },
    { args: ['build', '--yes'], message: '--yes belongs to publish alone' },
    { args: ['stage', '--yes'], message: '--yes belongs to publish alone' },
  ],
  ({ args, message }) =>
    test(`${args.join(' ')} is a wrong command line`, async () => {
      await using project = await hubProject(faqProject);

      const run = await project.command(args).run();

      assert.equal(run.exitCode, 2);
      assert.equal(run.stdout, '');
      assert.ok(
        run.stderr.startsWith(`capricious-datasets: ${message}\n\nUsage: `),
        run.stderr,
      );
      assert.deepEqual(await project.calls(), []);
    }),
);

void test.each(
  [
    { fault: 'upload hangs', command: 'upload' },
    { fault: 'download hangs', command: 'download' },
  ] as const,
  ({ fault, command }) =>
    test(`SIGINT ends the ${command} that runs and the command, and no record and no copy of the draft stays`, async (t) => {
      await using project = await hubProject(faqProject);
      await project.hub.create(repo, { private: true });
      await succeed(project, 'build');
      const temporary = join(project.path, 'temporary');
      await mkdir(temporary);
      await using running = await project
        .command(['publish', name, '--yes'], {
          HF_FAULT: fault,
          TMPDIR: temporary,
        })
        .start();
      const { pid } = await poll(
        async () =>
          (await project.calls()).find(({ args }) => args[0] === command),
        { interval: 20, signal: t.signal, clock: globalThis },
      );

      running.signal('SIGINT');
      const end = await running.ended;

      assert.deepEqual(end, { signal: 'SIGINT' });
      assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
      assert.deepEqual(await readdir(temporary), []);
      assert.deepEqual(await records(project), []);
    }),
);
