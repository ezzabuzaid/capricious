import type { GroupRoles, Role } from '../declaration/group-roles.ts';
import type { FrozenSubset } from '../release/frozen-subset.ts';
import type { GroupRow } from '../warehouse/gold-rows.ts';

export type Assignment = {
  readonly group: string;
  readonly role: Role;
  /** The frozen query that gave the group its role; none when the salt did. */
  readonly frozenQuery?: string;
};

function readFrozenSides(
  subsets: Iterable<FrozenSubset>,
): Map<string, Map<Role, Assignment>> {
  const sides = new Map<string, Map<Role, Assignment>>();
  for (const { readings } of subsets)
    for (const [id, { group, role }] of readings)
      sides
        .getOrInsertComputed(id, () => new Map())
        .getOrInsert(role, { group, role, frozenQuery: id });
  return sides;
}

// A group can get a new key when a query joins it, so its frozen queries are
// those that are under the key now. One that has left the groups view counts
// for the key that it was published under. One of them is kept for each role.
function collectFrozenRoles(
  frozen: ReadonlyMap<string, ReadonlyMap<Role, Assignment>>,
  rows: readonly GroupRow[],
): Map<string, Map<Role, Assignment>> {
  const rolesOf = new Map<string, Map<Role, Assignment>>();
  const add = (group: string, role: Role, frozenQuery: string) =>
    rolesOf
      .getOrInsertComputed(group, () => new Map())
      .getOrInsert(role, { group, role, frozenQuery });
  const present = new Set(rows.map(({ query_id }) => query_id));
  for (const [id, sides] of frozen)
    if (!present.has(id))
      for (const { group, role } of sides.values()) add(group, role, id);
  for (const { query_id, group_key } of rows)
    for (const role of frozen.get(query_id)?.keys() ?? [])
      add(group_key, role, query_id);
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
    const sides = [
      ...(frozenRoles.get(group)?.values() ?? [
        { group, role: roles.assignRole(group) },
      ]),
    ];
    for (const { query_id } of members) {
      const ofQuery = assignments.getOrInsertComputed(query_id, () => []);
      ofQuery.push(...sides);
    }
  }
  for (const [id, sides] of frozen) assignments.set(id, [...sides.values()]);
  return assignments;
}
