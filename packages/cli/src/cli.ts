import { relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { UnknownPriceError } from '@zukhruf/batch';
import { JsonQrels } from '@zukhruf/evals/ranking';
import {
  InvalidPipelineError,
  LockFileError,
  MissingOutputError,
  PipelineBusyError,
  StageFailedError,
  UnknownTargetError,
} from '@zukhruf/incremental';
import { ExitError } from '@zukhruf/process';
import { Shutdown } from '@zukhruf/shutdown';

import { GradesOffJudgeError, JudgmentsFileError } from '@capricious/assessor';
import {
  DeclarationError,
  UnknownComparisonError,
  UnknownDecisionError,
  UnknownEvaluationError,
} from '@capricious/declarations';
import {
  TestCollectionError,
  UnknownSplitError,
} from '@capricious/declarations/collection';
import { RunError } from '@capricious/run';

import {
  BlockedStageError,
  FileContentError,
  MissingSpeedRecordError,
  NoJudgeError,
  NothingToDiffError,
  OverBudgetError,
  PaidStageError,
  PendingRequestsError,
  SpentSplitError,
  StaleStagesError,
  UngradedTopicsError,
  UnknownNameError,
  UnknownStageError,
  UnresolvedOperandError,
} from './errors.ts';
import type { SmokeEvent, StagesEvent } from './events.ts';
import { planText, renderer, surveyText, warningLine } from './render.ts';
import { type Parallelism, type Scope, openRoot, surveyRoot } from './root.ts';

import './startup.ts';

const usage = `Usage: capricious <command> [name] [options]

Commands:
  list                 every evaluation, comparison and decision under the
                       root
  plan [name]          the stages an evaluation, a comparison or a decision
                       needs, or
                       every stage, in order, and why each will run; a
                       stale judge stage with its pairs and their
                       estimated cost; then each stage that cannot run
                       now, and why
  dag [name]           a Mermaid graph of the same stages and their files
  run <evaluation>     run the systems on each split of the collection
                       that no decision holds out
  judge <evaluation>   grade the new holes in one paid batch: the holes of
                       the evaluation's collection by its judge, pooled
                       from every evaluation that declares both, and of a
                       held-out split, from a decision's baseline and
                       change
  judge-check <evaluation>
                       grade the pairs people graded of the same pool, but
                       those a check holds with the same request, in one
                       paid batch, then the agreement of the judge with
                       them
  score <evaluation>   score the runs of each split that no decision holds
                       out
  compare <comparison> compare the scores as the comparison's design says
  report <comparison>  render the comparison's report page
  diff <comparison>    compare each system that the comparison names as it
                       runs now with its run file at a revision, under the
                       comparison's measures and test; not a stage: the
                       lock records none of its files
  confirm <decision>   confirm the decision's change against its baseline
                       once on each held-out split, under its rule; exit 0
                       when every split ships, 3 when one does not; never
                       a judge stage, which sends a paid batch
  repro [stage]        bring one stage that plan names up to date: its
                       stale upstream stages, then it, then each stale
                       judge or judge-check stage upstream that would
                       send no request; a judge or judge-check stage that
                       would send one is refused; or, with no stage,
                       every stale automatic stage, then each stale judge
                       or judge-check stage that would send no request,
                       and name the manual stages held stale and the
                       stages that cannot run now; exit 1 when one of
                       them is automatic
  qrels <evaluation>   print the filled qrels that score uses on one split,
                       as ranx's qrels JSON

Options:
  --root <folder>      the folder of capricious.config.ts and the lock;
                       srcDir and outDir are relative to it (default: .)
  --concurrency <n>    retrievals of one system at once on each worker:
                       run, judge, judge-check, score, compare, report,
                       diff, confirm, repro (default: 1)
  --workers <n>        worker threads that answer one system's queries,
                       each building its own system: run, judge,
                       judge-check, score, compare, report, diff, confirm,
                       repro (default: 1)
  --limit <n>          run: a smoke run, of each system on the first n
                       queries of each split, scored with the grades so far
                       and printed; not a result, and it writes no file
  --env-file <file>    load the variables of a file, such as a provider's
                       key, before the declared files load: every command
  --at <revision>      diff: the git revision, such as HEAD, a branch or
                       a sha (default: HEAD)
  --split <split>      the split of the collection: qrels, needed when the
                       collection has more than one
  --json               print JSON: list, plan
  --check              plan: exit 1 when an automatic stage is stale or
                       cannot run now;
                       a stale manual stage is only named, with no
                       estimate
  -h, --help           print this help`;

class UsageError extends Error {}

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
        options: { root, json, 'env-file': { type: 'string' }, help },
        strict: true,
        allowPositionals: false,
      });
      if (values.help) return console.log(usage);
      if (values['env-file'] !== undefined)
        process.loadEnvFile(values['env-file']);
      const survey = await surveyRoot(resolve(values.root));
      for (const line of surveyText(survey, values.json)) console.log(line);
      if (survey.failed !== undefined) throw survey.failed;
      return;
    }
    case 'plan': {
      const { values, positionals } = parseArgs({
        args,
        options: {
          root,
          json,
          check: { type: 'boolean', default: false },
          'env-file': { type: 'string' },
          help,
        },
        strict: true,
        allowPositionals: true,
      });
      if (values.help) return console.log(usage);
      if (values['env-file'] !== undefined)
        process.loadEnvFile(values['env-file']);
      const folder = resolve(values.root);
      const scope = parseScope(optionalName(command, positionals, 'name'));
      const loaded = await openRoot(folder);
      if (!values.check) {
        const plan = await loaded.plan(scope, 'estimate');
        for (const warning of plan.warnings) console.warn(warningLine(warning));
        return console.log(planText(plan, values.json));
      }
      const plan = await loaded.plan(scope, 'check');
      console.log(planText(plan, values.json));
      if (!plan.check.ok)
        // The root as a path from the current folder, as prettier --check and
        // nx format:check name a file, so a CI log reads --root apps/scifact.
        throw new StaleStagesError(
          plan.check.failing,
          relative(process.cwd(), folder) || '.',
        );
      return;
    }
    case 'dag': {
      const { values, positionals } = parseArgs({
        args,
        options: { root, 'env-file': { type: 'string' }, help },
        strict: true,
        allowPositionals: true,
      });
      if (values.help) return console.log(usage);
      if (values['env-file'] !== undefined)
        process.loadEnvFile(values['env-file']);
      const folder = resolve(values.root);
      const scope = parseScope(optionalName(command, positionals, 'name'));
      const graph = await (await openRoot(folder)).graph(scope);
      return console.log(graph.toMermaid());
    }
    case 'qrels': {
      const { values, positionals } = parseArgs({
        args,
        options: {
          root,
          split: { type: 'string' },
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
      const { qrels, warnings } = await (
        await openRoot(resolve(values.root))
      ).qrels(evaluation, values.split);
      for (const warning of warnings) console.warn(warningLine(warning));
      process.stdout.write(new JsonQrels().stringify(qrels));
      return;
    }
    case 'run': {
      const { values, positionals } = parseArgs({
        args,
        options: {
          root,
          concurrency,
          workers,
          limit: { type: 'string' },
          'env-file': { type: 'string' },
          help,
        },
        strict: true,
        allowPositionals: true,
      });
      if (values.help) return console.log(usage);
      const evaluation = oneName(command, positionals, 'evaluation');
      const limit =
        values.limit === undefined ? undefined : count('--limit', values.limit);
      if (values['env-file'] !== undefined)
        process.loadEnvFile(values['env-file']);
      using shutdown = new Shutdown();
      const parallelism = parseParallelism(values);
      const loaded = await openRoot(resolve(values.root));
      return await show(
        limit === undefined
          ? loaded.run(
              { stage: command, evaluation },
              parallelism,
              shutdown.signal,
            )
          : loaded.smoke(evaluation, limit, parallelism, shutdown.signal),
      );
    }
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
      using shutdown = new Shutdown();
      const parallelism = parseParallelism(values);
      const loaded = await openRoot(resolve(values.root));
      return await show(
        loaded.run(
          { stage: command, evaluation },
          parallelism,
          shutdown.signal,
        ),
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
      using shutdown = new Shutdown();
      const parallelism = parseParallelism(values);
      const loaded = await openRoot(resolve(values.root));
      return await show(
        loaded.run(
          { stage: command, evaluation },
          parallelism,
          shutdown.signal,
        ),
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
      using shutdown = new Shutdown();
      const parallelism = parseParallelism(values);
      const loaded = await openRoot(resolve(values.root));
      return await show(
        loaded.run(
          { stage: command, comparison },
          parallelism,
          shutdown.signal,
        ),
      );
    }
    case 'diff': {
      const { values, positionals } = parseArgs({
        args,
        options: {
          root,
          at: { type: 'string', default: 'HEAD' },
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
      using shutdown = new Shutdown();
      const parallelism = parseParallelism(values);
      const loaded = await openRoot(resolve(values.root));
      return await show(
        loaded.diff(comparison, values.at, parallelism, shutdown.signal),
      );
    }
    case 'confirm': {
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
      const decision = oneName(command, positionals, 'decision');
      if (values['env-file'] !== undefined)
        process.loadEnvFile(values['env-file']);
      using shutdown = new Shutdown();
      const parallelism = parseParallelism(values);
      const loaded = await openRoot(resolve(values.root));
      const render = renderer();
      for await (const event of loaded.confirm(
        decision,
        parallelism,
        shutdown.signal,
      ))
        if (event.type !== 'decided') render(event);
        // Not an error: the command did its work, and its answer is no.
        else if (event.decision === 'dont-ship') process.exitCode = 3;
      return;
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
      const stage = optionalName(command, positionals, 'stage');
      if (values['env-file'] !== undefined)
        process.loadEnvFile(values['env-file']);
      using shutdown = new Shutdown();
      const parallelism = parseParallelism(values);
      const loaded = await openRoot(resolve(values.root));
      return await show(
        loaded.reproduce(
          stage === undefined ? { kind: 'every' } : { kind: 'stage', stage },
          parallelism,
          shutdown.signal,
        ),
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

async function show(
  events: AsyncIterable<StagesEvent | SmokeEvent>,
): Promise<void> {
  const render = renderer();
  for await (const event of events) render(event);
}

function parseScope(name: string | undefined): Scope {
  return name === undefined ? { kind: 'root' } : { kind: 'declaration', name };
}

function parseParallelism(values: {
  readonly concurrency: string;
  readonly workers: string;
}): Parallelism {
  return {
    concurrency: count('--concurrency', values.concurrency),
    workers: count('--workers', values.workers),
  };
}

function oneName(
  command: string,
  positionals: readonly string[],
  noun: 'evaluation' | 'comparison' | 'decision',
): string {
  const [name, ...extra] = positionals;
  if (name === undefined || extra.length > 0)
    throw new UsageError(
      `${command}: give one ${noun}, as in capricious ${command} <${noun}>`,
    );
  return name;
}

// What the placeholder of an optional name in a usage line names.
const optionalNouns = {
  name: 'evaluation, comparison or decision',
  stage: 'stage',
} as const;

function optionalName(
  command: string,
  positionals: readonly string[],
  placeholder: keyof typeof optionalNouns,
): string | undefined {
  const [name, ...extra] = positionals;
  if (extra.length > 0)
    throw new UsageError(
      `${command}: give one ${optionalNouns[placeholder]}, or none, as in capricious ${command} [${placeholder}]`,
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

function exitCode(error: unknown): 1 | 2 {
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
  // The abort of a Shutdown: the process dies by its signal after the
  // cleanup, whatever code this returns.
  if (error instanceof DOMException && error.name === 'AbortError') {
    console.error(`capricious: ${error.message}`);
    return 1;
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
    error instanceof UnknownDecisionError ||
    error instanceof UnknownNameError ||
    error instanceof UnknownSplitError ||
    error instanceof UnknownStageError ||
    error instanceof PaidStageError ||
    error instanceof PendingRequestsError ||
    error instanceof StaleStagesError ||
    error instanceof BlockedStageError ||
    error instanceof SpentSplitError ||
    error instanceof UnknownPriceError ||
    error instanceof OverBudgetError ||
    error instanceof UnresolvedOperandError ||
    error instanceof NothingToDiffError ||
    error instanceof MissingSpeedRecordError ||
    error instanceof FileContentError ||
    error instanceof JudgmentsFileError ||
    error instanceof TestCollectionError ||
    error instanceof UngradedTopicsError ||
    error instanceof NoJudgeError ||
    error instanceof GradesOffJudgeError ||
    error instanceof RunError ||
    error instanceof MissingOutputError ||
    error instanceof LockFileError ||
    error instanceof PipelineBusyError
  )
    return error.message;
  return undefined;
}
