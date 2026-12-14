import { glob } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { z } from 'zod';

import { DeclarationError } from './errors.ts';

export type DeclaredFile = { readonly name: string; readonly file: string };

export async function declaredFiles(
  srcDir: string,
  folder: string,
): Promise<DeclaredFile[]> {
  const files = await Array.fromAsync(
    glob('*.ts', { cwd: join(srcDir, folder) }),
  );
  return files.toSorted().map((file) => ({
    name: basename(file, '.ts'),
    file: join(srcDir, folder, file),
  }));
}

// A file that throws while Node loads it (a syntax error, a throw at the top
// level) is a problem of that file, so a command that loads every file names
// each one that fails. The cause keeps the error and its stack.
export async function defaultExport(file: string): Promise<unknown> {
  let module: { readonly default?: unknown };
  try {
    module = await import(pathToFileURL(file).href);
  } catch (error) {
    if (isNotFound(error, file)) throw error;
    const [first] = String(error).split('\n', 1);
    throw new DeclarationError(file, [`does not load: ${first}`], {
      cause: error,
    });
  }
  return module.default;
}

// The problems of a DeclarationError, one per issue of the file's schema.
export function schemaProblems(issues: readonly z.core.$ZodIssue[]): string[] {
  return issues.map(
    ({ path, message }) =>
      `${path.length === 0 ? 'the default export' : path.join('.')}: ${message}`,
  );
}

// An ES module is evaluated once, so identity finds the file that declares
// value. A file that does not load exports nothing, so it owns no value; its
// own load names its problem.
export async function findOwners(
  srcDir: string,
  folder: string,
  value: unknown,
): Promise<DeclaredFile[]> {
  const owners: DeclaredFile[] = [];
  for (const declared of await declaredFiles(srcDir, folder)) {
    let exported: unknown;
    try {
      exported = await defaultExport(declared.file);
    } catch (error) {
      if (error instanceof DeclarationError) continue;
      throw error;
    }
    if (exported === value) owners.push(declared);
  }
  return owners;
}

// A missing import inside file is another failure.
export function isNotFound(error: unknown, file: string): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    error.code === 'ERR_MODULE_NOT_FOUND' &&
    'url' in error &&
    error.url === pathToFileURL(file).href
  );
}
