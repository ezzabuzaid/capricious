import { hash } from 'node:crypto';

import { type DirFileSystem, FileNotFoundError } from '@zukhruf/fs';
import { DatasetCard } from '@zukhruf/hugging-face';

import { hfDownload } from './hf-download.ts';
import type { ReleaseLock } from './release-lock.ts';
import type { ReleaseRecord } from './release-record.ts';

export const card = 'README.md';

/** The files of a frozen release, as Hugging Face has them at its commit. */
export type PublishedCopy = {
  readonly files: DirFileSystem;
  // One sentence for each file that is not the one of the record.
  readonly changes: readonly string[];
};

export async function readCard({ files }: PublishedCopy): Promise<DatasetCard> {
  await using handle = await files.open(card);
  return DatasetCard.parse(card, await handle.readFile('utf8'));
}

export type FileDifference = {
  readonly path: string;
  readonly expected: string;
  /** The sha256 of the file, undefined when it is not there. */
  readonly found: string | undefined;
};

export async function hashFile(
  files: DirFileSystem,
  path: string,
): Promise<string | undefined> {
  try {
    await using handle = await files.open(path);
    return hash('sha256', await handle.readFile());
  } catch (error) {
    if (error instanceof FileNotFoundError) return undefined;
    throw error;
  }
}

/** The sha256 of each file that the lock names, by path. */
export function lockedFiles({
  card: cardHash,
  tables,
}: ReleaseLock): ReadonlyMap<string, string> {
  return new Map([
    [card, cardHash],
    ...Object.entries(tables).map(
      ([path, { sha256 }]) => [path, sha256] as const,
    ),
  ]);
}

/** Each file whose sha256 is not the expected one, or that is not there. */
export async function findDifferences(
  files: DirFileSystem,
  expected: ReadonlyMap<string, string>,
): Promise<FileDifference[]> {
  const compared = await Promise.all(
    [...expected].map(async ([path, sha256]) => ({
      path,
      expected: sha256,
      found: await hashFile(files, path),
    })),
  );
  return compared.filter((file) => file.found !== file.expected);
}

export async function downloadCopy(
  repo: string,
  { commit, lock }: ReleaseRecord,
): Promise<PublishedCopy> {
  const files = await hfDownload(
    repo,
    commit,
    [card, ...Object.keys(lock.tables)],
    {},
  );
  const copy = `The copy of ${lock.release} in ${repo} at ${commit}`;
  const differences = await findDifferences(files, lockedFiles(lock));
  return {
    files,
    changes: differences.map(({ path, expected, found }) =>
      found === undefined
        ? `${copy} has no ${path}.`
        : `${copy} has another ${path} than its record: sha256 ${found}, not ${expected}.`,
    ),
  };
}

export function findChangedCopies(copies: readonly PublishedCopy[]): string[] {
  return copies.flatMap(({ changes }) => changes);
}
