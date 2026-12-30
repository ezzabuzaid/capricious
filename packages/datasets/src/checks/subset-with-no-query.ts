import type { DraftRelease } from '../draft/draft-release.ts';

export function findSubsetsWithNoQuery({ subsets }: DraftRelease): string[] {
  // The kept queries hold those of the frozen releases too.
  return subsets
    .filter(({ queries }) => queries.kept.length === 0)
    .map(
      ({ name, queries: { table, leftOut } }) =>
        `The subset ${name} has no query: ${table} keeps no row and leaves out ${leftOut.length}.`,
    );
}
