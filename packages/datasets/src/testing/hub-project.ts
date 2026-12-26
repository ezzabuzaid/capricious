import { chmod, readFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';

import { Command } from '@zukhruf/process';
import z from 'zod';

import { bin, datasetProject } from './dataset-project.ts';
import type { HfFault } from './hub-hf.ts';
import { Hub } from './hub.ts';

const call = z.object({
  pid: z.number(),
  args: z.array(z.string()),
  token: z.string().optional(),
});

const hf = `#!/usr/bin/env node
import(${JSON.stringify(new URL('hub-hf.ts', import.meta.url).href)})
  .then(({ hf }) => hf(require('node:path').join(__dirname, '../hub'), process.argv.slice(2)));
`;

/**
 * A project with a stand-in for hf that keeps repositories in a folder. The hf
 * of trialProject keeps none, as stage only uploads.
 */
export async function hubProject(files: Readonly<Record<string, string>>) {
  await using resources = new AsyncDisposableStack();
  const { path } = resources.use(
    await datasetProject({
      ...files,
      'stand-in/hf': hf,
      'hub/calls.jsonl': '',
    }),
  );
  await chmod(join(path, 'stand-in/hf'), 0o755);
  const held = resources.move();
  return {
    path,
    hub: new Hub(join(path, 'hub/repositories')),
    /** Each start of hf, in order. */
    async calls() {
      return (await readFile(join(path, 'hub/calls.jsonl'), 'utf8'))
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => call.parse(JSON.parse(line)));
    },
    /** The text of a file of the project. */
    read(file: string): Promise<string> {
      return readFile(join(path, file), 'utf8');
    },
    command(
      args: readonly string[],
      env: Readonly<Record<string, string>> & {
        readonly HF_FAULT?: HfFault;
      } = {},
    ): Command {
      return new Command(process.execPath, [bin, ...args], {
        cwd: path,
        env: {
          ...process.env,
          PATH: [join(path, 'stand-in'), process.env['PATH']].join(delimiter),
          HF_ENDPOINT: undefined,
          HUGGINGFACE_CO_STAGING: undefined,
          ...env,
        },
        clock: globalThis,
      });
    },
    async [Symbol.asyncDispose]() {
      await held.disposeAsync();
    },
  };
}
