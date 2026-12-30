import { errors } from '../error-scope.ts';

/**
 * A declaration makes no sense. A family: only a leaf is thrown, and the leaf
 * says the next step (ADR 0017).
 */
export abstract class InvalidDeclaration extends Error {
  abstract override readonly name:
    | 'DeclaredNameError'
    | 'RepeatedNameError'
    | 'DeclaredValueError'
    | 'MissingPartError'
    | 'WrongPartError'
    | 'TwoWarehousesError'
    | 'OutputFolderError'
    | 'TwoCorporaError'
    | 'MissingColumnsError'
    | 'UnknownReleaseError'
    | 'FrozenDeclarationError';
  static {
    errors.brandFamily(this, 'InvalidDeclaration');
  }
}
