import {
  type DerivedDatasetStatus,
  readDerivedStatus,
} from '@eltjs/elt-sqlite';

import { WarehouseNotReady } from './warehouse-not-ready.ts';

function describeIncomplete(derived: DerivedDatasetStatus): string {
  const { dataset, state } = derived;
  if (!('inputs' in derived)) return `${dataset} is ${state}`;
  const { inputs, failed, pending } = derived;
  return `${dataset} is ${state}, with ${failed} failed and ${pending} pending of ${inputs} inputs`;
}

/** The rule of each computed dataset, from a warehouse that is complete. */
export function readRules(path: string): Record<string, string> {
  const { complete, datasets } = readDerivedStatus(path);
  if (!complete) {
    const reasons =
      datasets.length === 0
        ? ['it records no derived dataset']
        : datasets
            .filter((derived) => !derived.complete)
            .map(describeIncomplete);
    throw new WarehouseNotReady(
      `The warehouse is not complete: ${reasons.join('; ')}: run the pipeline to the end first.`,
    );
  }
  return Object.fromEntries(
    datasets
      .filter((derived) => derived.kind === 'computed')
      .map(({ dataset, rule }) => {
        if (rule === null)
          throw new WarehouseNotReady(
            `${dataset} has no rule on record, so the release lock cannot say how it was made: drop its table and run the pipeline again.`,
          );
        return [dataset, rule];
      }),
  );
}
