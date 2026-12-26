import { errors } from '../error-scope.ts';

export class InvalidDeclaration extends Error {
  override readonly name = 'InvalidDeclaration';
  static {
    errors.brandOperational(this, 'InvalidDeclaration');
  }
}
