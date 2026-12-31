import { CompositeDataset, type DeclaredDataset } from '@eltjs/elt';
import type { SQLiteTable } from '@eltjs/elt-sqlite';

import { DatasetBuilder } from '../index.ts';

export type Given = DeclaredDataset<SQLiteTable> | DatasetBuilder;

/**
 * What a pipeline refreshes for these: the derived datasets, and each view of
 * a DatasetBuilder that none of them is or holds.
 */
export function datasetsToRefresh(
  given: readonly Given[],
): DeclaredDataset<SQLiteTable>[] {
  const derived = given.flatMap((each) =>
    each instanceof DatasetBuilder ? [] : [each],
  );
  const held = new Set<DeclaredDataset<SQLiteTable>>(
    derived.flatMap((each) =>
      each instanceof CompositeDataset ? [...each.members] : [each],
    ),
  );
  const read = new Set<DeclaredDataset<SQLiteTable>>(
    given.flatMap((each) => (each instanceof DatasetBuilder ? each.views : [])),
  );
  return [...derived, ...read.difference(held)];
}
