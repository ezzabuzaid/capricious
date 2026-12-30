import { errors } from '../error-scope.ts';
import { InvalidDeclaration } from './invalid-declaration.ts';

/** A declaration gives one name twice: rename or remove one of the two. */
export class RepeatedNameError extends InvalidDeclaration {
  override readonly name = 'RepeatedNameError';
  static {
    errors.brandOperational(this, 'RepeatedNameError');
  }

  /** `owner` is the declaration that has the names, such as `Subset search`, and `names` are all that it gives. */
  constructor(
    repeated:
      | {
          readonly kind: 'subset' | 'split' | 'release';
          readonly owner: string;
          readonly names: readonly string[];
        }
      | {
          readonly kind: 'feature';
          readonly owner: string;
          readonly name: string;
        },
  ) {
    super(
      repeated.kind === 'feature'
        ? `${repeated.owner} names the feature ${repeated.name} more than once, since SQLite ignores the case of a column name.`
        : `${repeated.owner} names a ${repeated.kind} more than once: ${repeated.names.join(', ')}.`,
    );
  }
}
