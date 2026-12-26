import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

import { report } from '@zukhruf/errors';
import { z } from 'zod';

import { DatasetsCommandNotFoundError } from './errors.ts';

const manifestSchema = z.object({
  bin: z.object({ 'capricious-datasets': z.string() }),
});

// Starts the capricious-datasets bin of the project in the current folder.
// @capricious/cli does not depend on its package, or each release of elt would
// make every judge stage stale (ADR 0017). The bin takes the place of this
// process, as cargo and kubectl start theirs, so its stdio, its signals and its
// end need no code here. A child would get the SIGINT of a Ctrl-C twice, from
// the terminal and from its parent.
export function startDatasets(args: readonly string[]): void {
  try {
    start(installedBin(), args);
  } catch (error) {
    const reported = report(error);
    console.error(
      reported.kind === 'operational'
        ? `capricious: ${reported.message}`
        : reported.stack,
    );
    process.exitCode = 1;
  }
}

function start(bin: string, args: readonly string[]): never {
  // Only its type is optional: from Node 22.15 it is there on each platform,
  // and it throws on Windows.
  assert.ok(process.execve !== undefined);
  return process.execve(process.execPath, [
    process.execPath,
    ...process.execArgv,
    bin,
    ...args,
  ]);
}

function installedBin(): string {
  const project = createRequire(join(process.cwd(), 'package.json'));
  const path = installedManifest(project);
  const manifest = manifestSchema.safeParse(project(path));
  if (!manifest.success)
    throw new DatasetsCommandNotFoundError(
      'the installed @capricious/datasets is older than its command: update it with npm install @capricious/datasets@latest',
    );
  return resolve(dirname(path), manifest.data.bin['capricious-datasets']);
}

function installedManifest(project: NodeJS.Require): string {
  try {
    return project.resolve('@capricious/datasets/package.json');
  } catch (error) {
    if (
      Error.isError(error) &&
      'code' in error &&
      error.code === 'MODULE_NOT_FOUND'
    )
      throw new DatasetsCommandNotFoundError(
        '@capricious/datasets is not installed in this project: run npm install @capricious/datasets',
        { cause: error },
      );
    throw error;
  }
}
