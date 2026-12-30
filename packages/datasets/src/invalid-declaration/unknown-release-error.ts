import { errors } from '../error-scope.ts';
import { InvalidDeclaration } from './invalid-declaration.ts';

/** A split names a release that the dataset does not have: name one that it has. */
export class UnknownReleaseError extends InvalidDeclaration {
  override readonly name = 'UnknownReleaseError';
  static {
    errors.brandOperational(this, 'UnknownReleaseError');
  }

  constructor({
    split,
    unknown,
    known,
  }: {
    readonly split: string;
    readonly unknown: readonly string[];
    readonly known: readonly string[];
  }) {
    super(
      `Split ${split} names ${unknown.join(', ')}, and the dataset has only ${known.join(', ')}.`,
    );
  }
}
