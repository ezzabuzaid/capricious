import { Command, type Completed } from '@zukhruf/process';

export function git(
  cwd: string,
  args: readonly string[],
  environment: NodeJS.ProcessEnv = {},
): Promise<Completed> {
  return new Command('git', args, {
    env: { ...process.env, ...environment },
    clock: globalThis,
    cwd,
  }).run();
}
