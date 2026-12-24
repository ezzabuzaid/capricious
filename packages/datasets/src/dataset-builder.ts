import { readFile } from 'node:fs/promises';
import { isAbsolute, relative, sep } from 'node:path';

import { CompositeDataset } from '@eltjs/elt';
import {
  type SQLiteDestination,
  type SQLiteTable,
  View,
} from '@eltjs/elt-sqlite';

import { checkCopies, checkRelease } from './checks/release-checks.ts';
import type { GroupRoles } from './declaration/group-roles.ts';
import { InvalidDeclaration } from './declaration/invalid-declaration.ts';
import type { Subset } from './declaration/subset.ts';
import { assembleRelease } from './draft/draft-release.ts';
import { writeRelease } from './draft/release-folder.ts';
import { replaceFolder } from './draft/replace-folder.ts';
import { checkFrozenDeclarations } from './release/frozen-declaration.ts';
import { readFrozenSubset } from './release/frozen-subset.ts';
import { downloadCopy } from './release/published-copy.ts';
import type { ReleaseLock } from './release/release-lock.ts';
import { readRecords } from './release/release-record.ts';
import { readRules } from './warehouse/warehouse-rules.ts';

const repoId = /^[\w.-]+\/[\w.-]+$/;

function isOrHolds(folder: string, path: string): boolean {
  const way = relative(folder, path);
  return way !== '..' && !way.startsWith(`..${sep}`) && !isAbsolute(way);
}

export class DatasetBuilder extends CompositeDataset<SQLiteTable> {
  readonly name: string;
  readonly members: readonly [View, ...View[]];
  readonly output: string;
  readonly #warehouse: SQLiteDestination;
  readonly #roles: GroupRoles;
  readonly #subsets: readonly Subset[];
  readonly #repo: string;
  readonly #releases: string;
  readonly #prose: string;

  constructor({
    name,
    roles,
    subsets,
    repo,
    releases,
    card,
    output,
  }: {
    name: string;
    roles: GroupRoles;
    subsets: readonly Subset[];
    repo: string;
    releases: string;
    card: { prose: string };
    output: string;
  }) {
    super();
    if (name.trim() === '')
      throw new InvalidDeclaration('A dataset needs a name.');
    const [first, ...rest] = new Set(
      subsets.flatMap(({ corpus, queries, qrels }) =>
        qrels === undefined ? [corpus, queries] : [corpus, queries, qrels],
      ),
    );
    if (first === undefined)
      throw new InvalidDeclaration(
        `Dataset ${name} needs at least one subset.`,
      );
    const { groups } = roles;
    const stray = [...rest, ...(groups instanceof View ? [groups] : [])].find(
      ({ into }) => into.path !== first.into.path,
    );
    if (stray !== undefined)
      throw new InvalidDeclaration(
        `Dataset ${name} has views of two warehouses: ${first.name} is in ${first.into.path}, and ${stray.name} is in ${stray.into.path}.`,
      );
    const subsetNames = subsets.map((subset) => subset.name);
    if (new Set(subsetNames).size !== subsetNames.length)
      throw new InvalidDeclaration(
        `Dataset ${name} names a subset more than once: ${subsetNames.join(', ')}.`,
      );
    if (!repoId.test(repo))
      throw new InvalidDeclaration(
        `Dataset ${name} has the repo ${repo}; a Hugging Face repo is owner/name.`,
      );
    if (output.trim() === '')
      throw new InvalidDeclaration(`Dataset ${name} needs an output folder.`);
    // A build replaces the whole folder.
    for (const [what, path] of [
      ['the working directory', process.cwd()],
      ['its warehouse', first.into.path],
      ['its releases folder', releases],
      ['its prose file', card.prose],
    ] as const)
      if (isOrHolds(output, path))
        throw new InvalidDeclaration(
          `Dataset ${name} has the output ${output}, which is or holds ${what}, and a build replaces its output.`,
        );
    this.name = name;
    this.members = Object.freeze([first, ...rest] as const);
    this.#warehouse = first.into;
    this.#roles = roles;
    this.#subsets = Object.freeze([...subsets]);
    this.#repo = repo;
    this.#releases = releases;
    this.#prose = card.prose;
    this.output = output;
    Object.freeze(this);
  }

  async build(): Promise<ReleaseLock> {
    const records = await readRecords(this.#releases);
    checkFrozenDeclarations(
      this.name,
      this.#subsets,
      records.map(({ lock }) => lock),
    );
    const prose = await readFile(this.#prose, 'utf8');
    const copies = await Promise.all(
      records.map((record) => downloadCopy(this.#repo, record)),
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
    const answer = this.#warehouse.reading();
    if ('expired' in answer)
      throw new Error(
        `Dataset ${this.name} cannot read its warehouse: ${answer.expired}`,
      );
    using reading = answer;
    const release = assembleRelease(reading, {
      // After the reading is open, so a pipeline that starts in between is seen
      // as refreshing and refused.
      rules: readRules(this.#warehouse.path),
      roles: this.#roles,
      subsets,
      frozenNames: records.map(({ lock }) => lock.release),
    });
    const checks = checkRelease(this.name, release, copies);
    return await replaceFolder(this.output, (folder) =>
      writeRelease(release, { checks, prose, folder }),
    );
  }
}
