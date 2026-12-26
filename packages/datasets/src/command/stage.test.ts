import assert from 'node:assert/strict';
import { readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { poll } from '@zukhruf/async';
import { test } from '@zukhruf/parameterized-test';

import { lockFile } from '../release/release-lock.ts';
import { faqProject, goldFolder } from '../testing/dataset-project.ts';
import { hubImage, trialProject } from '../testing/trial-project.ts';

const twoDatasets = { ...faqProject, ...goldFolder('second') };

async function build(project: Awaited<ReturnType<typeof trialProject>>) {
  const run = await project.command(['build']).run();
  assert.equal(run.exitCode, 0, run.stderr);
}

async function printed(root: string, address: string, dataset: string) {
  const { release, digest } = lockFile.parse(
    JSON.parse(
      await readFile(
        join(root, 'output', dataset, 'release.lock.json'),
        'utf8',
      ),
    ),
  );
  return {
    release,
    lines: [
      dataset,
      `  release ${release}, digest ${digest}`,
      `  ${address}/datasets/example/${dataset}/commit/abc`,
    ],
  };
}

void test('stage starts the trial server and uploads the draft of each dataset to it, whatever server or proxy the shell names, and only a dataset that was there before loses its old files', async () => {
  await using project = await trialProject(twoDatasets, {
    staged: ['example/help-desk-second'],
  });
  await build(project);

  const run = await project
    .command(['stage'], {
      HF_ENDPOINT: 'https://huggingface.co',
      HF_TOKEN: 'a-real-token',
      HUGGINGFACE_CO_STAGING: '1',
      HF_HUB_DISABLE_XET: '0',
      HF_HUB_OFFLINE: '1',
      HF_HUB_DISABLE_IMPLICIT_TOKEN: '1',
      HTTP_PROXY: 'http://proxy.invalid:3128',
      no_proxy: 'example.com',
    })
    .run();

  assert.equal(run.stderr, '');
  assert.equal(run.exitCode, 0);
  const faq = await printed(project.path, project.address, 'help-desk-faq');
  const second = await printed(
    project.path,
    project.address,
    'help-desk-second',
  );
  assert.deepEqual(run.stdout.split('\n'), [
    `started the trial server at ${project.address}`,
    ...faq.lines,
    ...second.lines,
    '2 staged, 0 failed',
    '',
  ]);
  const cwd = await realpath(project.path);
  assert.deepEqual(
    (await project.uploads()).map(({ pid: _, ...upload }) => upload),
    [
      { name: 'help-desk-faq', release: faq.release, old: [] },
      {
        name: 'help-desk-second',
        release: second.release,
        old: ['--delete', '*'],
      },
    ].map(({ name, release, old }) => ({
      args: [
        'upload',
        `example/${name}`,
        `output/${name}`,
        '.',
        '--repo-type',
        'dataset',
        ...old,
        '--commit-message',
        release,
        '--format',
        'quiet',
      ],
      cwd,
      files: [
        'README.md',
        'corpus.parquet',
        'qrels',
        'queries',
        'release.lock.json',
      ],
      env: {
        HF_ENDPOINT: project.address,
        HF_TOKEN: 'dataset-hub-local',
        HUGGINGFACE_CO_STAGING: '0',
        HF_HUB_DISABLE_XET: '1',
        HF_HUB_OFFLINE: '0',
        HF_HUB_DISABLE_IMPLICIT_TOKEN: '0',
        NO_PROXY: '127.0.0.1',
        no_proxy: '127.0.0.1',
      },
    })),
  );
  assert.deepEqual(
    (await readdir(join(project.path, 'releases'), { recursive: true })).sort(),
    [
      'help-desk-faq',
      'help-desk-faq/.gitkeep',
      'help-desk-second',
      'help-desk-second/.gitkeep',
    ],
  );
});

void test('a new trial server is on loopback alone, keeps its data in a named volume and starts again with the engine', async () => {
  await using project = await trialProject(faqProject);
  await build(project);

  const run = await project.command(['stage']).run();

  assert.equal(run.exitCode, 0, run.stderr);
  assert.deepEqual(
    project.requests.find(({ body }) => body !== undefined),
    {
      request: 'POST /containers/create?name=capricious-dataset-hub',
      body: {
        Image: hubImage,
        Env: ['REGISTRY_ADMIN_TOKEN=dataset-hub-local'],
        ExposedPorts: { '8080/tcp': {} },
        HostConfig: {
          Mounts: [
            {
              Type: 'volume',
              Source: 'capricious-dataset-hub',
              Target: '/data',
            },
          ],
          PortBindings: {
            '8080/tcp': [{ HostIp: '127.0.0.1', HostPort: '18182' }],
          },
          RestartPolicy: { Name: 'unless-stopped' },
        },
      },
    },
  );
});

void test('a name uploads only its dataset, to the trial server that runs already', async () => {
  await using project = await trialProject(twoDatasets, {
    container: { id: 'old', image: hubImage, running: true },
  });
  await build(project);

  const run = await project.command(['stage', 'help-desk-second']).run();

  assert.equal(run.exitCode, 0, run.stderr);
  const { lines } = await printed(
    project.path,
    project.address,
    'help-desk-second',
  );
  assert.deepEqual(run.stdout.split('\n'), [
    ...lines,
    '1 staged, 0 failed',
    '',
  ]);
  assert.deepEqual(
    (await project.uploads()).map(({ args }) => args[1]),
    ['example/help-desk-second'],
  );
  assert.deepEqual(
    project.requests
      .map(({ request }) => request)
      .filter((request) => !request.startsWith('GET ')),
    [
      'POST /containers/create?name=capricious-dataset-hub',
      'POST /containers/old/start',
    ],
  );
});

void test('a trial server of another image is replaced, and its volume stays', async () => {
  await using project = await trialProject(faqProject, {
    container: {
      id: 'old',
      image: 'ghcr.io/model-delivery/registry:0.8.0',
      running: true,
    },
  });
  await build(project);

  const run = await project.command(['stage']).run();

  assert.equal(run.exitCode, 0, run.stderr);
  assert.match(run.stdout, /^started the trial server at /);
  assert.deepEqual(
    project.requests
      .map(({ request }) => request)
      .filter((request) => !request.startsWith('GET ')),
    [
      'POST /containers/create?name=capricious-dataset-hub',
      // No v=true, which removes volumes, and no DELETE of a volume.
      'DELETE /containers/old?force=true',
      'POST /containers/create?name=capricious-dataset-hub',
      'POST /containers/new-1/start',
    ],
  );
});

void test('an image that the engine does not have is pulled, and the output says so', async () => {
  await using project = await trialProject(faqProject, { images: [] });
  await build(project);

  const run = await project.command(['stage']).run();

  assert.equal(run.exitCode, 0, run.stderr);
  assert.deepEqual(run.stdout.split('\n').slice(0, 2), [
    `pulling ${hubImage}`,
    `started the trial server at ${project.address}`,
  ]);
  assert.ok(
    project.requests.some(
      ({ request }) => request === `POST /images/create?fromImage=${hubImage}`,
    ),
  );
});

void test('a dataset that is not built is named, and the others are staged', async () => {
  await using project = await trialProject(twoDatasets);
  await build(project);
  await rm(join(project.path, 'output/help-desk-faq'), { recursive: true });

  const run = await project.command(['stage']).run();

  assert.equal(run.exitCode, 1);
  assert.equal(
    run.stderr,
    'capricious-datasets: help-desk-faq: it is not built: run capricious-datasets build first\n',
  );
  assert.match(run.stdout, /\n1 staged, 1 failed\n$/);
  assert.deepEqual(
    (await project.uploads()).map(({ args }) => args[1]),
    ['example/help-desk-second'],
  );
});

void test('no server starts when no dataset that is named has a draft', async () => {
  await using project = await trialProject(twoDatasets);
  await build(project);
  await rm(join(project.path, 'output/help-desk-faq'), { recursive: true });

  const run = await project.command(['stage', 'help-desk-faq']).run();

  assert.equal(run.exitCode, 1);
  assert.equal(run.stdout, '0 staged, 1 failed\n');
  assert.deepEqual(project.requests, []);
  assert.deepEqual(await project.uploads(), []);
});

void test('an upload that fails gives the words of hf, and the next one goes on', async () => {
  await using project = await trialProject(twoDatasets);
  await build(project);

  const run = await project
    .command(['stage'], { HF_FAILS: 'example/help-desk-faq' })
    .run();

  assert.equal(run.exitCode, 1);
  assert.equal(
    run.stderr,
    'capricious-datasets: help-desk-faq: hf upload ended (exit code 1): the server refused example/help-desk-faq\n',
  );
  const second = await printed(
    project.path,
    project.address,
    'help-desk-second',
  );
  assert.deepEqual(run.stdout.split('\n').slice(1), [
    ...second.lines,
    '1 staged, 1 failed',
    '',
  ]);
});

void test.each(
  [
    {
      why: 'no engine answers',
      engine: {},
      env: { DOCKER_HOST: 'unix:///nowhere/engine.sock' },
      message:
        'the trial server did not start, so nothing is uploaded: Cannot connect to the engine at unix:///nowhere/engine.sock.',
    },
    {
      why: 'the engine is on another machine',
      engine: {},
      env: { DOCKER_HOST: 'ssh://nobody@engine.invalid' },
      message:
        'the Docker engine is ssh://nobody@engine.invalid, which publishes the port of the trial server on another machine: select a local engine with DOCKER_HOST or DOCKER_CONTEXT',
    },
    {
      why: 'another program has the port',
      engine: { startError: 'port is already allocated' },
      env: {},
      message:
        'the trial server did not start, so nothing is uploaded: port is already allocated',
    },
    {
      why: 'the container of the name publishes no port',
      engine: {
        container: { id: 'old', image: hubImage, running: true },
        publishes: false,
      },
      env: {},
      message:
        'the container capricious-dataset-hub does not publish its port 8080: remove it with docker rm --force capricious-dataset-hub, and run the command again',
    },
  ],
  ({ why, engine, env, message }) =>
    test(`nothing is uploaded when ${why}, and one message says why`, async () => {
      await using project = await trialProject(faqProject, engine);
      await build(project);

      const run = await project.command(['stage'], env).run();

      assert.equal(run.exitCode, 1);
      assert.equal(run.stdout, '');
      assert.equal(run.stderr, `capricious-datasets: ${message}\n`);
      assert.deepEqual(await project.uploads(), []);
    }),
);

void test('--no-refresh and a name that no dataset has are wrong command lines, and no server starts', async () => {
  await using project = await trialProject(faqProject);

  const flag = await project.command(['stage', '--no-refresh']).run();
  const name = await project.command(['stage', 'faq']).run();

  assert.equal(flag.exitCode, 2);
  assert.match(
    flag.stderr,
    /^capricious-datasets: --no-refresh belongs to build alone\n\nUsage: /,
  );
  assert.equal(name.exitCode, 2);
  assert.match(
    name.stderr,
    /^capricious-datasets: the project has no dataset faq; it has: help-desk-faq\n/,
  );
  assert.deepEqual(project.requests, []);
});

void test('a draft whose lock is cut short is named, and the others are staged', async () => {
  await using project = await trialProject(twoDatasets);
  await build(project);
  const lock = 'output/help-desk-faq/release.lock.json';
  await writeFile(join(project.path, lock), '{ "release": "2026');

  const run = await project.command(['stage']).run();

  assert.equal(run.exitCode, 1);
  assert.equal(
    run.stderr,
    `capricious-datasets: help-desk-faq: ${lock} is no release lock of this version: run capricious-datasets build first\n`,
  );
  assert.match(run.stdout, /\n1 staged, 1 failed\n$/);
});

void test('a draft whose lock was edited is named and not uploaded, and the others are staged', async () => {
  await using project = await trialProject(twoDatasets);
  await build(project);
  const lock = 'output/help-desk-faq/release.lock.json';
  const path = join(project.path, lock);
  const built = lockFile.parse(JSON.parse(await readFile(path, 'utf8')));
  await writeFile(path, JSON.stringify({ ...built, release: '2020-01-01' }));

  const run = await project.command(['stage']).run();

  assert.equal(run.exitCode, 1);
  assert.equal(
    run.stderr,
    `capricious-datasets: help-desk-faq: ${lock} is not as the build wrote it: run capricious-datasets build first\n`,
  );
  assert.match(run.stdout, /\n1 staged, 1 failed\n$/);
  assert.deepEqual(
    (await project.uploads()).map(({ args }) => args[1]),
    ['example/help-desk-second'],
  );
});

void test('a trial server of another image that another run removes at the same time is made again', async () => {
  await using project = await trialProject(faqProject, {
    container: { id: 'old', image: 'example/other:1', running: true },
    removedByAnother: true,
  });
  await build(project);

  const run = await project.command(['stage']).run();

  assert.equal(run.exitCode, 0, run.stderr);
  assert.match(run.stdout, /\n1 staged, 0 failed\n$/);
});

void test('SIGINT ends the wait for a trial server that does not answer, and nothing is uploaded', async (t) => {
  await using project = await trialProject(faqProject, { answers: false });
  await build(project);
  await using command = await project.command(['stage']).start();
  await poll(async () => (project.asked() > 1 ? true : undefined), {
    interval: 20,
    signal: t.signal,
    clock: globalThis,
  });

  const asked = project.asked();
  command.signal('SIGINT');
  const end = await command.ended;

  assert.deepEqual(end, { signal: 'SIGINT' });
  // One request can be on its way.
  assert.ok(project.asked() <= asked + 1, `${asked}, then ${project.asked()}`);
  assert.deepEqual(await project.uploads(), []);
});

void test('SIGINT ends the upload that runs, starts no other and ends the command by the signal', async (t) => {
  await using project = await trialProject(twoDatasets);
  await build(project);
  await using command = await project
    .command(['stage'], { HF_HANGS: 'example/help-desk-faq' })
    .start({ ready: { line: /^started the trial server/ } });
  const { pid } = await poll(async () => (await project.uploads())[0], {
    interval: 20,
    signal: t.signal,
    clock: globalThis,
  });

  command.signal('SIGINT');
  const end = await command.ended;

  assert.deepEqual(end, { signal: 'SIGINT' });
  assert.equal(
    command.stderrTail().trim(),
    'capricious-datasets: The process received SIGINT',
  );
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  assert.equal((await project.uploads()).length, 1);
});
