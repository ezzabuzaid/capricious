import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { Command, ExitError } from '@zukhruf/process';

import { cli } from './capricious.ts';

// The records in a root. A test cannot know the key in a record's name, so it
// asks here for the path. Each path is from the root, as the bin prints it.
export class DecisionRecords {
  readonly #root: string;
  readonly #outDir: string;

  constructor(root: string, outDir = 'output') {
    this.#root = root;
    this.#outDir = outDir;
  }

  async only(decision: string): Promise<string> {
    const folder = `${this.#outDir}/decisions/${decision}`;
    const names = await readdir(join(this.#root, folder));
    const [name] = names;
    if (name === undefined || names.length > 1)
      throw new Error(
        `${folder} has ${names.length} entries, not one record: ${names.join(' ')}`,
      );
    return `${folder}/${name}`;
  }

  // Confirms a decision that does not ship, and gives the path of its record.
  async confirm(decision: string, signal: AbortSignal): Promise<string> {
    const run = await new Command(
      process.execPath,
      [cli, 'confirm', decision, '--root', this.#root],
      { env: process.env, clock: globalThis },
    ).run({ signal });
    if (run.exitCode !== 3)
      throw new ExitError(
        `confirm ${decision}, which must end with exit code 3 as the decision does not ship,`,
        run,
      );
    return this.only(decision);
  }
}
