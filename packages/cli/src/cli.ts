import { relative, resolve } from 'node:path';

import { report } from '@zukhruf/errors';
import { JsonQrels } from '@zukhruf/evals/ranking';
import { Shutdown } from '@zukhruf/shutdown';

import { DeclarationError } from '@capricious/declarations';
import type { Scope, SmokeEvent, StagesEvent } from '@capricious/stages';

import {
  type Command,
  OneName,
  OptionalName,
  UsageError,
  count,
  noName,
  opened,
  options,
  parallel,
  staged,
  surveyed,
} from './command.ts';
import { StaleStagesError } from './errors.ts';
import { type Ended, type Refused, exit } from './exit.ts';
import {
  type QueriesFailed,
  failedText,
  notRunLine,
  nothingToPrune,
  planText,
  pruneLine,
  prunePlanText,
  renderer,
  surveyText,
  unloadedText,
  warningLine,
} from './render.ts';
import { usage } from './usage.ts';

import './startup.ts';

const json = { type: 'boolean', default: false } as const;

const list = surveyed(options({ json }), {
  operand: noName,
  parse:
    ({ json }) =>
    async (survey) => {
      for (const line of surveyText(survey, json)) console.log(line);
      if (survey.failed !== undefined) throw survey.failed;
      return exit.done;
    },
});

const plan = opened(
  options({ json, check: { type: 'boolean', default: false } }),
  {
    operand: new OptionalName('name'),
    parse: ({ json, check, root }, name) => {
      const scope = parseScope(name);
      if (!check)
        return async (loaded) => {
          const estimated = await loaded.plan(scope, 'estimate');
          for (const warning of estimated.warnings)
            console.warn(warningLine(warning));
          console.log(planText(estimated, json));
          return exit.done;
        };
      return async (loaded) => {
        const checked = await loaded.plan(scope, 'check');
        console.log(planText(checked, json));
        if (!checked.check.ok)
          // The root as a path from the current folder, as prettier --check
          // and nx format:check name a file, so a CI log reads --root
          // apps/scifact.
          throw new StaleStagesError(
            checked.check.failing,
            relative(process.cwd(), resolve(root)) || '.',
          );
        return exit.done;
      };
    },
  },
);

const dag = opened(options({}), {
  operand: new OptionalName('name'),
  parse: (_, name) => async (loaded) => {
    console.log((await loaded.graph(parseScope(name))).toMermaid());
    return exit.done;
  },
});

const qrels = opened(options({ split: { type: 'string' } }), {
  operand: new OneName('evaluation'),
  parse:
    ({ split }, evaluation) =>
    async (loaded) => {
      const { qrels, warnings } = await loaded.qrels(evaluation, split);
      for (const warning of warnings) console.warn(warningLine(warning));
      process.stdout.write(new JsonQrels().stringify(qrels));
      return exit.done;
    },
});

const run = staged(options({ ...parallel, json, limit: { type: 'string' } }), {
  operand: new OneName('evaluation'),
  parse: ({ json, limit }, evaluation) => {
    const print = json ? showFailed : show;
    if (limit === undefined)
      return async ({ root, parallelism, signal }) =>
        await print(
          root.run({ stage: 'run', evaluation }, parallelism, signal),
        );
    const queries = count('--limit', limit);
    return async ({ root, parallelism, signal }) =>
      await print(root.smoke(evaluation, queries, parallelism, signal));
  },
});

function evaluationStage(stage: 'score' | 'judge'): Command {
  return staged(options(parallel), {
    operand: new OneName('evaluation'),
    parse:
      (_, evaluation) =>
      async ({ root, parallelism, signal }) =>
        await show(root.run({ stage, evaluation }, parallelism, signal)),
  });
}

const judgeCheck = staged(options(parallel), {
  operand: new OneName('evaluation or check'),
  parse:
    (_, name) =>
    async ({ root, parallelism, signal }) => {
      const render = renderer();
      let ended: Ended = exit.done;
      for await (const event of root.run(
        { stage: 'judge-check', name },
        parallelism,
        signal,
      )) {
        render(event);
        if (
          event.type === 'checked' &&
          event.result.kind === 'decided' &&
          !event.result.passes
        )
          ended = exit.no;
      }
      return ended;
    },
});

function comparisonStage(stage: 'compare' | 'report'): Command {
  return staged(options(parallel), {
    operand: new OneName('comparison'),
    parse:
      (_, comparison) =>
      async ({ root, parallelism, signal }) =>
        await show(root.run({ stage, comparison }, parallelism, signal)),
  });
}

const diff = staged(
  options({ ...parallel, at: { type: 'string', default: 'HEAD' } }),
  {
    operand: new OneName('comparison'),
    parse:
      ({ at }, comparison) =>
      async ({ root, parallelism, signal }) =>
        await show(root.diff(comparison, at, parallelism, signal)),
  },
);

const confirm = staged(options(parallel), {
  operand: new OneName('decision'),
  parse:
    (_, decision) =>
    async ({ root, parallelism, signal }) => {
      const render = renderer();
      let ended: Ended = exit.done;
      for await (const event of root.confirm(decision, parallelism, signal))
        if (event.type !== 'decided') render(event);
        // Not an error: the command did its work, and its answer is no.
        else if (event.decision === 'dont-ship') ended = exit.no;
      return ended;
    },
});

const repro = staged(options({ ...parallel, json }), {
  operand: new OptionalName('stage'),
  parse: ({ json }, stage) => {
    const print = json ? showFailed : show;
    return async ({ root, parallelism, signal }) =>
      await print(
        root.reproduce(
          stage === undefined ? { kind: 'every' } : { kind: 'stage', stage },
          parallelism,
          signal,
        ),
      );
  },
});

const prune = opened(
  options({ 'dry-run': { type: 'boolean', default: false } }),
  {
    operand: noName,
    parse: ({ 'dry-run': dryRun }) => {
      if (dryRun)
        return async (root) => {
          console.log(prunePlanText(await root.planPrune()));
          return exit.done;
        };
      return async (root) => {
        using shutdown = new Shutdown();
        let printed = false;
        for await (const event of root.prune(shutdown.signal)) {
          console.log(pruneLine(event));
          printed = true;
        }
        if (!printed) console.log(nothingToPrune);
        return exit.done;
      };
    },
  },
);

// A Map, so a name such as toString is an unknown command.
const commands = new Map<string, Command>([
  ['list', list],
  ['plan', plan],
  ['dag', dag],
  ['qrels', qrels],
  ['run', run],
  ['score', evaluationStage('score')],
  ['judge', evaluationStage('judge')],
  ['judge-check', judgeCheck],
  ['compare', comparisonStage('compare')],
  ['report', comparisonStage('report')],
  ['diff', diff],
  ['confirm', confirm],
  ['repro', repro],
  ['prune', prune],
]);

export async function cli(argv: readonly string[]): Promise<void> {
  process.stdout.on('error', endOfStdout);
  try {
    process.exitCode = await main(argv);
  } catch (error) {
    const { exitCode, text } = failure(error);
    // The failure decides the end from here: the write below gets the error of
    // stdout, and endOfStdout would exit before stderr has the text.
    process.stdout.off('error', endOfStdout).on('error', () => undefined);
    // A system may have left a timer or a socket open, so an exit code alone
    // would not end the process. A write to a pipe can be asynchronous and
    // process.exit cuts it, so the exit waits for both streams
    // (https://nodejs.org/api/process.html#a-note-on-process-io).
    process.stdout.write('', (lost?: NodeJS.ErrnoException | null) => {
      const texts =
        lost && lost.code !== 'EPIPE' ? [text, failure(lost).text] : [text];
      process.stderr.write(`${texts.join('\n')}\n`, () =>
        process.exit(exitCode),
      );
    });
  }
}

// A reader that quits early (`| head`) closes the pipe, and the next write
// fails with EPIPE: exit quietly, as browserslist 4.29's cli.js does, as npm
// 11's completion ends its write on EPIPE, and as coreutils end on SIGPIPE. A
// command that has finished with a no keeps its code. Any other error of stdout
// stays unhandled, so it keeps its stack.
function endOfStdout(error: NodeJS.ErrnoException): void {
  if (error.code !== 'EPIPE') throw error;
  process.exit();
}

async function main([command, ...args]: readonly string[]): Promise<Ended> {
  if (command === '-h' || command === '--help') {
    console.log(usage);
    return exit.done;
  }
  if (command === undefined) throw new UsageError('give a command');
  const declared = commands.get(command);
  if (declared === undefined)
    throw new UsageError(`unknown command "${command}"`);
  return await declared(command, args);
}

async function show(
  events: AsyncIterable<StagesEvent | SmokeEvent>,
): Promise<typeof exit.done> {
  const render = renderer();
  for await (const event of events) render(event);
  return exit.done;
}

// One JSON document on stdout in place of the progress, also when the run ends
// in an error, which goes to stderr as without --json. The run itself is the
// same: only what is printed of its events differs.
async function showFailed(
  events: AsyncIterable<StagesEvent | SmokeEvent>,
): Promise<typeof exit.done> {
  const failed: QueriesFailed[] = [];
  try {
    for await (const event of events)
      if (
        event.type === 'queries-failed' ||
        event.type === 'smoke-queries-failed'
      )
        failed.push(event);
      else if (
        event.type === 'unjudged' ||
        event.type === 'pairs-outside' ||
        event.type === 'holes-again'
      )
        console.warn(warningLine(event));
      // The error at the end names each blocked automatic stage.
      else if (
        event.type === 'held' ||
        (event.type === 'blocked' && event.blocked.trigger === 'manual')
      )
        console.warn(notRunLine(event));
  } finally {
    console.log(failedText(failed));
  }
  return exit.done;
}

function parseScope(name: string | undefined): Scope {
  return name === undefined ? { kind: 'root' } : { kind: 'declaration', name };
}

// What a failed command prints on stderr, and its exit code.
function failure(error: unknown): {
  readonly exitCode: Refused;
  readonly text: string;
} {
  if (error instanceof UsageError)
    return {
      exitCode: exit.usage,
      text: `capricious: ${error.message}\n\n${usage}`,
    };
  // The abort of a Shutdown: the process dies by its signal, whatever code
  // this returns.
  if (error instanceof DOMException && error.name === 'AbortError')
    return { exitCode: exit.failed, text: `capricious: ${error.message}` };
  // Not by report, which would print an evaluation's problems again for each
  // declaration that fails only through it.
  if (
    error instanceof AggregateError &&
    error.errors.every((each) => each instanceof DeclarationError)
  )
    return {
      exitCode: exit.failed,
      text: [
        `capricious: ${error.message}`,
        ...unloadedText(error.errors),
      ].join('\n'),
    };
  const reported = report(error);
  return {
    exitCode: exit.failed,
    text:
      reported.kind === 'operational'
        ? `capricious: ${reported.message}`
        : reported.stack,
  };
}

// Last, so every command above is initialized before the bin runs one.
if (import.meta.main) await cli(process.argv.slice(2));
