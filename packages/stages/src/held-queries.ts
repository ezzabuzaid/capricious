import { isDeepStrictEqual } from 'node:util';

import type { QueryType } from '@zukhruf/retrieval';

import type { Evaluation } from '@capricious/declarations';

import { shortDigest } from './confirmation-ledger.ts';
import type { ConfirmationRecord } from './files.ts';

// The queries that a reading of a split holds, as its confirmation records
// them: the digests of each id with its value, those of the ids alone, and the
// query columns that the split's layout reads, in one order, null for the
// default ones.
export type HeldQueries = Pick<
  ConfirmationRecord['confirmation'],
  'queries' | 'queryIds' | 'queryColumns'
>;

export function heldQueries(
  collection: Evaluation<QueryType>['collection'],
  split: string,
  queries: ReadonlyMap<string, QueryType>,
): HeldQueries {
  return {
    queries: [...queries].map((query) => shortDigest(query)).toSorted(),
    queryIds: [...queries.keys()].map((id) => shortDigest(id)).toSorted(),
    queryColumns:
      collection.layout(split).columns().queries?.toSorted() ?? null,
  };
}

// The one test of a held-out query that two readings share (ADR 0007). An id
// decides only when the readings take the value from other columns, as the
// values then tell nothing: two collections that number their queries from 1
// are not one.
export function shareQuery(one: HeldQueries, other: HeldQueries): boolean {
  return (
    meet(one.queries, other.queries) ||
    (!isDeepStrictEqual(one.queryColumns, other.queryColumns) &&
      meet(one.queryIds, other.queryIds))
  );
}

function meet(one: readonly string[], other: readonly string[]): boolean {
  return !new Set(one).isDisjointFrom(new Set(other));
}
