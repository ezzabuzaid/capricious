import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

import { syncDirectory } from '@zukhruf/fs';

// Makes the folder at path, and those above it that are missing, so that a
// power loss does not take it back with the judgments in it: a new folder is
// an entry of its parent, and durableWrite syncs only the folder of its file.
// Whoever makes the folder first has to do it, as nobody after can tell.
export async function makeDurableFolder(path: string): Promise<void> {
  const folder = resolve(path);
  const first = await mkdir(folder, { recursive: true });
  if (first === undefined) return;
  for (let made = folder; made.length >= first.length; made = dirname(made))
    await syncDirectory(dirname(made));
}
