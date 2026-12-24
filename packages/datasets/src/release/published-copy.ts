import { hash } from 'node:crypto';

import { type DirFileSystem, FileNotFoundError } from '@zukhruf/fs';

import { hfDownload } from './hf-download.ts';
import type { ReleaseRecord } from './release-record.ts';

export const card = 'README.md';

/** The files of a frozen release, as Hugging Face has them at its commit. */
export type PublishedCopy = {
  readonly files: DirFileSystem;
  // One sentence for each file that is not the one of the record.
  readonly changes: readonly string[];
};

async function hashFile(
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

export async function downloadCopy(
  repo: string,
  { commit, lock }: ReleaseRecord,
): Promise<PublishedCopy> {
  const files = await hfDownload(repo, commit, [
    card,
    ...Object.keys(lock.tables),
  ]);
  const copy = `The copy of ${lock.release} in ${repo} at ${commit}`;
  const recorded = [
    [card, lock.card] as const,
    ...Object.entries(lock.tables).map(
      ([path, { sha256 }]) => [path, sha256] as const,
    ),
  ];
  const changes = await Promise.all(
    recorded.map(async ([path, sha256]) => {
      const found = await hashFile(files, path);
      if (found === undefined) return [`${copy} has no ${path}.`];
      if (found !== sha256)
        return [
          `${copy} has another ${path} than its record: sha256 ${found}, not ${sha256}.`,
        ];
      return [];
    }),
  );
  return { files, changes: changes.flat() };
}

export function findChangedCopies(copies: readonly PublishedCopy[]): string[] {
  return copies.flatMap(({ changes }) => changes);
}
