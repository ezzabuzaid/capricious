import { dirname, join } from 'node:path';

import { CompositeDataset } from '@eltjs/elt';
import { untilAborted } from '@zukhruf/async';
import { report } from '@zukhruf/errors';
import { isErrno, isMissingFileError } from '@zukhruf/fs';
import { Shutdown } from '@zukhruf/shutdown';
import plur from 'plur';

import { readDraft } from '../release/draft.ts';
import { hfUpload } from '../release/hf-upload.ts';
import type { ReleaseLock } from '../release/release-lock.ts';
import {
  type CommandLine,
  UsageError,
  parseCommandLine,
  usage,
} from './command-line.ts';
import { countsText } from './counts-text.ts';
import { endProcess, watchForLeftovers } from './end-of-process.ts';
import { type Project, loadProject } from './project.ts';
import { publish } from './publish.ts';
import { RefreshMark, hashSources } from './refresh-mark.ts';
import { refresh } from './refresh.ts';
import {
  type HfServer,
  hasCommit,
  serverEnvironment,
  startTrialServer,
} from './trial-server.ts';

const exit = { done: 0, failed: 1, usage: 2 } as const;
type ExitCode = (typeof exit)[keyof typeof exit];

export async function cli(args: readonly string[]): Promise<void> {
  process.exitCode = exit.failed;
  process.on('exit', endedEarly);
  process.stdout.on('error', endOfStdout);
  const endOfWork = watchForLeftovers();
  const exitCode = await main(args);
  process.off('exit', endedEarly);
  process.exitCode = exitCode;
  endOfWork();
}

// A declaration is code, so it can end the process, with 0 too.
function endedEarly(): void {
  process.exitCode = exit.failed;
  printError(
    'the process ended before the work did: a declaration calls process.exit, or awaits what never comes',
  );
}

// A reader that quits early (`| head`) closes the pipe, and the next write
// fails with EPIPE: the command ends quietly, and not with 0, as the work or
// its report is cut. A copy: docs/copied-code.md.
function endOfStdout(error: NodeJS.ErrnoException): void {
  if (error.code !== 'EPIPE') throw error;
  process.off('exit', endedEarly);
  process.exit(exit.failed);
}

async function main(args: readonly string[]): Promise<ExitCode> {
  using shutdown = new Shutdown();
  try {
    const commandLine = parseCommandLine(args);
    switch (commandLine.kind) {
      case 'help':
        console.log(usage);
        return exit.done;
      case 'build':
        return await build(commandLine, shutdown.signal);
      case 'stage':
        return await stage(commandLine, shutdown.signal);
      case 'publish':
        return await publishOne(commandLine, shutdown.signal);
    }
  } catch (error) {
    if (error instanceof UsageError) {
      printError(`${error.message}\n\n${usage}`);
      return exit.usage;
    }
    // What still runs, such as a declaration that loads, is not waited for.
    if (error instanceof DOMException && error.name === 'AbortError')
      endProcess(error.message);
    else printError(errorText(error));
    return exit.failed;
  }
}

async function build(
  {
    root,
    envFile,
    refresh: refreshes,
    names,
  }: Extract<CommandLine, { kind: 'build' }>,
  signal: AbortSignal,
): Promise<ExitCode> {
  if (envFile !== undefined) process.loadEnvFile(envFile);
  // A SQLiteDestination resolves its path when it is constructed, so the root
  // is the working directory before a declaration loads.
  enter(root);

  // Before the load, so a file that changes after it is seen as changed.
  const sources = await hashSources();
  const project = await untilAborted(loadProject(), signal);
  const wanted = pick(project, names);
  if (!refreshes) await new RefreshMark(project.warehouse).check();
  console.log(summary(project, wanted.length));
  signal.throwIfAborted();
  if (refreshes) await refresh(project, sources, signal);

  let failed = 0;
  for (const { file, value: dataset } of wanted) {
    signal.throwIfAborted();
    const { name } = dataset;
    const output = join('output', name);
    try {
      const lock = await dataset.build({
        output,
        releases: join('releases', name),
        card: { prose: join(dirname(file), 'card.md') },
      });
      console.log(resultText(name, output, lock));
    } catch (error) {
      failed += 1;
      printError(`${name}: ${errorText(error)}`);
    }
  }
  console.log(`${wanted.length - failed} built, ${failed} failed`);
  return failed === 0 ? exit.done : exit.failed;
}

async function stage(
  { root, envFile, names }: Extract<CommandLine, { kind: 'stage' }>,
  signal: AbortSignal,
): Promise<ExitCode> {
  if (envFile !== undefined) process.loadEnvFile(envFile);
  enter(root);

  const project = await untilAborted(loadProject(), signal);
  const wanted = pick(project, names);

  let staged = 0;
  let server: HfServer | undefined;
  for (const { value: dataset } of wanted) {
    const { name, repo } = dataset;
    const folder = join('output', name);
    const draft = await readDraft(folder);
    if (typeof draft === 'string') {
      printError(`${name}: ${draft}: run capricious-datasets build first`);
      continue;
    }
    server ??= await startTrialServer(signal);
    const { release, digest } = draft.lock;
    try {
      const url = await hfUpload(
        {
          repo,
          folder,
          message: release,
          // The trial then holds this draft alone.
          deletes: (await hasCommit(server, repo, signal)) ? ['*'] : [],
        },
        serverEnvironment(server),
        signal,
      );
      staged += 1;
      console.log(`${name}\n  release ${release}, digest ${digest}\n  ${url}`);
    } catch (error) {
      signal.throwIfAborted();
      printError(`${name}: ${errorText(error)}`);
    }
  }
  const failed = wanted.length - staged;
  console.log(`${staged} staged, ${failed} failed`);
  return failed === 0 ? exit.done : exit.failed;
}

async function publishOne(
  { root, envFile, name, yes }: Extract<CommandLine, { kind: 'publish' }>,
  signal: AbortSignal,
): Promise<ExitCode> {
  if (envFile !== undefined) process.loadEnvFile(envFile);
  enter(root);

  const project = await untilAborted(loadProject(), signal);
  const wanted = pick(project, new Set([name]));
  try {
    for (const { value: dataset } of wanted)
      await publish(dataset, { yes }, signal);
    return exit.done;
  } catch (error) {
    signal.throwIfAborted();
    printError(`${name}: ${errorText(error)}`);
    return exit.failed;
  }
}

function enter(root: string): void {
  try {
    process.chdir(root);
  } catch (error) {
    if (isErrno(error, 'ENOENT'))
      throw new UsageError(`--root ${root} does not exist`, { cause: error });
    if (isErrno(error, 'ENOTDIR'))
      throw new UsageError(`--root ${root} is not a folder`, { cause: error });
    throw error;
  }
}

function pick(
  { datasets }: Project,
  names: ReadonlySet<string>,
): Project['datasets'] {
  if (names.size === 0) return datasets;
  const known = new Set(datasets.map(({ value }) => value.name));
  const unknown = [...names.difference(known)];
  if (unknown.length > 0)
    throw new UsageError(
      `the project has no ${plur('dataset', unknown.length)} ${unknown.join(', ')}; it has: ${[...known].join(', ')}`,
    );
  return datasets.filter(({ value }) => names.has(value.name));
}

function summary({ connections, derived }: Project, toBuild: number): string {
  const tables = derived.reduce(
    (sum, dataset) =>
      sum + (dataset instanceof CompositeDataset ? dataset.members.length : 1),
    0,
  );
  return [
    counted(connections.length, 'connection'),
    counted(tables, 'derived dataset'),
    `${counted(toBuild, 'dataset')} to build`,
  ].join(', ');
}

function counted(count: number, noun: string): string {
  return `${count} ${plur(noun, count)}`;
}

function resultText(
  name: string,
  output: string,
  { splits, checks, funnel, digest }: ReleaseLock,
): string {
  const lines = [
    ...Object.entries(splits).map(
      ([subset, queries]) => `${subset}: ${countsText(queries)}`,
    ),
    ...checks
      .filter(({ failing }) => failing > 0)
      .map(
        ({ name: check, severity, failing }) =>
          `${severity} ${check}: ${failing}`,
      ),
    ...Object.entries(funnel)
      .filter(([, reasons]) => Object.keys(reasons).length > 0)
      .map(([view, reasons]) => `left out of ${view}: ${countsText(reasons)}`),
    `digest ${digest}`,
    output,
  ];
  return [name, ...lines.map((line) => `  ${line}`)].join('\n');
}

function errorText(error: unknown): string {
  // Such as a card.md or a releases folder that is not there: its message
  // names the path, and a person can fix it.
  if (Error.isError(error) && isMissingFileError(error)) return error.message;
  const reported = report(error);
  return reported.kind === 'operational' ? reported.message : reported.stack;
}

function printError(text: string): void {
  console.error(`capricious-datasets: ${text}`);
}
