import { hash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { isMissingFileError } from '@zukhruf/fs';
import z from 'zod';

import { InvalidReleaseLock } from './invalid-release-lock.ts';
import { lockedFiles } from './published-copy.ts';
import { type ReleaseLock, parseReleaseLock } from './release-lock.ts';

export const lockPath = 'release.lock.json';

export type Draft = {
  readonly lock: ReleaseLock;
  readonly lockText: string;
  readonly lockHash: string;
  /** The sha256 of each file of the draft, the lock too, by path. */
  readonly files: ReadonlyMap<string, string>;
};

/** The draft in a folder, or why there is none to upload. */
export async function readDraft(folder: string): Promise<Draft | string> {
  const path = join(folder, lockPath);
  try {
    const lockText = await readFile(path, 'utf8');
    const lock = parseReleaseLock(path, JSON.parse(lockText));
    const lockHash = hash('sha256', lockText);
    return {
      lock,
      lockText,
      lockHash,
      files: new Map([...lockedFiles(lock), [lockPath, lockHash]]),
    };
  } catch (error) {
    if (isMissingFileError(error)) return 'it is not built';
    if (error instanceof SyntaxError || error instanceof z.ZodError)
      return `${path} is no release lock of this version`;
    if (error instanceof InvalidReleaseLock)
      return `${path} is not as the build wrote it`;
    throw error;
  }
}
