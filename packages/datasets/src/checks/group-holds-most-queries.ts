import type { DraftRelease } from '../draft/draft-release.ts';

export function findGroupsWithMostQueries({
  groups,
  subsets,
}: DraftRelease): string[] {
  const groupNow = new Map(
    groups.rows.map(({ query_id, group_key }) => [query_id, group_key]),
  );
  return subsets.flatMap(({ name, queries: { kept } }) => {
    // A frozen query keeps its published key, and its group can have a new one.
    const keys = kept.flatMap(
      ({ id, groups: [published] }) =>
        groupNow.get(id) ?? published?.group ?? [],
    );
    return [...Map.groupBy(keys, (key) => key)].flatMap(([key, { length }]) =>
      // No group is smaller than one query, also in a subset of one.
      length > 1 && length > kept.length / 2
        ? [
            `The group ${key} of ${groups.table} has ${length} of the ${kept.length} queries of the subset ${name}, so it alone decides the side of most of them.`,
          ]
        : [],
    );
  });
}
