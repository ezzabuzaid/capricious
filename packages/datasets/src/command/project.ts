import { glob } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { inspect } from 'node:util';

import {
  CompositeDataset,
  Connection,
  type DeclaredDataset,
  DerivedDataset,
} from '@eltjs/elt';
import { SQLiteDestination, type SQLiteTable } from '@eltjs/elt-sqlite';
import plur from 'plur';

import {
  DeclarationError,
  declaredFiles,
  importDeclared,
} from '@capricious/declarations/folder-loader';

import { DatasetBuilder } from '../dataset-builder.ts';
import { sqliteKey } from './sqlite-key.ts';

export const srcDir = 'src';

type Declared<T> = { readonly file: string; readonly value: T };

export type Project = {
  readonly connections: readonly Connection<SQLiteTable>[];
  readonly derived: readonly DeclaredDataset<SQLiteTable>[];
  readonly datasets: readonly Declared<DatasetBuilder>[];
  /** The path of the one SQLite file that every declaration writes. */
  readonly warehouse: string;
};

type Holds<T> = {
  readonly what: string;
  is(value: unknown): value is T;
};

const bronze: Holds<Connection<SQLiteTable>> = {
  what: 'a Connection of @eltjs/elt',
  is: (value) => value instanceof Connection,
};
const silver: Holds<DeclaredDataset<SQLiteTable>> = {
  what: 'a derived dataset of @eltjs/elt, such as a View',
  is: isDerived,
};
const gold: Holds<DatasetBuilder | DeclaredDataset<SQLiteTable>> = {
  what: 'a DatasetBuilder, or a derived dataset of @eltjs/elt, such as a View',
  is: (value) => value instanceof DatasetBuilder || isDerived(value),
};

function isDerived(value: unknown): value is DeclaredDataset<SQLiteTable> {
  return value instanceof DerivedDataset || value instanceof CompositeDataset;
}

/** The declarations below `src` of the working directory. */
export async function loadProject(): Promise<Project> {
  const problems: DeclarationError[] = [];
  const connections = await loadFolder('bronze', bronze, problems);
  const derived = await loadFolder('silver', silver, problems);
  for (const file of await srcFiles('gold/*.ts')) {
    const name = basename(file, '.ts');
    problems.push(
      new DeclarationError(join(srcDir, file), [
        `it is in no folder of its own: move it to ${join(srcDir, 'gold', name, `${name}.ts`)}, or out of ${srcDir}/gold when it is a helper`,
      ]),
    );
  }
  const datasets: Declared<DatasetBuilder>[] = [];
  const goldFiles = await srcFiles('gold/*/*.ts');
  for (const folder of new Set(goldFiles.map((file) => dirname(file))))
    for (const { file, value } of await loadFolder(folder, gold, problems))
      if (value instanceof DatasetBuilder) datasets.push({ file, value });
      else derived.push({ file, value });
  if (problems.length > 0) throw refusal(problems);

  const [first] = datasets;
  if (first === undefined)
    throw refusal([
      new DeclarationError(`${srcDir}/gold`, [
        'no file of a folder in it default-exports a DatasetBuilder, so there is nothing to build',
      ]),
    ]);
  const declared = withMembers(derived);
  const clashes = [
    // elt keeps two connections apart whose names differ only in case.
    ...sameNames(connections, (name) => name),
    ...sameNames(declared, sqliteKey),
    ...sameNames(datasets, sqliteKey),
    ...sameRepos(datasets),
    ...otherWarehouses(connections, derived),
    ...undeclaredViews(datasets, declared),
  ];
  if (clashes.length > 0) throw refusal(clashes);
  return {
    connections: connections.map(({ value }) => value),
    derived: derived.map(({ value }) => value),
    datasets,
    warehouse: first.value.roles.groups.into.path,
  };
}

// A folder that is a symbolic link is a folder too, which the glob of
// @zukhruf/fs does not follow.
async function srcFiles(pattern: string): Promise<string[]> {
  const files = await Array.fromAsync(
    glob(pattern, { cwd: srcDir, followSymlinks: true }),
  );
  return files.sort();
}

function refusal(problems: readonly DeclarationError[]): AggregateError {
  return new AggregateError(
    problems,
    `the project has ${problems.length} wrong ${plur('declaration', problems.length)}, so nothing is refreshed or built`,
  );
}

async function loadFolder<T>(
  folder: string,
  holds: Holds<T>,
  problems: DeclarationError[],
): Promise<Declared<T>[]> {
  const loaded: Declared<T>[] = [];
  for (const { name, file } of await declaredFiles(srcDir, folder)) {
    try {
      const imported = await importDeclared(srcDir, folder, name);
      const value = imported.kind === 'found' ? imported.declared : undefined;
      const copied = otherCopy(value);
      if (copied !== undefined)
        problems.push(
          new DeclarationError(file, [
            `the default export is ${describe(value)} of another copy of ${copied} than the one that this command uses: npm ls ${copied} lists the copies, and only one can stay`,
          ]),
        );
      else if (holds.is(value)) loaded.push({ file, value });
      else
        problems.push(
          new DeclarationError(file, [
            `the default export is ${describe(value)}; it must be ${holds.what}`,
          ]),
        );
    } catch (error) {
      if (!(error instanceof DeclarationError)) throw error;
      problems.push(error);
    }
  }
  return loaded;
}

function describe(value: unknown): string {
  return value === undefined
    ? 'missing'
    : inspect(value, { depth: -1, maxStringLength: 40 });
}

const declarable = [
  { type: Connection, from: '@eltjs/elt' },
  { type: DerivedDataset, from: '@eltjs/elt' },
  { type: CompositeDataset, from: '@eltjs/elt' },
  { type: DatasetBuilder, from: '@capricious/datasets' },
] as const;

/** The package of a class that has the right name and is not the one here. */
function otherCopy(value: unknown): string | undefined {
  const names = new Set<string>();
  for (
    let each = value;
    typeof each === 'object' && each !== null;
    each = Reflect.getPrototypeOf(each)
  ) {
    const made: unknown = Reflect.get(each, 'constructor');
    if (typeof made === 'function') names.add(made.name);
  }
  return declarable.find(
    ({ type }) => names.has(type.name) && !(value instanceof type),
  )?.from;
}

type Named = Declared<{ readonly name: string }>;

/** Each composite and what it holds, since elt gives every one of them a name. */
function withMembers(
  derived: readonly Declared<DeclaredDataset<SQLiteTable>>[],
): Declared<DeclaredDataset<SQLiteTable>>[] {
  return derived.flatMap(({ file, value }) =>
    value instanceof CompositeDataset
      ? [value, ...value.members].map((each) => ({ file, value: each }))
      : [{ file, value }],
  );
}

/** `keyOf` gives one key to names that are one name. */
function sameNames(
  declared: readonly Named[],
  keyOf: (name: string) => string,
): DeclarationError[] {
  const problems: DeclarationError[] = [];
  const first = new Map<string, Named>();
  for (const each of declared) {
    const key = keyOf(each.value.name);
    const other = first.get(key);
    if (other === undefined) first.set(key, each);
    else problems.push(new DeclarationError(each.file, [clash(each, other)]));
  }
  return problems;
}

function clash({ value }: Named, other: Named): string {
  const { name } = value;
  if (value === other.value)
    return `it brings "${name}", which ${other.file} brings too: keep it in one of the two`;
  const taken = `the name "${name}" is the name of ${other.file} too`;
  return name === other.value.name
    ? taken
    : `${taken}, which writes it "${other.value.name}": names that differ only in case are one name`;
}

/** Two datasets of one repo would replace the release of each other there. */
function sameRepos(
  datasets: readonly Declared<DatasetBuilder>[],
): DeclarationError[] {
  const problems: DeclarationError[] = [];
  const first = new Map<string, Declared<DatasetBuilder>>();
  for (const each of datasets) {
    const { repo } = each.value;
    const other = first.get(repo);
    if (other === undefined) first.set(repo, each);
    else if (other.value !== each.value)
      problems.push(
        new DeclarationError(each.file, [
          `the repo "${repo}" is the repo of ${other.file} too`,
        ]),
      );
  }
  return problems;
}

/** The views that no refresh makes, so a build would read old ones, or none. */
function undeclaredViews(
  datasets: readonly Declared<DatasetBuilder>[],
  declared: readonly Declared<DeclaredDataset<SQLiteTable>>[],
): DeclarationError[] {
  const made = new Set<unknown>(declared.map(({ value }) => value));
  return datasets.flatMap(({ file, value: { views } }) => {
    const problems = views
      .filter((view) => !made.has(view))
      .map(({ name }) => {
        const other = declared.find(({ value }) => value.name === name);
        return other === undefined
          ? `it reads the view "${name}", which no file of ${srcDir}/silver or ${srcDir}/gold default-exports, so no refresh makes it: default-export it, or the dataset that it is a member of, from a file of ${srcDir}/silver or of a folder of ${srcDir}/gold`
          : `it reads a view "${name}" that is not the one of ${other.file}: import it from there, or give one of the two another name`;
      });
    return problems.length > 0 ? [new DeclarationError(file, problems)] : [];
  });
}

function otherWarehouses(
  connections: readonly Declared<Connection<SQLiteTable>>[],
  derived: readonly Declared<DeclaredDataset<SQLiteTable>>[],
): DeclarationError[] {
  const written = [
    ...connections.map(({ file, value }) => ({
      file,
      into: value.destination,
    })),
    ...derived.map(({ file, value }) => ({
      file,
      into: (value instanceof CompositeDataset ? value.members[0] : value).into,
    })),
  ];
  const problems: DeclarationError[] = [];
  let first: { readonly file: string; readonly path: string } | undefined;
  for (const { file, into } of written) {
    if (!(into instanceof SQLiteDestination)) {
      problems.push(
        new DeclarationError(file, [
          'it writes no SQLiteDestination of @eltjs/elt-sqlite, and a dataset is built from one SQLite file',
        ]),
      );
      continue;
    }
    const { path } = into;
    first ??= { file, path };
    if (path !== first.path)
      problems.push(
        new DeclarationError(file, [
          `it writes ${path}, and ${first.file} writes ${first.path}: a project has one warehouse`,
        ]),
      );
  }
  return problems;
}
