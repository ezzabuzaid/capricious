import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { report } from '@zukhruf/errors';
import { DirFileSystem, glob } from '@zukhruf/fs';
import type { z } from 'zod';

import { DeclarationError } from './errors.ts';

export type DeclaredFile = { readonly name: string; readonly file: string };

// A srcDir need not have each folder, and glob gives no file for an absent
// one. An absent srcDir is a wrong path: its own listing rejects with the
// FileNotFoundError that names it. A folder that the srcDir lists but that is a
// dangling link or a file is no absent one: its own listing rejects the same.
export async function declaredFiles(
  srcDir: string,
  folder: string,
): Promise<DeclaredFile[]> {
  const directory = join(srcDir, folder);
  const files = await glob(new DirFileSystem(directory), '*.ts');
  if (files.length === 0) {
    const entries = await new DirFileSystem(srcDir).readDir('.');
    if (entries.some(({ name }) => name === folder))
      await new DirFileSystem(directory).readDir('.');
  }
  return files.map((file) => ({
    name: basename(file, '.ts'),
    file: join(directory, file),
  }));
}

// The default export of <folder>/<name>.ts of srcDir with its file, as c12's
// loadConfig and Vite's loadConfigFromFile give a config with the file it
// came from. A name that is no file's stem in the folder is missing, with the
// names the folder has: each loader throws its own error for it, and loadConfig
// takes the defaults. Node gives a dangling link the error of a path with no
// file, so the listing tells the two apart: a name that the folder lists is a
// problem of its file.
export type Imported =
  | {
      readonly kind: 'found';
      readonly file: string;
      readonly declared: unknown;
    }
  | {
      readonly kind: 'missing';
      readonly folder: string;
      readonly known: readonly string[];
    };

export async function importDeclared(
  srcDir: string,
  folder: string,
  name: string,
): Promise<Imported> {
  const directory = join(srcDir, folder);
  const names = async () =>
    (await declaredFiles(srcDir, folder)).map((each) => each.name);
  if (basename(name) !== name)
    return { kind: 'missing', folder: directory, known: await names() };
  const file = join(directory, `${name}.ts`);
  try {
    return {
      kind: 'found',
      file,
      declared: (await importFile(file)).get('default'),
    };
  } catch (error) {
    if (!isNotFound(error, file)) throw error;
    const known = await names();
    if (!known.includes(name))
      return { kind: 'missing', folder: directory, known };
    throw new DeclarationError(
      file,
      [
        'cannot be opened: the folder lists it, but Node finds no file there, as for a symbolic link whose target is gone',
      ],
      { cause: error },
    );
  }
}

type Exports = ReadonlyMap<string, unknown>;

// A file that throws while Node loads it (a syntax error, a throw at the top
// level) is a problem of that file, so a command that loads every file names
// each one that fails. The cause keeps the error and its stack.
async function importFile(file: string): Promise<Exports> {
  try {
    const module: unknown = await import(pathToFileURL(file).href);
    return new Map(
      typeof module === 'object' && module !== null
        ? Object.entries(module)
        : [],
    );
  } catch (error) {
    if (isNotFound(error, file)) throw error;
    throw new DeclarationError(file, [`does not load: ${loadFailure(error)}`], {
      cause: error,
    });
  }
}

// The whole message of an error that a person can fix, as the reason can be on
// any line of it: hf prints a hint before its error.
function loadFailure(error: unknown): string {
  const reported = report(error);
  return reported.kind === 'operational'
    ? reported.message
    : String(error).replace(/\n.*/s, '');
}

// The problems of a DeclarationError, one per issue of the file's schema.
export function schemaProblems(issues: readonly z.core.$ZodIssue[]): string[] {
  return issues.map(
    ({ path, message }) =>
      `${path.length === 0 ? 'the default export' : path.join('.')}: ${message}`,
  );
}

// The folders that plan, dag and judge-check look a name up in.
const named = {
  evaluations: 'an evaluation',
  comparisons: 'a comparison',
  decisions: 'a decision',
  checks: 'a check',
} as const;

// The problems of a declaration whose name another declaration has too.
export async function nameProblems(
  srcDir: string,
  folder: keyof typeof named,
  name: string,
): Promise<string[]> {
  const problems: string[] = [];
  for (const [other, noun] of Object.entries(named)) {
    if (other === folder) continue;
    const clash = (await declaredFiles(srcDir, other)).find(
      (each) => each.name === name,
    );
    if (clash !== undefined)
      problems.push(
        `the file's name: is the name of ${noun} too, ${clash.file}`,
      );
  }
  return problems;
}

// The names that a declared list holds more than once, each once, in the
// order of their second place: a split, a system, a measure or a role named
// twice is a problem of the file.
export function repeated(names: readonly string[]): Set<string> {
  return new Set(names.filter((name, at) => names.indexOf(name) !== at));
}

// A file that does not load exports nothing, so it owns no value; its own load
// names its problem.
export async function* loadedFiles(
  srcDir: string,
  folder: string,
): AsyncGenerator<{
  readonly declared: DeclaredFile;
  readonly exports: Exports;
}> {
  for (const declared of await declaredFiles(srcDir, folder)) {
    let exports: Exports;
    try {
      exports = await importFile(declared.file);
    } catch (error) {
      if (error instanceof DeclarationError || isNotFound(error, declared.file))
        continue;
      throw error;
    }
    yield { declared, exports };
  }
}

// An ES module is evaluated once, so identity finds the file that declares
// value.
export async function findOwners(
  srcDir: string,
  folder: string,
  value: unknown,
): Promise<DeclaredFile[]> {
  const owners: DeclaredFile[] = [];
  for await (const { declared, exports } of loadedFiles(srcDir, folder))
    if (exports.get('default') === value) owners.push(declared);
  return owners;
}

// A missing import inside file is another failure.
function isNotFound(error: unknown, file: string): boolean {
  return (
    Error.isError(error) &&
    'code' in error &&
    error.code === 'ERR_MODULE_NOT_FOUND' &&
    'url' in error &&
    error.url === pathToFileURL(file).href
  );
}
