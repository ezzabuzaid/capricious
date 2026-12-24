import { mkdir, rename } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';

import { TemporaryFiles, isErrno } from '@zukhruf/fs';

export async function replaceFolder<Result>(
  folder: string,
  write: (draft: string) => Promise<Result>,
): Promise<Result> {
  const target = resolve(folder);
  const parent = dirname(target);
  await mkdir(parent, { recursive: true });
  await using beside = await new TemporaryFiles().directory(
    `${basename(target)}.draft-`,
    { parent },
  );
  const draft = join(beside.path, 'draft');
  const replaced = join(beside.path, 'replaced');
  // The rows come from private transcripts, and the draft keeps its mode.
  await mkdir(draft, { mode: 0o700 });
  const result = await write(draft);

  // A rename takes the place of an empty folder only, so the old one moves out first.
  await using undo = new AsyncDisposableStack();
  try {
    await rename(target, replaced);
    undo.defer(() => rename(replaced, target));
  } catch (error) {
    if (!isErrno(error, 'ENOENT')) throw error;
  }
  await rename(draft, target);
  undo.move();
  return result;
}
