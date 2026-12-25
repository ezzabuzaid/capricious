import { devNull } from 'node:os';

import { Command, ExitError } from '@zukhruf/process';

// Neither the user's nor the system's git config: no hook and no signing.
// Gives what git prints.
export async function git(
  folder: string,
  ...args: readonly string[]
): Promise<string> {
  const run = await new Command('git', args, {
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: devNull,
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
    clock: globalThis,
    cwd: folder,
  }).run();
  if (run.exitCode !== 0) throw new ExitError(`git ${String(args[0])}`, run);
  return run.stdout;
}
