import { symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { TemporaryFiles } from '@zukhruf/fs';

const nodeModules = fileURLToPath(
  new URL('../../../../node_modules', import.meta.url),
);

// A folder with the declared files, which the bin runs on, removed on
// disposal. The declarations import the workspace's packages, which Node
// finds through node_modules beside them.
export async function temporaryRoot(files: Readonly<Record<string, string>>) {
  await using resources = new AsyncDisposableStack();
  const folder = resources.use(
    await new TemporaryFiles().directory('capricious-', { files }),
  );
  await symlink(nodeModules, join(folder.path, 'node_modules'), 'junction');
  resources.move();
  return folder;
}
