import { hash } from 'node:crypto';

import type { SQLiteTable, View } from '@eltjs/elt-sqlite';

import { InvalidDeclaration } from './invalid-declaration.ts';

export type Role = 'dev' | 'test';

export class GroupRoles {
  readonly groups: View | SQLiteTable;
  /** What made the roles, as the release lock stores it. */
  readonly rule: string;
  readonly #salt: string;
  readonly #devShare: number;

  constructor({
    salt,
    devShare,
    groups,
  }: {
    salt: string;
    devShare: number;
    groups: View | SQLiteTable;
  }) {
    if (!(devShare > 0 && devShare < 1))
      throw new InvalidDeclaration(
        `The dev share must be between 0 and 1, exclusive; got ${devShare}.`,
      );
    this.#salt = salt;
    this.#devShare = devShare;
    this.groups = groups;
    this.rule = `sha256(${JSON.stringify(salt)} + ':' + group_key)[0] < ${devShare} * 256 ? 'dev' : 'test'`;
    Object.freeze(this);
  }

  assignRole(group: string): Role {
    const first = hash('sha256', `${this.#salt}:${group}`, 'buffer').readUInt8(
      0,
    );
    return first < this.#devShare * 256 ? 'dev' : 'test';
  }
}
