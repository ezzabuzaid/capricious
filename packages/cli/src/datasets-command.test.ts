import assert from 'node:assert/strict';
import { readdir, realpath } from 'node:fs/promises';

import { TemporaryFiles } from '@zukhruf/fs';
import { test } from '@zukhruf/parameterized-test';
import { Command } from '@zukhruf/process';

import { cli } from './testing/capricious.ts';

const installed = (manifest: object, program: string) => ({
  'node_modules/@capricious/datasets/package.json': JSON.stringify({
    name: '@capricious/datasets',
    version: '0.1.0',
    type: 'module',
    exports: { './package.json': './package.json' },
    ...manifest,
  }),
  'node_modules/@capricious/datasets/bin/program.js': program,
});

const withCommand = (program: string) =>
  installed({ bin: { 'capricious-datasets': './bin/program.js' } }, program);

const project = async (files: Readonly<Record<string, string>>) =>
  await new TemporaryFiles().directory('capricious-datasets-', { files });

const capriciousIn = (
  cwd: string,
  args: readonly string[],
  nodeOptions: readonly string[] = [],
) =>
  new Command(process.execPath, [...nodeOptions, cli, ...args], {
    env: process.env,
    clock: globalThis,
    cwd,
  });

void test.each<{ readonly args: readonly string[] }>(
  [
    { args: [] },
    { args: ['build', '--root', 'elsewhere', '--unknown', 'a b', '', '--'] },
    { args: ['--help'] },
    { args: ['-h'] },
  ],
  ({ args }) =>
    test(`capricious datasets ${args.join(' ')} gives the installed program its arguments, folder and Node options`, async () => {
      await using folder = await project(
        withCommand(`console.log(JSON.stringify({
  args: process.argv.slice(2),
  cwd: process.cwd(),
  nodeOptions: process.execArgv,
}));`),
      );

      const run = await capriciousIn(
        folder.path,
        ['datasets', ...args],
        ['--conditions=probe'],
      ).run();

      assert.equal(run.exitCode, 0, run.stderr);
      assert.equal(run.stderr, '');
      assert.deepEqual(JSON.parse(run.stdout), {
        args,
        cwd: await realpath(folder.path),
        nodeOptions: ['--conditions=probe'],
      });
    }),
);

void test('capricious datasets ends with the exit code, the stdout and the stderr of the program, which reads its stdin', async () => {
  await using folder = await project(
    withCommand(`process.stdin.pipe(process.stdout);
console.error('the program failed');
process.exitCode = 42;`),
  );

  const run = await capriciousIn(folder.path, ['datasets', 'build']).run({
    input: 'the input',
  });

  assert.equal(run.exitCode, 42);
  assert.equal(run.stdout, 'the input');
  assert.equal(run.stderr, 'the program failed\n');
});

void test.each<{ readonly signal: 'SIGINT' | 'SIGTERM' }>(
  [{ signal: 'SIGINT' }, { signal: 'SIGTERM' }],
  ({ signal }) =>
    test(`${signal} to capricious datasets reaches the program, and the end is by ${signal}`, async () => {
      await using folder = await project(
        withCommand(`import { writeFileSync } from 'node:fs';

setInterval(() => {}, 1000);
process.once('${signal}', () => {
  writeFileSync('cleaned-up', '');
  process.kill(process.pid, '${signal}');
});
console.log('ready');`),
      );
      await using command = await capriciousIn(folder.path, [
        'datasets',
        'build',
      ]).start({ ready: { line: 'ready' } });

      command.signal(signal);
      const end = await command.exited;

      assert.deepEqual(end, { signal });
      assert.deepEqual((await readdir(folder.path)).toSorted(), [
        'cleaned-up',
        'node_modules',
      ]);
    }),
);

void test('capricious datasets in a project without @capricious/datasets says to install it', async () => {
  await using folder = await project({ 'package.json': '{}' });

  const run = await capriciousIn(folder.path, ['datasets', 'build']).run();

  assert.equal(run.exitCode, 1);
  assert.equal(run.stdout, '');
  assert.equal(
    run.stderr,
    'capricious: @capricious/datasets is not installed in this project: run npm install @capricious/datasets\n',
  );
});

void test.each<{ readonly name: string; readonly manifest: object }>(
  [
    { name: 'no bin', manifest: {} },
    {
      name: 'only another bin',
      manifest: { bin: { other: './bin/program.js' } },
    },
  ],
  ({ name, manifest }) =>
    test(`capricious datasets with an installed @capricious/datasets of ${name} says to update it`, async () => {
      await using folder = await project(
        installed(manifest, "console.log('started');"),
      );

      const run = await capriciousIn(folder.path, ['datasets', 'build']).run();

      assert.equal(run.exitCode, 1);
      assert.equal(run.stdout, '');
      assert.equal(
        run.stderr,
        'capricious: the installed @capricious/datasets is older than its command: update it with npm install @capricious/datasets@latest\n',
      );
    }),
);

void test('the program of capricious datasets writes to a pipe as if it was started directly, so one write takes more than the pipe holds', async () => {
  await using folder = await project(
    withCommand(`import { writeSync } from 'node:fs';
const text = 'x'.repeat(5_000_000);
process.exitCode = writeSync(1, text) === text.length ? 0 : 1;`),
  );

  const run = await capriciousIn(folder.path, ['datasets']).run();

  assert.equal(run.exitCode, 0, run.stderr);
  assert.equal(run.stdout.length, 5_000_000);
});
