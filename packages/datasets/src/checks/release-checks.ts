import type { DraftRelease } from '../draft/draft-release.ts';
import {
  type PublishedCopy,
  findChangedCopies,
} from '../release/published-copy.ts';
import type { ReleaseLock } from '../release/release-lock.ts';
import { findGroupsWithMostQueries } from './group-holds-most-queries.ts';
import { findMissingOrDoubledRows } from './missing-or-doubled-row.ts';
import { findNearDuplicates } from './near-duplicates-on-two-sides.ts';
import { findQueriesOnTwoSides } from './query-on-two-sides.ts';
import { type FailedCheck, ReleaseRefused } from './release-refused.ts';
import { findSubsetsWithNoQuery } from './subset-with-no-query.ts';

const publishedCopyChanged = 'published-copy-changed';

const checks = [
  {
    name: 'query-on-two-sides',
    severity: 'error',
    findRows: findQueriesOnTwoSides,
  },
  {
    name: 'missing-or-doubled-row',
    severity: 'error',
    findRows: findMissingOrDoubledRows,
  },
  {
    name: 'subset-with-no-query',
    severity: 'error',
    findRows: findSubsetsWithNoQuery,
  },
  {
    name: publishedCopyChanged,
    severity: 'error',
    findRows: (_release: DraftRelease, copies: readonly PublishedCopy[]) =>
      findChangedCopies(copies),
  },
  {
    name: 'near-duplicates-on-two-sides',
    severity: 'warn',
    findRows: findNearDuplicates,
  },
  {
    name: 'group-holds-most-queries',
    severity: 'warn',
    findRows: findGroupsWithMostQueries,
  },
] as const;

/** Refuses the build before anything is read from a copy that is not the one of its record. */
export function checkCopies(
  dataset: string,
  copies: readonly PublishedCopy[],
): void {
  const rows = findChangedCopies(copies);
  if (rows.length > 0)
    throw new ReleaseRefused(dataset, [{ check: publishedCopyChanged, rows }]);
}

export function checkRelease(
  dataset: string,
  release: DraftRelease,
  copies: readonly PublishedCopy[],
): {
  readonly checks: ReleaseLock['checks'];
  readonly warnings: readonly FailedCheck[];
} {
  const results = checks.map(({ name, severity, findRows }) => ({
    name,
    severity,
    rows: findRows(release, copies),
  }));
  const failed = (wanted: 'error' | 'warn') =>
    results
      .filter(({ severity, rows }) => severity === wanted && rows.length > 0)
      .map(({ name, rows }) => ({ check: name, rows }));
  const failures = failed('error');
  if (failures.length > 0) throw new ReleaseRefused(dataset, failures);
  return {
    checks: results.map(({ name, severity, rows }) => ({
      name,
      severity,
      failing: rows.length,
    })),
    warnings: failed('warn'),
  };
}
