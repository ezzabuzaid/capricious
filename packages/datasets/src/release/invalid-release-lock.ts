import { errors } from '../error-scope.ts';

export class InvalidReleaseLock extends Error {
  override readonly name = 'InvalidReleaseLock';
  static {
    errors.brandOperational(this, 'InvalidReleaseLock');
  }
}
