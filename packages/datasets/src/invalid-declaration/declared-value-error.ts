import { errors } from '../error-scope.ts';
import { InvalidDeclaration } from './invalid-declaration.ts';

/** A value out of its range, and the declaration that gives it. */
export type DeclaredValue =
  | { readonly of: 'role'; readonly split: string; readonly given: string }
  | { readonly of: 'dev share' | 'minutes'; readonly given: number }
  | {
      readonly of: 'argument';
      readonly queries: string;
      readonly argument: string;
    };

function describe(value: DeclaredValue): string {
  switch (value.of) {
    case 'role':
      return `Split ${value.split} has role ${value.given}; a role is dev or test.`;
    case 'dev share':
      return `The dev share must be between 0 and 1, exclusive; got ${value.given}.`;
    case 'minutes':
      return `The minutes of an inactivity gap must be finite and above 0; got ${value.given}.`;
    case 'argument':
      return `The queries ${value.queries} compare the argument ${value.argument} with a value that is no text, finite number or boolean.`;
  }
}

/** A value is out of its range: write one in the range. */
export class DeclaredValueError extends InvalidDeclaration {
  override readonly name = 'DeclaredValueError';
  static {
    errors.brandOperational(this, 'DeclaredValueError');
  }

  constructor(value: DeclaredValue) {
    super(describe(value));
  }
}
