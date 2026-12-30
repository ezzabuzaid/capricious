import type { DerivedDatasetStatus } from '@eltjs/elt-sqlite';

import { errors } from '../error-scope.ts';

/** Why a build cannot read a warehouse. */
export type WarehouseFault =
  | { readonly dataset: string; readonly expired: string }
  | {
      readonly missing: readonly string[];
      readonly incomplete: readonly DerivedDatasetStatus[];
      readonly unfingerprinted: readonly string[];
    };

function describeIncomplete(derived: DerivedDatasetStatus): string {
  const state =
    derived.state === 'skipped'
      ? `skipped, since ${derived.skippedBy} failed`
      : derived.state;
  if (!('inputs' in derived)) return `${derived.dataset} is ${state}`;
  const { dataset, inputs, failed, pending } = derived;
  return `${dataset} is ${state}, with ${failed} failed and ${pending} pending of ${inputs} inputs`;
}

function describe(fault: WarehouseFault): string {
  if ('expired' in fault)
    return `Dataset ${fault.dataset} cannot read its warehouse: ${fault.expired}`;
  const unready = [
    ...fault.missing.map((name) => `${name} is missing`),
    ...fault.incomplete.map(describeIncomplete),
  ];
  const causes: string[] = [];
  if (unready.length > 0)
    causes.push(
      `The warehouse is not complete: ${unready.join('; ')}: run the pipeline to the end first.`,
    );
  if (fault.unfingerprinted.length > 0)
    causes.push(
      `The warehouse has no fingerprint of ${fault.unfingerprinted.join(', ')}: run the pipeline again. If the same names come back, elt cannot trace them: declare a dataset that no pipeline declares any more, or drop its table, look for datasets that read each other, and for a computed dataset that keeps a row of an older rule since its input is gone: bring the input back or remove its row.`,
    );
  return causes.join(' ');
}

/** The warehouse cannot be built from: run the pipeline to the end. */
export class WarehouseNotReady extends Error {
  override readonly name = 'WarehouseNotReady';
  static {
    errors.brandOperational(this, 'WarehouseNotReady');
  }

  /** One warehouse can have datasets that are missing or not complete, and others with no fingerprint. */
  constructor(fault: WarehouseFault) {
    super(describe(fault));
  }
}
