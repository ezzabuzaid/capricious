import { readFile } from 'node:fs/promises';
import { isAbsolute, relative, sep } from 'node:path';

import { CompositeDataset } from '@eltjs/elt';
import type { SQLiteDestination, SQLiteTable, View } from '@eltjs/elt-sqlite';

import { checkCopies, checkRelease } from './checks/release-checks.ts';
import type { FailedCheck } from './checks/release-refused.ts';
import { DeclaredCorpora } from './declaration/corpus.ts';
import type { GroupRoles } from './declaration/group-roles.ts';
import { DeclaredSubset, type Subset } from './declaration/subset.ts';
import { assembleRelease } from './draft/draft-release.ts';
import { writeRelease } from './draft/release-folder.ts';
import { replaceFolder } from './draft/replace-folder.ts';
import { DeclaredNameError } from './invalid-declaration/declared-name-error.ts';
import { MissingPartError } from './invalid-declaration/missing-part-error.ts';
import { OutputFolderError } from './invalid-declaration/output-folder-error.ts';
import { RepeatedNameError } from './invalid-declaration/repeated-name-error.ts';
import { TwoWarehousesError } from './invalid-declaration/two-warehouses-error.ts';
import { checkFrozenDeclarations } from './release/frozen-declaration.ts';
import { readFrozenDocuments } from './release/frozen-documents.ts';
import { readFrozenSubset } from './release/frozen-subset.ts';
import { downloadCopy } from './release/published-copy.ts';
import type { ReleaseLock } from './release/release-lock.ts';
import { readRecords } from './release/release-record.ts';
import { readFingerprints } from './warehouse/view-fingerprints.ts';
import { WarehouseNotReady } from './warehouse/warehouse-not-ready.ts';

const repoId = /^[\w.-]+\/[\w.-]+$/;
// The name is a folder of output and of releases. A name with a / would put one
// dataset in the folder of another, which its build replaces.
const pathSegment = /^(?!\.{1,2}$)[\w.-]+$/;

function isOrHolds(folder: string, path: string): boolean {
  const way = relative(folder, path);
  return way !== '..' && !way.startsWith(`..${sep}`) && !isAbsolute(way);
}

export type BuildResult = {
  readonly lock: ReleaseLock;
  /** The warnings that have rows. The lock holds only the count of each. */
  readonly warnings: readonly FailedCheck[];
};

export class DatasetBuilder extends CompositeDataset<SQLiteTable> {
  readonly name: string;
  readonly members: readonly [View, ...View[]];
  readonly roles: GroupRoles;
  readonly repo: string;
  readonly #warehouse: SQLiteDestination;
  readonly #subsets: readonly DeclaredSubset[];

  constructor({
    name,
    roles,
    subsets,
    repo,
  }: {
    name: string;
    roles: GroupRoles;
    subsets: readonly Subset[];
    repo: string;
  }) {
    super();
    if (!pathSegment.test(name))
      throw new DeclaredNameError({ of: 'dataset', name });
    const [first, ...rest] = new Set(
      subsets.flatMap(({ corpus, queries, qrels }) =>
        qrels === undefined
          ? [corpus.view, queries]
          : [corpus.view, queries, qrels],
      ),
    );
    if (first === undefined) throw new MissingPartError('subset', name);
    const stray = [...rest, roles.groups].find(
      ({ into }) => into.path !== first.into.path,
    );
    if (stray !== undefined)
      throw new TwoWarehousesError({
        owner: 'dataset',
        name,
        views: [first, stray],
      });
    const subsetNames = subsets.map((subset) => subset.name);
    if (new Set(subsetNames).size !== subsetNames.length)
      throw new RepeatedNameError({
        kind: 'subset',
        owner: `Dataset ${name}`,
        names: subsetNames,
      });
    const corpora = new DeclaredCorpora(name);
    const declared = subsets.map(
      (subset) => new DeclaredSubset(subset, corpora),
    );
    if (!repoId.test(repo))
      throw new DeclaredNameError({ of: 'repo', dataset: name, name: repo });
    this.name = name;
    this.members = Object.freeze([first, ...rest] as const);
    this.#warehouse = first.into;
    this.roles = roles;
    this.#subsets = Object.freeze(declared);
    this.repo = repo;
    Object.freeze(this);
  }

  async build({
    output,
    releases,
    card,
  }: {
    output: string;
    releases: string;
    card: { prose: string };
  }): Promise<BuildResult> {
    if (output.trim() === '') throw new MissingPartError('output', this.name);
    // A build replaces the whole folder.
    for (const [holds, path] of [
      ['the working directory', process.cwd()],
      ['its warehouse', this.#warehouse.path],
      ['its releases folder', releases],
      ['its prose file', card.prose],
    ] as const)
      if (isOrHolds(output, path))
        throw new OutputFolderError({ dataset: this.name, output, holds });
    const records = await readRecords(releases);
    const locks = records.map(({ lock }) => lock);
    checkFrozenDeclarations(this.name, this.#subsets, locks);
    const prose = await readFile(card.prose, 'utf8');
    const copies = await Promise.all(
      records.map((record) => downloadCopy(this.repo, record)),
    );
    checkCopies(this.name, copies);
    const subsets = new Map(
      await Promise.all(
        this.#subsets.map(
          async (subset) =>
            [subset, await readFrozenSubset(subset, copies)] as const,
        ),
      ),
    );
    const frozenDocuments = await readFrozenDocuments(subsets, copies);
    const answer = this.#warehouse.reading();
    if ('expired' in answer)
      throw new WarehouseNotReady({
        dataset: this.name,
        expired: answer.expired,
      });
    using reading = answer;
    // After the reading is open, so a pipeline that still runs is seen as
    // refreshing and refused. One that ends in between is not seen (elt #11793).
    const fingerprints = readFingerprints(this.#warehouse.path, [
      ...this.members,
      this.roles.groups,
    ]);
    const release = assembleRelease(reading, {
      dataset: this.name,
      fingerprints,
      roles: this.roles,
      subsets,
      frozenDocuments,
      locks,
    });
    const { checks, warnings } = checkRelease(this.name, release, copies);
    const lock = await replaceFolder(output, (folder) =>
      writeRelease(release, { checks, prose, folder }),
    );
    return { lock, warnings };
  }
}
