import { devNull } from 'node:os';

import { Command, type Completed, ExitError } from '@zukhruf/process';

import { MissingRepositoryError, OtherRepositoryError } from './errors.ts';

// The user's git config, which can hold a safe.directory.
const config =
  /^GIT_CONFIG_(?:GLOBAL|SYSTEM|NOSYSTEM|COUNT|(?:KEY|VALUE)_\d+|PARAMETERS)$/;

// The user's way to a remote, where a partial clone gets an object that it
// lacks: the programs, with git's own helpers, the login and the protocols.
const transport =
  /^GIT_(?:SSH|SSL_|HTTP_|PROXY_|TCP_|(?:ASKPASS|TERMINAL_PROMPT|ALLOW_PROTOCOL|PROTOCOL_FROM_USER|SMART_HTTP|CURL_FTP_NO_EPSV|USER_AGENT|OVERRIDE_VIRTUAL_HOST|EXEC_PATH)$)/;

// Runs git on the repository that the folder is in, as it is on disk: no
// `GIT_` variable of the caller but its git config and its way to a remote
// reaches git, and no replace ref (git-replace(1)) and no graft file
// (gitrepository-layout(5)) cuts the history. The folder can be on another
// mount than the top of its repository, where git by itself stops looking. A
// GIT_DIR of another repository, or of none, is refused. Every call gets this,
// as what git answers decides what a command does.
export async function git(
  cwd: string,
  args: readonly string[],
  environment: NodeJS.ProcessEnv = {},
): Promise<Completed> {
  const { GIT_DIR } = process.env;
  if (GIT_DIR !== undefined) {
    const from = process.cwd();
    const named = await repository(from, { GIT_DIR });
    if (named === undefined) throw new MissingRepositoryError(GIT_DIR, from);
    const found = await repository(cwd);
    if (named !== found) throw new OtherRepositoryError(found, named);
  }
  return await run(cwd, args, environment);
}

// The folder that every worktree of a repository shares, or undefined when git
// finds none. In English whatever the locale, as git has no code for it.
async function repository(
  cwd: string,
  environment: NodeJS.ProcessEnv = {},
): Promise<string | undefined> {
  const read = await run(
    cwd,
    ['rev-parse', '--path-format=absolute', '--git-common-dir'],
    { LC_ALL: 'C', ...environment },
  );
  if (read.exitCode === 128 && read.stderr.includes('not a git repository'))
    return undefined;
  if (read.exitCode !== 0) throw new ExitError('git rev-parse', read);
  return read.stdout.trimEnd();
}

function run(
  cwd: string,
  args: readonly string[],
  environment: NodeJS.ProcessEnv,
): Promise<Completed> {
  const kept = Object.entries(process.env).filter(
    ([name]) =>
      !name.startsWith('GIT_') || config.test(name) || transport.test(name),
  );
  return new Command(
    'git',
    [
      '--no-replace-objects',
      // The empty graft file below is no use of grafts to warn about.
      '-c',
      'advice.graftFileDeprecated=false',
      ...args,
    ],
    {
      env: {
        ...Object.fromEntries(kept),
        GIT_GRAFT_FILE: devNull,
        GIT_DISCOVERY_ACROSS_FILESYSTEM: '1',
        ...environment,
      },
      clock: globalThis,
      cwd,
    },
  ).run();
}
