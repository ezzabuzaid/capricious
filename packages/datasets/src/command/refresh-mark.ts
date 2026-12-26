import { hash } from 'node:crypto';
import { glob, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { atomicWrite, isMissingFileError } from '@zukhruf/fs';
import plur from 'plur';
import z from 'zod';

import { srcDir } from './project.ts';
import { RefreshError } from './refresh-error.ts';

const markFile = z.record(z.string(), z.string());

/** Each `src/**\/*.ts` of the working directory, with the hash of its bytes. */
export type SourceHashes = Readonly<z.infer<typeof markFile>>;

// The snapshot of a FileSystem is one hash of every file, so it cannot leave
// out card.md or name what changed.
export async function hashSources(): Promise<SourceHashes> {
  const hashes: Record<string, string> = {};
  for await (const file of glob('**/*.ts', {
    cwd: srcDir,
    followSymlinks: true,
  })) {
    const path = join(srcDir, file);
    hashes[path] = await hashFile(path);
  }
  return hashes;
}

async function hashFile(path: string): Promise<string> {
  try {
    return hash('sha256', await readFile(path));
  } catch (error) {
    // A link whose target is gone. The loader names it when it is a declaration.
    if (isMissingFileError(error)) return 'no file';
    throw error;
  }
}

/**
 * The file beside a warehouse that says that it holds a whole refresh, and of
 * which sources.
 */
export class RefreshMark {
  readonly #path: string;

  constructor(warehouse: string) {
    this.#path = `${warehouse}.refreshed.json`;
  }

  async remove(): Promise<void> {
    await rm(this.#path, { force: true });
  }

  async write(sources: SourceHashes): Promise<void> {
    await atomicWrite(this.#path, `${JSON.stringify(sources, null, 2)}\n`, {
      clock: globalThis,
    });
  }

  /** Rejects unless the last refresh ended well, and of the sources there are. */
  async check(): Promise<void> {
    const refreshed = await this.#read();
    const now = await hashSources();
    const changed = [
      ...new Set([...Object.keys(refreshed), ...Object.keys(now)]),
    ]
      .filter((file) => refreshed[file] !== now[file])
      .sort();
    if (changed.length > 0)
      throw new RefreshError(
        [
          `${changed.length} ${plur('file', changed.length)} of ${srcDir} changed since the last refresh: run without --no-refresh`,
          ...changed,
        ].join('\n'),
      );
  }

  async #read(): Promise<SourceHashes> {
    try {
      return markFile.parse(JSON.parse(await readFile(this.#path, 'utf8')));
    } catch (error) {
      if (!isMissingFileError(error)) throw error;
      throw new RefreshError(
        'the last refresh did not finish, or another tool made the warehouse: run without --no-refresh',
        { cause: error },
      );
    }
  }
}
