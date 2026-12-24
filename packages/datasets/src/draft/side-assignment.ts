import type { GroupRoles, Role } from '../declaration/group-roles.ts';
import type { FrozenSubset } from '../release/frozen-subset.ts';
import type { GroupRow } from '../warehouse/gold-rows.ts';

export type Assignment = { readonly group: string; readonly role: Role };

function readFrozenSides(
  subsets: Iterable<FrozenSubset>,
): Map<string, Map<Role, Assignment>> {
  const sides = new Map<string, Map<Role, Assignment>>();
  for (const { readings } of subsets)
    for (const [id, { group, role }] of readings)
      sides
        .getOrInsertComputed(id, () => new Map())
        .getOrInsert(role, { group, role });
  return sides;
}

// A group can get a new key when a query joins it, so its frozen queries are
// those that were published under the key and those that are under it now.
function collectFrozenRoles(
  frozen: ReadonlyMap<string, ReadonlyMap<Role, Assignment>>,
  rows: readonly GroupRow[],
): Map<string, Set<Role>> {
  const rolesOf = new Map<string, Set<Role>>();
  const add = (group: string, role: Role) =>
    rolesOf.getOrInsertComputed(group, () => new Set()).add(role);
  for (const sides of frozen.values())
    for (const { group, role } of sides.values()) add(group, role);
  for (const { query_id, group_key } of rows)
    for (const role of frozen.get(query_id)?.keys() ?? []) add(group_key, role);
  return rolesOf;
}

/**
 * The group and the role of each query. A sound query has one; one with no
 * group has none, and one that two groups or two releases put on two sides has
 * several, for the checks to find.
 */
export function assignSides(
  roles: GroupRoles,
  rows: readonly GroupRow[],
  subsets: Iterable<FrozenSubset>,
): ReadonlyMap<string, readonly Assignment[]> {
  const frozen = readFrozenSides(subsets);
  const frozenRoles = collectFrozenRoles(frozen, rows);
  const assignments = new Map<string, Assignment[]>();
  for (const [group, members] of Map.groupBy(rows, (row) => row.group_key)) {
    const sides = frozenRoles.get(group) ?? [roles.assignRole(group)];
    for (const { query_id } of members) {
      const ofQuery = assignments.getOrInsertComputed(query_id, () => []);
      for (const role of sides) ofQuery.push({ group, role });
    }
  }
  for (const [id, sides] of frozen) assignments.set(id, [...sides.values()]);
  return assignments;
}
