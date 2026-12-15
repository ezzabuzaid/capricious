import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { UnknownPriceError } from '@zukhruf/batch';
import {
  InvalidPipelineError,
  LockFileError,
  MissingOutputError,
  PipelineBusyError,
  StageFailedError,
  UnknownTargetError,
} from '@zukhruf/incremental';
import { ExitError } from '@zukhruf/process';

import { GradesOffJudgeError, JudgmentsFileError } from '@capricious/assessor';
import { RunError } from '@capricious/run';

import { dag, list, plan, qrels, repro, run } from './commands.ts';
import {
  DeclarationError,
  MissingSpeedRecordError,
  NoJudgeCheckError,
  OverBudgetError,
  PaidStageError,
  RunFileError,
  TestCollectionError,
  UngradedTopicsError,
  UnknownComparisonError,
  UnknownEvaluationError,
  UnknownNameError,
  UnknownSplitError,
  UnknownStageError,
  UnresolvedOperandError,
} from './errors.ts';

import './startup.ts';

const usage = `Usage: capricious <command> [name] [options]

Commands:
  list                 every evaluation and comparison under the root
  plan [name]          the stages an evaluation or a comparison needs, or
                       every stage, in order, and why each will run or
                       what blocks it; a stale judge stage with its pairs
                       and their estimated cost
  dag [name]           a Mermaid graph of the same stages and their files
  run <evaluation>     run the systems on each split of the collection
  judge <evaluation>   grade the new holes in one paid batch: the holes of
                       the evaluation's collection by its judge, pooled
                       from every evaluation that declares both
  judge-check <evaluation>
                       grade the pairs people graded of the same pool, but
                       those a check holds with the same request, in one
                       paid batch, then the agreement of the judge with
                       them
  score <evaluation>   score the runs of each split
  compare <comparison> compare the scores as the comparison's design says
  report <comparison>  render the comparison's report page
  repro <stage>        bring one stage that plan names up to date: its
                       stale upstream stages, then it; never a judge or
                       judge-check stage, which sends a paid batch
  qrels <evaluation>   print the filled qrels that score uses on one split,
                       as ranx's qrels JSON

Options:
  --root <folder>      the folder of capricious.config.ts and the lock;
                       srcDir and outDir are relative to it (default: .)
  --concurrency <n>    retrievals of one system at once on each worker:
                       run, judge, judge-check, score, compare, report,
                       repro (default: 1)
  --workers <n>        worker threads that answer one system's queries,
                       each building its own system: run, judge,
                       judge-check, score, compare, report, repro
                       (default: 1)
  --env-file <file>    load the provider's key from a file: plan, run,
                       judge, judge-check, score, compare, report, repro
  --split <split>      the split of the collection: qrels, needed when the
                       collection has more than one
  --json               print JSON: list, plan
  -h, --help           print this help`;

class UsageError extends Error {}

class Interrupted extends Error {}

const help = { type: 'boolean', short: 'h', default: false } as const;
const root = { type: 'string', default: '.' } as const;
const json = { type: 'boolean', default: false } as const;
const concurrency = { type: 'string', default: '1' } as const;
const workers = { type: 'string', default: '1' } as const;

export async function cli(argv: readonly string[]): Promise<void> {
  // A reader that quits early (`| head`) closes the pipe, and the next write
  // fails with EPIPE: exit quietly, as browserslist 4.29's cli.js does, as
  // npm 11's completion ends its write on EPIPE, and as coreutils end on
  // SIGPIPE. Any other error of stdout stays unhandled, so it keeps its stack.
  process.stdout.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EPIPE') throw error;
    process.exit(0);
  });
  try {
    await main(argv);
  } catch (error) {
    process.exitCode = exitCode(error);
  }
}

if (import.meta.main) await cli(process.argv.slice(2));

// One strict parseArgs per command, so parseArgs refuses another command's
// option.
async function main([command, ...args]: readonly string[]): Promise<void> {
  switch (command) {
    case 'list': {
      const { values } = parseArgs({
        args,
        options: { root, json, help },
        strict: true,
        allowPositionals: false,
      });
      if (values.help) return console.log(usage);
      return list({
        root: resolve(values.root),
        json: values.json,
      });
    }
    case 'plan': {
      const { values, positionals } = parseArgs({
        args,
        options: { root, json, 'env-file': { type: 'string' }, help },
        strict: true,
        allowPositionals: true,
      });
      if (values.help) return console.log(usage);
      if (values['env-file'] !== undefined)
        process.loadEnvFile(values['env-file']);
      return plan({
        root: resolve(values.root),
        name: optionalName(command, positionals),
        json: values.json,
      });
    }
    case 'dag': {
      const { values, positionals } = parseArgs({
        args,
        options: { root, help },
        strict: true,
        allowPositionals: true,
      });
      if (values.help) return console.log(usage);
      return dag({
        root: resolve(values.root),
        name: optionalName(command, positionals),
      });
    }
    case 'qrels': {
      const { values, positionals } = parseArgs({
        args,
        options: { root, split: { type: 'string' }, help },
        strict: true,
        allowPositionals: true,
      });
      if (values.help) return console.log(usage);
      return qrels({
        root: resolve(values.root),
        evaluation: oneName(command, positionals, 'evaluation'),
        split: values.split,
      });
    }
    case 'run':
    case 'score': {
      const { values, positionals } = parseArgs({
        args,
        options: {
          root,
          concurrency,
          workers,
          'env-file': { type: 'string' },
          help,
        },
        strict: true,
        allowPositionals: true,
      });
      if (values.help) return console.log(usage);
      const evaluation = oneName(command, positionals, 'evaluation');
      if (values['env-file'] !== undefined)
        process.loadEnvFile(values['env-file']);
      return interruptible((signal) =>
        run({
          command,
          evaluation,
          root: resolve(values.root),
          concurrency: count('--concurrency', values.concurrency),
          workers: count('--workers', values.workers),
          signal,
        }),
      );
    }
    case 'judge':
    case 'judge-check': {
      const { values, positionals } = parseArgs({
        args,
        options: {
          root,
          concurrency,
          workers,
          'env-file': { type: 'string' },
          help,
        },
        strict: true,
        allowPositionals: true,
      });
      if (values.help) return console.log(usage);
      const evaluation = oneName(command, positionals, 'evaluation');
      if (values['env-file'] !== undefined)
        process.loadEnvFile(values['env-file']);
      return interruptible((signal) =>
        run({
          command,
          evaluation,
          root: resolve(values.root),
          concurrency: count('--concurrency', values.concurrency),
          workers: count('--workers', values.workers),
          signal,
        }),
      );
    }
    case 'compare':
    case 'report': {
      const { values, positionals } = parseArgs({
        args,
        options: {
          root,
          concurrency,
          workers,
          'env-file': { type: 'string' },
          help,
        },
        strict: true,
        allowPositionals: true,
      });
      if (values.help) return console.log(usage);
      const comparison = oneName(command, positionals, 'comparison');
      if (values['env-file'] !== undefined)
        process.loadEnvFile(values['env-file']);
      return interruptible((signal) =>
        run({
          command,
          comparison,
          root: resolve(values.root),
          concurrency: count('--concurrency', values.concurrency),
          workers: count('--workers', values.workers),
          signal,
        }),
      );
    }
    case 'repro': {
      const { values, positionals } = parseArgs({
        args,
        options: {
          root,
          concurrency,
          workers,
          'env-file': { type: 'string' },
          help,
        },
        strict: true,
        allowPositionals: true,
      });
      if (values.help) return console.log(usage);
      const stage = oneName(command, positionals, 'stage');
      if (values['env-file'] !== undefined)
        process.loadEnvFile(values['env-file']);
      return interruptible((signal) =>
        repro({
          stage,
          root: resolve(values.root),
          concurrency: count('--concurrency', values.concurrency),
          workers: count('--workers', values.workers),
          signal,
        }),
      );
    }
    case '-h':
    case '--help':
      return console.log(usage);
    case undefined:
      throw new UsageError('give a command');
    default:
      throw new UsageError(`unknown command "${command}"`);
  }
}

function oneName(
  command: string,
  positionals: readonly string[],
  noun: 'evaluation' | 'comparison' | 'stage',
): string {
  const [name, ...extra] = positionals;
  if (name === undefined || extra.length > 0)
    throw new UsageError(
      `${command}: give one ${noun}, as in capricious ${command} <${noun}>`,
    );
  return name;
}

function optionalName(
  command: string,
  positionals: readonly string[],
): string | undefined {
  const [name, ...extra] = positionals;
  if (extra.length > 0)
    throw new UsageError(
      `${command}: give one evaluation or comparison, or none, as in capricious ${command} [name]`,
    );
  return name;
}

function count(option: string, given: string): number {
  const value = Number(given);
  if (!Number.isSafeInteger(value) || value < 1 || given.trim() !== given)
    throw new UsageError(
      `${option} is "${given}", not a whole number of 1 or more`,
    );
  return value;
}

async function interruptible(
  work: (signal: AbortSignal) => Promise<void>,
): Promise<void> {
  const controller = new AbortController();
  const interrupt = () =>
    controller.abort(new Interrupted('interrupted by SIGINT'));
  // once: a second Ctrl-C ends the process, as Node does with no listener.
  process.once('SIGINT', interrupt);
  try {
    await work(controller.signal);
  } finally {
    process.off('SIGINT', interrupt);
  }
}

function exitCode(error: unknown): 1 | 2 | 130 {
  if (
    error instanceof UsageError ||
    error instanceof UnknownTargetError ||
    (error instanceof TypeError &&
      'code' in error &&
      typeof error.code === 'string' &&
      error.code.startsWith('ERR_PARSE_ARGS_'))
  ) {
    console.error(`capricious: ${error.message}\n\n${usage}`);
    return 2;
  }
  // 128 + SIGINT's number, as a shell gives a command that SIGINT ended.
  if (error instanceof Interrupted) {
    console.error(`capricious: ${error.message}`);
    return 130;
  }
  if (
    error instanceof AggregateError &&
    error.errors.every((each) => each instanceof DeclarationError)
  ) {
    for (const each of error.errors) console.error(each.message);
    console.error(`capricious: ${error.message}`);
    return 1;
  }
  const failed = error instanceof StageFailedError ? `${error.message}: ` : '';
  // Along the cause chain: StageFailedError wraps the stage's own error.
  for (let link = error; Error.isError(link); link = link.cause) {
    const line = userErrorLine(link);
    if (line !== undefined) {
      console.error(`capricious: ${failed}${line}`);
      return 1;
    }
  }
  throw error;
}

// The one line of an error that a user causes, or undefined for an unknown
// cause: a bug, which keeps its stack.
function userErrorLine(error: Error): string | undefined {
  if (error instanceof InvalidPipelineError)
    return `the stages cannot form a pipeline: ${error.problems.join('; ')}`;
  // A process that failed, such as git outside a repository: the first line
  // names it, how it ended and the first line of its stderr.
  if (error instanceof ExitError) {
    const [first] = error.message.split('\n', 1);
    return first;
  }
  if (
    error instanceof DeclarationError ||
    error instanceof UnknownEvaluationError ||
    error instanceof UnknownComparisonError ||
    error instanceof UnknownNameError ||
    error instanceof UnknownSplitError ||
    error instanceof UnknownStageError ||
    error instanceof PaidStageError ||
    error instanceof UnknownPriceError ||
    error instanceof OverBudgetError ||
    error instanceof UnresolvedOperandError ||
    error instanceof MissingSpeedRecordError ||
    error instanceof RunFileError ||
    error instanceof JudgmentsFileError ||
    error instanceof TestCollectionError ||
    error instanceof UngradedTopicsError ||
    error instanceof NoJudgeCheckError ||
    error instanceof GradesOffJudgeError ||
    error instanceof RunError ||
    error instanceof MissingOutputError ||
    error instanceof LockFileError ||
    error instanceof PipelineBusyError
  )
    return error.message;
  return undefined;
}
