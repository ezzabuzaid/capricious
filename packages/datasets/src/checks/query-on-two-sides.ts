import type { Role } from '../declaration/group-roles.ts';
import type { DraftRelease } from '../draft/draft-release.ts';
import type { Assignment } from '../draft/side-assignment.ts';

function describe({ group, role, frozenQuery }: Assignment): string {
  const cause =
    frozenQuery === undefined ? '' : ` with the frozen query ${frozenQuery}`;
  return `its group ${group} is in ${role}${cause}`;
}

export function findQueriesOnTwoSides({ subsets }: DraftRelease): string[] {
  const sides = new Map<
    string,
    { table: string; byRole: Map<Role, Assignment> }
  >();
  for (const { queries } of subsets)
    for (const { id, groups } of queries.kept) {
      const { byRole } = sides.getOrInsertComputed(id, () => ({
        table: queries.table,
        byRole: new Map(),
      }));
      for (const group of groups) byRole.getOrInsert(group.role, group);
    }
  return [...sides].flatMap(([id, { table, byRole }]) => {
    const dev = byRole.get('dev');
    const test = byRole.get('test');
    return dev === undefined || test === undefined
      ? []
      : [
          `The query ${id} of ${table} is in dev and in test: ${describe(dev)}, and ${describe(test)}.`,
        ];
  });
}
