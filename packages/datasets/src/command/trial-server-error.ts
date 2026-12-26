import { errors } from '../error-scope.ts';

export class TrialServerError extends Error {
  override readonly name = 'TrialServerError';
  static {
    errors.brandOperational(this, 'TrialServerError');
  }
}
