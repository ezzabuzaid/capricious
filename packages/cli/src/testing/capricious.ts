import { fileURLToPath } from 'node:url';

import { Command } from '@zukhruf/process';

export const cli = fileURLToPath(new URL('../cli.ts', import.meta.url));

// The CLI as the bin runs it, in its own process, so its exit code is its own.
export async function capricious(...args: readonly string[]) {
  const run = await new Command(process.execPath, [cli, ...args], {
    env: process.env,
    clock: globalThis,
  }).run();
  return { ...run, lines: run.stdout.split('\n') };
}
