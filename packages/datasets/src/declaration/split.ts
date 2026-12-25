import type { Role } from './group-roles.ts';
import { InvalidDeclaration } from './invalid-declaration.ts';

export type SplitReleases = 'all' | 'closed' | 'newest' | readonly string[];

// The split names Hugging Face datasets accepts (datasets/naming.py:29).
const splitName = /^\w+(?:\.\w+)*$/;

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
      throw new InvalidDeclaration('A split needs a name.');
    if (!splitName.test(name))
      throw new InvalidDeclaration(
        `Split ${name} is not a Hugging Face split name: letters, digits and '_', joined by '.'.`,
      );
    // datasets/builder.py:950 compares the name in lower case.
    if (name.toLowerCase() === 'all')
      throw new InvalidDeclaration(
        `Split ${name} has the name that Hugging Face keeps for all splits together.`,
      );
    if (!splitRoles.has(role))
      throw new InvalidDeclaration(
        `Split ${name} has role ${role}; a role is dev or test.`,
      );
    if (typeof releases !== 'string') {
      if (releases.length === 0)
        throw new InvalidDeclaration(
          `Split ${name} names no release; omit releases to take them all.`,
        );
      if (new Set(releases).size !== releases.length)
        throw new InvalidDeclaration(
          `Split ${name} names a release more than once: ${releases.join(', ')}.`,
        );
    }
    this.name = name;
    this.role = role;
    this.releases =
      typeof releases === 'string' ? releases : Object.freeze([...releases]);
    Object.freeze(this);
  }
}
