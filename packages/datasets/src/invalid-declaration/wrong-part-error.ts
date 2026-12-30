import { errors } from '../error-scope.ts';
import { InvalidDeclaration } from './invalid-declaration.ts';

/** A part of a declaration is of another class than its place takes: write one of the class that the message names. */
export class WrongPartError extends InvalidDeclaration {
  override readonly name = 'WrongPartError';
  static {
    errors.brandOperational(this, 'WrongPartError');
  }

  constructor(subset: string) {
    super(
      `Subset ${subset} has a corpus that is not a Corpus: write new Corpus({ view }).`,
    );
  }
}
