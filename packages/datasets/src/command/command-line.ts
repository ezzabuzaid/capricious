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
    }
  | {
      readonly kind: 'publish';
      readonly root: string;
      readonly envFile: string | undefined;
      readonly name: string;
      readonly yes: boolean;
    };

export const usage = `Usage: capricious-datasets build [dataset...] [options]
       capricious-datasets stage [dataset...] [options]
       capricious-datasets publish <dataset> [--yes] [options]

build refreshes every table of the project in one run, then builds each dataset,
or only those that are named, into output/<dataset>.

stage uploads output/<dataset> of each dataset, or only of those that are named,
to a trial server on this machine, which it starts in Docker. It refreshes and
builds nothing, and freezes no release.

publish prints what an upload of output/<dataset> to huggingface.co would do.
With --yes it uploads the draft, reads it back and freezes the release in
releases/<dataset>. An upload cannot be taken back.

  src/bronze/*.ts    each default-exports a Connection
  src/silver/*.ts    each default-exports a derived dataset, such as a View
  src/gold/*/*.ts    each default-exports a derived dataset or a DatasetBuilder;
                     card.md is beside the DatasetBuilder

Options:
  --no-refresh       build alone: build again from the tables of the last
                     refresh, when no file of src changed since
  --yes              publish alone: upload, in place of the plan alone
  --root <folder>    the folder of the project (default: .)
  --env-file <file>  load the variables of a file before the declarations load
  -h, --help         print this help

Exit codes:
  0  every dataset is built, or staged; the release is published, or its plan
     is printed
  1  the refresh, a dataset or the trial server failed, a dataset to stage is
     not built, the release is refused or its upload failed, or the project
     cannot be loaded
  2  a wrong command line: the message, then this help
  9  Node cannot read the file of --env-file
  Ctrl-C ends the command by SIGINT, which a shell shows as 130`;

export function parseCommandLine(args: readonly string[]): CommandLine {
  const { values, positionals } = parse(args);
  if (values.help) return { kind: 'help' };
  const [command, ...names] = positionals;
  if (command === undefined) throw new UsageError('give a command');
  if (values['no-refresh'] && command !== 'build')
    throw new UsageError('--no-refresh belongs to build alone');
  if (values.yes && command !== 'publish')
    throw new UsageError('--yes belongs to publish alone');
  const project = { root: values.root, envFile: values['env-file'] };
  switch (command) {
    case 'build':
      return {
        kind: 'build',
        ...project,
        names: new Set(names),
        refresh: !values['no-refresh'],
      };
    case 'stage':
      return { kind: 'stage', ...project, names: new Set(names) };
    case 'publish': {
      const [name, ...others] = names;
      if (name === undefined || others.length > 0)
        throw new UsageError('publish takes the name of one dataset');
      return { kind: 'publish', ...project, name, yes: values.yes };
    }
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
        yes: { type: 'boolean', default: false },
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
