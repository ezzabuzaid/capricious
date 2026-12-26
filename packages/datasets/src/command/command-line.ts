import { parseArgs } from 'node:util';

export class UsageError extends Error {}

export type CommandLine =
  | { readonly kind: 'help' }
  | {
      readonly kind: 'build';
      readonly root: string;
      readonly envFile: string | undefined;
      readonly refresh: boolean;
      readonly names: ReadonlySet<string>;
    }
  | {
      readonly kind: 'stage';
      readonly root: string;
      readonly envFile: string | undefined;
      readonly names: ReadonlySet<string>;
    };

export const usage = `Usage: capricious-datasets build [dataset...] [options]
       capricious-datasets stage [dataset...] [options]

build refreshes every table of the project in one run, then builds each dataset,
or only those that are named, into output/<dataset>.

stage uploads output/<dataset> of each dataset, or only of those that are named,
to a trial server on this machine, which it starts in Docker. It refreshes and
builds nothing, and freezes no release.

  src/bronze/*.ts    each default-exports a Connection
  src/silver/*.ts    each default-exports a derived dataset, such as a View
  src/gold/*/*.ts    each default-exports a derived dataset or a DatasetBuilder;
                     card.md is beside the DatasetBuilder

Options:
  --no-refresh       build alone: build again from the tables of the last
                     refresh, when no file of src changed since
  --root <folder>    the folder of the project (default: .)
  --env-file <file>  load the variables of a file before the declarations load
  -h, --help         print this help

Exit codes:
  0  every dataset is built, or staged
  1  the refresh, a dataset or the trial server failed, a dataset to stage is
     not built, or the project cannot be loaded
  2  a wrong command line: the message, then this help
  9  Node cannot read the file of --env-file
  Ctrl-C ends the command by SIGINT, which a shell shows as 130`;

export function parseCommandLine(args: readonly string[]): CommandLine {
  const { values, positionals } = parse(args);
  if (values.help) return { kind: 'help' };
  const [command, ...names] = positionals;
  if (command === undefined) throw new UsageError('give a command');
  const project = {
    root: values.root,
    envFile: values['env-file'],
    names: new Set(names),
  };
  switch (command) {
    case 'build':
      return { kind: 'build', ...project, refresh: !values['no-refresh'] };
    case 'stage':
      if (values['no-refresh'])
        throw new UsageError('--no-refresh belongs to build alone');
      return { kind: 'stage', ...project };
    default:
      throw new UsageError(`unknown command "${command}"`);
  }
}

function parse(args: readonly string[]) {
  try {
    return parseArgs({
      args: [...args],
      allowPositionals: true,
      options: {
        root: { type: 'string', default: '.' },
        'env-file': { type: 'string' },
        'no-refresh': { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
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
}
