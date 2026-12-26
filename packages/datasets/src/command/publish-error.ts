import { errors } from '../error-scope.ts';

export class PublishError extends Error {
  override readonly name = 'PublishError';
  static {
    errors.brandOperational(this, 'PublishError');
  }
}
