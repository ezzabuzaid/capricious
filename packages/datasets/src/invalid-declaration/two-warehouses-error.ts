import type { View } from '@eltjs/elt-sqlite';

import { errors } from '../error-scope.ts';
import { InvalidDeclaration } from './invalid-declaration.ts';

/** The views of one declaration are in two warehouses: put them in one. */
export class TwoWarehousesError extends InvalidDeclaration {
  override readonly name = 'TwoWarehousesError';
  static {
    errors.brandOperational(this, 'TwoWarehousesError');
  }

  /** `views` are two views whose warehouses differ. */
  constructor({
    owner,
    name,
    views: [first, other],
  }: {
    readonly owner: 'dataset' | 'linked groups';
    readonly name: string;
    readonly views: readonly [View, View];
  }) {
    const has =
      owner === 'dataset'
        ? `Dataset ${name} has`
        : `The linked groups ${name} have`;
    super(
      `${has} views of two warehouses: ${first.name} is in ${first.into.path}, and ${other.name} is in ${other.into.path}.`,
    );
  }
}
