import { errors } from '../error-scope.ts';
import { InvalidDeclaration } from './invalid-declaration.ts';

/** A view lacks columns: add them to the view. */
export class MissingColumnsError extends InvalidDeclaration {
  override readonly name = 'MissingColumnsError';
  static {
    errors.brandOperational(this, 'MissingColumnsError');
  }

  /** `wantedBy` says whether the columns are features of the declaration, or those that each build reads. */
  constructor({
    dataset,
    view,
    columns,
    wantedBy,
  }: {
    readonly dataset: string;
    readonly view: string;
    readonly columns: readonly string[];
    readonly wantedBy: 'features' | 'build';
  }) {
    const names = columns.join(', ');
    super(
      wantedBy === 'features'
        ? `Dataset ${dataset} declares features that the view ${view} has no column for: ${names}.`
        : `Dataset ${dataset} reads columns that the view ${view} does not have: ${names}.`,
    );
  }
}
