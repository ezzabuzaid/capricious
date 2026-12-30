import type { View } from '@eltjs/elt-sqlite';

import { errors } from '../error-scope.ts';
import { InvalidDeclaration } from './invalid-declaration.ts';

/** The views of one dataset are in two warehouses: put them in one. */
export class TwoWarehousesError extends InvalidDeclaration {
  override readonly name = 'TwoWarehousesError';
  static {
    errors.brandOperational(this, 'TwoWarehousesError');
  }

  /** `views` are two views whose warehouses differ. */
  constructor({
    dataset,
    views: [first, other],
  }: {
    readonly dataset: string;
    readonly views: readonly [View, View];
  }) {
    super(
      `Dataset ${dataset} has views of two warehouses: ${first.name} is in ${first.into.path}, and ${other.name} is in ${other.into.path}.`,
    );
  }
}
