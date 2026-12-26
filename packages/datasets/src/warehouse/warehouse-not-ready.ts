import { errors } from '../error-scope.ts';

export class WarehouseNotReady extends Error {
  override readonly name = 'WarehouseNotReady';
  static {
    errors.brandOperational(this, 'WarehouseNotReady');
  }
}
