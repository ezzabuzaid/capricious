import { glob } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { inspect } from 'node:util';

import {
  CompositeDataset,
  Connection,
  type DeclaredDataset,
  DerivedDataset,
} from '@eltjs/elt';
import { SQLiteDestination, type SQLiteTable, View } from '@eltjs/elt-sqlite';
import plur from 'plur';

import {
  DeclarationError,
  declaredFiles,
  importDeclared,
} from '@capricious/declarations/folder-loader';

import { DatasetBuilder } from '../dataset-builder.ts';
import { LinkedGroups } from '../linked-groups/linked-groups.ts';

export const srcDir = 'src';

type Declared<T> = { readonly file: string; readonly value: T };

export type Project = {
  readonly connections: readonly Connection<SQLiteTable>[];
  /** Without the views that a DatasetBuilder brings. */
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
  is: (value): value is DeclaredDataset<SQLiteTable> =>
    isDerived(value) && !(value instanceof DatasetBuilder),
};
const gold: Holds<DeclaredDataset<SQLiteTable>> = {
  what: 'a DatasetBuilder, or a derived dataset of @eltjs/elt, such as a View',
  is: isDerived,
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
  const goldFiles = await srcFiles('gold/*/*.ts');
  for (const folder of new Set(goldFiles.map((file) => dirname(file))))
    derived.push(...(await loadFolder(folder, gold, problems)));
  if (problems.length > 0) throw refusal(problems);

  const datasets = derived.filter(
    (each): each is Declared<DatasetBuilder> =>
      each.value instanceof DatasetBuilder,
  );
  const [first] = datasets;
  if (first === undefined)
    throw refusal([
      new DeclarationError(`${srcDir}/gold`, [
        'no file of a folder in it default-exports a DatasetBuilder, so there is nothing to build',
      ]),
    ]);
  const brought = new Set<unknown>(
    datasets.flatMap(({ value }) => value.members),
  );
  const listed = derived.filter(({ value }) => !brought.has(value));
  const clashes = [
    ...sameNames(
      connections.map(({ file, value }) => ({
        file,
        name: value.name,
        value,
        broughtBy: file,
        member: false,
      })),
    ),
    ...sameNames(derivedNames(derived, listed)),
    ...sameRepos(datasets),
    ...otherWarehouses(connections, derived),
    ...undeclaredViews(datasets, derived),
  ];
  if (clashes.length > 0) throw refusal(clashes);
  return {
    connections: connections.map(({ value }) => value),
    derived: listed.map(({ value }) => value),
    datasets,
    warehouse: first.value.members[0].into.path,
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

// A DatasetBuilder of another copy can extend the CompositeDataset of this one,
// so it is asked for what it is before its layer is.
const declarable = [
  { type: Connection, from: '@eltjs/elt' },
  { type: DerivedDataset, from: '@eltjs/elt' },
  { type: CompositeDataset, from: '@eltjs/elt' },
  { type: DatasetBuilder, from: '@capricious/datasets' },
  { type: LinkedGroups, from: '@capricious/datasets' },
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

type Named = {
  readonly file: string;
  readonly name: string;
  readonly value: unknown;
  /** The file that gives the value to the pipeline. */
  readonly broughtBy: string;
  /** Whether that file brings it in a dataset or composite. */
  readonly member: boolean;
};

/** Each name that the pipeline gets, with the file that brings it there. */
function derivedNames(
  derived: readonly Declared<DeclaredDataset<SQLiteTable>>[],
  listed: typeof derived,
): Named[] {
  const files = new Map<unknown, string>(
    derived.map(({ file, value }) => [value, file]),
  );
  return listed.flatMap(({ file, value }) =>
    value instanceof CompositeDataset
      ? [
          { file, name: value.name, value, broughtBy: file, member: false },
          ...value.members.map((member) => {
            const own = files.get(member);
            return {
              file: own === undefined ? file : `${own} (in ${file})`,
              name: member.name,
              value: member,
              broughtBy: file,
              member: true,
            };
          }),
        ]
      : [{ file, name: value.name, value, broughtBy: file, member: false }],
  );
}

function sameNames(named: readonly Named[]): DeclarationError[] {
  const problems: DeclarationError[] = [];
  const first = new Map<string, Named>();
  for (const each of named) {
    const { file, name, value, broughtBy } = each;
    const other = first.get(name);
    if (other === undefined) first.set(name, each);
    else if (other.value !== value)
      problems.push(
        new DeclarationError(file, [
          `the name "${name}" is the name of ${other.file} too`,
        ]),
      );
    else if (value instanceof View && (each.member || other.member))
      problems.push(
        new DeclarationError(broughtBy, [
          `one view, "${name}", belongs to this file and to ${other.broughtBy}: a view belongs to one dataset or composite, so give each a view of its own`,
        ]),
      );
    else
      problems.push(
        new DeclarationError(broughtBy, [
          `it brings "${name}", which ${other.broughtBy} brings too: keep it in one of the two`,
        ]),
      );
  }
  return problems;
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

/** The groups and links that no refresh makes, so a build would read old ones, or none. */
function undeclaredViews(
  datasets: readonly Declared<DatasetBuilder>[],
  derived: readonly Declared<DeclaredDataset<SQLiteTable>>[],
): DeclarationError[] {
  const declared = new Set<unknown>(
    derived.flatMap(({ value }) =>
      value instanceof CompositeDataset ? value.members : [value],
    ),
  );
  const problem = (file: string, what: string) =>
    new DeclarationError(file, [
      `${what}, which no file of ${srcDir}/silver or ${srcDir}/gold default-exports, so no refresh makes it: default-export it, or the dataset that it is a member of, such as its LinkedGroups, from a file of ${srcDir}/silver`,
    ]);
  return [
    ...datasets.flatMap(({ file, value: { roles } }) =>
      roles.groups instanceof View && !declared.has(roles.groups)
        ? [problem(file, `its groups are the view "${roles.groups.name}"`)]
        : [],
    ),
    ...derived.flatMap(({ file, value }) =>
      value instanceof LinkedGroups
        ? value.from
            .filter((view) => !declared.has(view))
            .map((view) =>
              problem(file, `it takes links from the view "${view.name}"`),
            )
        : [],
    ),
  ];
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
