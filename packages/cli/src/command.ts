import { resolve } from 'node:path';
import { type ParseArgsOptionsConfig, parseArgs } from 'node:util';

import { Shutdown } from '@zukhruf/shutdown';

import {
  type Parallelism,
  type Root,
  type Survey,
  openRoot,
  surveyRoot,
} from '@capricious/stages';

import { type Ended, exit } from './exit.ts';
import { usage } from './usage.ts';

export class UsageError extends Error {}

const common = {
  root: { type: 'string', default: '.' },
  'env-file': { type: 'string' },
  help: { type: 'boolean', short: 'h', default: false },
} as const satisfies ParseArgsOptionsConfig;

export const parallel = {
  concurrency: { type: 'string', default: '1' },
  workers: { type: 'string', default: '1' },
} as const satisfies ParseArgsOptionsConfig;

type Values<O extends ParseArgsOptionsConfig> = ReturnType<
  typeof parseArgs<{
    args: string[];
    options: O;
    strict: true;
    allowPositionals: boolean;
  }>
>['values'];

type CommonValues = Values<typeof common>;
type ParallelValues = Values<typeof common & typeof parallel>;

// A command's strict parse of its command line, so parseArgs refuses another
// command's option.
export type Options<V> = (
  args: string[],
  positionals: boolean,
) => { readonly values: V; readonly positionals: readonly string[] };

// Built where a command is declared, so its values are typed by its own
// options: TypeScript cannot read a property of a generic parseArgs result.
export function options<const O extends ParseArgsOptionsConfig>(
  own: O,
): Options<Values<typeof common & O>> {
  const all = { ...common, ...own };
  return (args, allowPositionals) => {
    try {
      return parseArgs({ args, options: all, strict: true, allowPositionals });
    } catch (error) {
      if (
        error instanceof TypeError &&
        'code' in error &&
        typeof error.code === 'string' &&
        error.code.startsWith('ERR_PARSE_ARGS_')
      )
        throw new UsageError(error.message, { cause: error });
      throw error;
    }
  };
}

// What a command takes after its name (Strategy): none, one, or one or none.
export interface Operand<N> {
  readonly positionals: boolean;
  read(command: string, positionals: readonly string[]): N;
}

export const noName: Operand<undefined> = {
  positionals: false,
  read: () => undefined,
};

type Noun = 'evaluation' | 'comparison' | 'decision' | 'evaluation or check';

export class OneName implements Operand<string> {
  readonly positionals = true;
  readonly #noun: Noun;

  constructor(noun: Noun) {
    this.#noun = noun;
  }

  read(command: string, [name, ...extra]: readonly string[]): string {
    if (name === undefined || extra.length > 0)
      throw new UsageError(
        `${command}: give one ${this.#noun}, as in capricious ${command} <${this.#noun}>`,
      );
    return name;
  }
}

// What the placeholder of an optional name in a usage line names.
const optionalNouns = {
  name: 'evaluation, comparison, decision or check',
  stage: 'stage',
} as const;

export class OptionalName implements Operand<string | undefined> {
  readonly positionals = true;
  readonly #placeholder: keyof typeof optionalNouns;

  constructor(placeholder: keyof typeof optionalNouns) {
    this.#placeholder = placeholder;
  }

  read(
    command: string,
    [name, ...extra]: readonly string[],
  ): string | undefined {
    if (extra.length > 0)
      throw new UsageError(
        `${command}: give one ${optionalNouns[this.#placeholder]}, or none, as in capricious ${command} [${this.#placeholder}]`,
      );
    return name;
  }
}

// A command states its name rule and its body. parse reads the command line
// and throws only a UsageError, before --env-file loads and before any
// declared file is imported; it returns the body, which gets what the
// command's kind opened.
export type Declaration<V, N, Given> = {
  readonly operand: Operand<N>;
  parse(values: V, name: N): (given: Given) => Promise<Ended>;
};

export type Command = (command: string, args: string[]) => Promise<Ended>;

type Opener<Given> = (
  folder: string,
  body: (given: Given) => Promise<Ended>,
) => Promise<Ended>;

function runner<V extends CommonValues, N, Given>(
  read: Options<V>,
  declaration: Declaration<V, N, Given>,
  opener: (values: V) => Opener<Given>,
): Command {
  return async (command, args) => {
    const { values, positionals } = read(args, declaration.operand.positionals);
    if (values.help) {
      console.log(usage);
      return exit.done;
    }
    const name = declaration.operand.read(command, positionals);
    const body = declaration.parse(values, name);
    const open = opener(values);
    if (values['env-file'] !== undefined)
      process.loadEnvFile(values['env-file']);
    return await open(resolve(values.root), body);
  };
}

// The kinds (Strategy): what a command opens before its body.
export function surveyed<V extends CommonValues, N>(
  read: Options<V>,
  declaration: Declaration<V, N, Survey>,
): Command {
  return runner(
    read,
    declaration,
    () => async (folder, body) => await body(await surveyRoot(folder)),
  );
}

export function opened<V extends CommonValues, N>(
  read: Options<V>,
  declaration: Declaration<V, N, Root>,
): Command {
  return runner(
    read,
    declaration,
    () => async (folder, body) => await body(await openRoot(folder)),
  );
}

export type Staged = {
  readonly root: Root;
  readonly parallelism: Parallelism;
  readonly signal: AbortSignal;
};

export function staged<V extends ParallelValues, N>(
  read: Options<V>,
  declaration: Declaration<V, N, Staged>,
): Command {
  return runner(read, declaration, (values) => {
    const parallelism = {
      concurrency: count('--concurrency', values.concurrency),
      workers: count('--workers', values.workers),
    };
    return async (folder, body) => {
      // The body runs inside the scope: Ctrl-C aborts it, and a body that
      // outlived the scope would run after the scope ended.
      using shutdown = new Shutdown();
      return await body({
        root: await openRoot(folder),
        parallelism,
        signal: shutdown.signal,
      });
    };
  });
}

export function count(option: string, given: string): number {
  const value = Number(given);
  if (!Number.isSafeInteger(value) || value < 1 || given.trim() !== given)
    throw new UsageError(
      `${option} is "${given}", not a whole number of 1 or more`,
    );
  return value;
}
