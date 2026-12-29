import {
  type DerivedDatasetStatus,
  type View,
  readDerivedStatus,
} from '@eltjs/elt-sqlite';

import { WarehouseNotReady } from './warehouse-not-ready.ts';

function describeIncomplete(derived: DerivedDatasetStatus): string {
  const state =
    derived.state === 'skipped'
      ? `skipped, since ${derived.skippedBy} failed`
      : derived.state;
  if (!('inputs' in derived)) return `${derived.dataset} is ${state}`;
  const { dataset, inputs, failed, pending } = derived;
  return `${dataset} is ${state}, with ${failed} failed and ${pending} pending of ${inputs} inputs`;
}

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
  const incomplete = Array.from(absent, (name) => `${name} is missing`);
  const unknown: { dataset: string; traced: boolean }[] = [];
  const fingerprints = new Map<string, string>();
  for (const derived of datasets) {
    const { dataset, complete, fingerprint, reads } = derived;
    if (!complete) incomplete.push(describeIncomplete(derived));
    else if (fingerprint === null)
      unknown.push({ dataset, traced: reads !== null });
    else if (names.has(dataset)) fingerprints.set(dataset, fingerprint);
  }
  const causes: string[] = [];
  if (incomplete.length > 0)
    causes.push(
      `The warehouse is not complete: ${incomplete.join('; ')}: run the pipeline to the end first.`,
    );
  if (unknown.length > 0) {
    // A dataset that elt could not trace takes the fingerprint of each one above
    // it. In a circle, elt traced them all.
    const untraced = unknown.filter(({ traced }) => !traced);
    const named = untraced.length > 0 ? untraced : unknown;
    causes.push(
      `The warehouse has no fingerprint of ${named.map(({ dataset }) => dataset).join(', ')}: run the pipeline again. If the same names come back, elt cannot trace them: declare a dataset that no pipeline declares any more, or drop its table, look for datasets that read each other, and for a computed dataset that keeps a row of an older rule since its input is gone: bring the input back or remove its row.`,
    );
  }
  if (causes.length > 0) throw new WarehouseNotReady(causes.join(' '));
  return Object.fromEntries(fingerprints);
}
