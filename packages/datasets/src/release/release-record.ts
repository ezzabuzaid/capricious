import { readFile, readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';

import z from 'zod';

import { InvalidReleaseLock } from './invalid-release-lock.ts';
import {
  type ReleaseLock,
  lockFile,
  parseReleaseLock,
} from './release-lock.ts';

// Hugging Face names a commit by its SHA-1 or its SHA-256.
const recordFile = z.strictObject({
  commit: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
  lock: lockFile,
});

export type ReleaseRecord = {
  readonly commit: string;
  readonly lock: ReleaseLock;
};

/** The order of the names of releases: `2026-12-22.10` comes after `2026-12-22.9`. */
export const { compare: compareReleases } = new Intl.Collator('en', {
  numeric: true,
});

async function readRecord(
  path: string,
  release: string,
): Promise<ReleaseRecord> {
  const text = await readFile(path, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new InvalidReleaseLock(path, { kind: 'not JSON', cause: error });
  }
  const result = recordFile.safeParse(parsed);
  if (!result.success)
    throw new InvalidReleaseLock(path, {
      kind: 'not a record',
      cause: result.error,
    });
  const lock = parseReleaseLock(path, result.data.lock);
  if (lock.release !== release)
    throw new InvalidReleaseLock(path, {
      kind: 'other release',
      held: lock.release,
      named: release,
    });
  return { commit: result.data.commit, lock };
}

/** The record of each frozen release, the oldest first. */
export async function readRecords(folder: string): Promise<ReleaseRecord[]> {
  const releases = (await readdir(folder))
    .filter((file) => file.endsWith('.json'))
    .map((file) => basename(file, '.json'))
    .sort(compareReleases);
  return await Promise.all(
    releases.map((release) =>
      readRecord(join(folder, `${release}.json`), release),
    ),
  );
}
