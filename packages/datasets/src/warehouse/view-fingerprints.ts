import {
  type DerivedDatasetStatus,
  type View,
  readDerivedStatus,
} from '@eltjs/elt-sqlite';

import { WarehouseNotReady } from './warehouse-not-ready.ts';

/** The fingerprint of each of the views, from a warehouse in which they and all that they read are complete. */
export function readFingerprints(
  path: string,
  views: readonly View[],
): Record<string, string> {
  const names = new Set(views.map(({ name }) => name));
  const { datasets, missing } = readDerivedStatus(path, { of: [...names] });
  // elt also finds the dataset that a run made of a name in another case. No
  // run has made the view of this name yet.
  const absent = names
    .difference(new Set(datasets.map(({ dataset }) => dataset)))
    .union(new Set(missing));
  const incomplete: DerivedDatasetStatus[] = [];
  const unknown: { dataset: string; traced: boolean }[] = [];
  const fingerprints = new Map<string, string>();
  for (const derived of datasets) {
    const { dataset, complete, fingerprint, reads } = derived;
    if (!complete) incomplete.push(derived);
    else if (fingerprint === null)
      unknown.push({ dataset, traced: reads !== null });
    else if (names.has(dataset)) fingerprints.set(dataset, fingerprint);
  }
  // A dataset that elt could not trace takes the fingerprint of each one above
  // it. In a circle, elt traced them all.
  const untraced = unknown.filter(({ traced }) => !traced);
  const unfingerprinted = (untraced.length > 0 ? untraced : unknown).map(
    ({ dataset }) => dataset,
  );
  if (absent.size + incomplete.length + unfingerprinted.length > 0)
    throw new WarehouseNotReady({
      missing: [...absent],
      incomplete,
      unfingerprinted,
    });
  return Object.fromEntries(fingerprints);
}
