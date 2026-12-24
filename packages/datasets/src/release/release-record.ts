import { readFile, readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';

import z from 'zod';

import { InvalidReleaseLock } from './invalid-release-lock.ts';
import { ReleaseLock, lockFile } from './release-lock.ts';

const recordFile = z.strictObject({
  commit: z.string().regex(/^[0-9a-f]{40}$/),
  lock: lockFile,
});

export type ReleaseRecord = {
  readonly commit: string;
  readonly lock: ReleaseLock;
};

// `2026-12-22.10` comes after `2026-12-22.9`.
const { compare: byName } = new Intl.Collator('en', { numeric: true });

async function readRecord(
  path: string,
  release: string,
): Promise<ReleaseRecord> {
  const text = await readFile(path, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new InvalidReleaseLock(`${path} is not valid JSON.`, {
      cause: error,
    });
  }
  const result = recordFile.safeParse(parsed);
  if (!result.success)
    throw new InvalidReleaseLock(
      `${path} is not the record of a release: ${z.prettifyError(result.error)}`,
      { cause: result.error },
    );
  const { digest, ...content } = result.data.lock;
  const lock = new ReleaseLock(content);
  if (lock.digest !== digest)
    throw new InvalidReleaseLock(
      `${path} stores digest ${digest}, but its content hashes to ${lock.digest}.`,
    );
  if (lock.release !== release)
    throw new InvalidReleaseLock(
      `${path} holds the release ${lock.release}, and its name says ${release}.`,
    );
  return { commit: result.data.commit, lock };
}

/** The record of each frozen release, the oldest first. */
export async function readRecords(folder: string): Promise<ReleaseRecord[]> {
  const releases = (await readdir(folder))
    .filter((file) => file.endsWith('.json'))
    .map((file) => basename(file, '.json'))
    .sort(byName);
  return await Promise.all(
    releases.map((release) =>
      readRecord(join(folder, `${release}.json`), release),
    ),
  );
}
