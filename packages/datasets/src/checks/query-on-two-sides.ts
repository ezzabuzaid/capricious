import type { Role } from '../declaration/group-roles.ts';
import type { DraftRelease } from '../draft/draft-release.ts';

export function findQueriesOnTwoSides({ subsets }: DraftRelease): string[] {
  const sides = new Map<string, { table: string; roles: Set<Role> }>();
  for (const { queries } of subsets)
    for (const { id, groups } of queries.kept) {
      const { roles } = sides.getOrInsertComputed(id, () => ({
        table: queries.table,
        roles: new Set(),
      }));
      for (const { role } of groups) roles.add(role);
    }
  return [...sides].flatMap(([id, { table, roles }]) =>
    roles.size > 1
      ? [`The query ${id} of ${table} is in dev and in test.`]
      : [],
  );
}
