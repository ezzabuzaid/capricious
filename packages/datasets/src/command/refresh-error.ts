import { errors } from '../error-scope.ts';

export class RefreshError extends Error {
  override readonly name = 'RefreshError';
  static {
    errors.brandOperational(this, 'RefreshError');
  }
}
