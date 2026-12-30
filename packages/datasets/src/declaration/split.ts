import { isSplitName } from '@zukhruf/hugging-face';

import { DeclaredNameError } from '../invalid-declaration/declared-name-error.ts';
import { DeclaredValueError } from '../invalid-declaration/declared-value-error.ts';
import { MissingPartError } from '../invalid-declaration/missing-part-error.ts';
import { RepeatedNameError } from '../invalid-declaration/repeated-name-error.ts';
import type { Role } from './group-roles.ts';

export type SplitReleases = 'all' | 'closed' | 'newest' | readonly string[];

const splitRoles: ReadonlySet<string> = new Set<Role>(['dev', 'test']);

export class Split {
  readonly name: string;
  readonly role: Role;
  readonly releases: SplitReleases;

  constructor({
    name,
    role,
    releases = 'all',
  }: {
    name: string;
    role: Role;
    releases?: SplitReleases;
  }) {
    if (name.trim() === '')
      throw new DeclaredNameError({ of: 'split', fault: 'blank' });
    if (!isSplitName(name))
      throw new DeclaredNameError({ of: 'split', fault: 'form', name });
    // datasets/builder.py:950 compares the name in lower case.
    if (name.toLowerCase() === 'all')
      throw new DeclaredNameError({ of: 'split', fault: 'reserved', name });
    if (!splitRoles.has(role))
      throw new DeclaredValueError({ of: 'role', split: name, given: role });
    if (typeof releases !== 'string') {
      if (releases.length === 0) throw new MissingPartError('release', name);
      if (new Set(releases).size !== releases.length)
        throw new RepeatedNameError({
          kind: 'release',
          owner: `Split ${name}`,
          names: releases,
        });
    }
    this.name = name;
    this.role = role;
    this.releases =
      typeof releases === 'string' ? releases : Object.freeze([...releases]);
    Object.freeze(this);
  }
}
