import z from 'zod';

import { errors } from '../error-scope.ts';

/** What a record in the `releases` folder has wrong. */
export type ReleaseLockFault =
  | { readonly kind: 'not JSON'; readonly cause: SyntaxError }
  | { readonly kind: 'not a record'; readonly cause: z.ZodError }
  | {
      readonly kind: 'other release';
      readonly held: string;
      readonly named: string;
    }
  | {
      readonly kind: 'other digest';
      readonly stored: string;
      readonly actual: string;
    };

function describe(fault: ReleaseLockFault): string {
  switch (fault.kind) {
    case 'not JSON':
      return 'is not valid JSON.';
    case 'not a record':
      return `is not the record of a release: ${z.prettifyError(fault.cause)}`;
    case 'other release':
      return `holds the release ${fault.held}, and its name says ${fault.named}.`;
    case 'other digest':
      return `stores digest ${fault.stored}, but its content hashes to ${fault.actual}.`;
  }
}

/** The record of a release is not as the upload wrote it: take the file from git. */
export class InvalidReleaseLock extends Error {
  override readonly name = 'InvalidReleaseLock';
  static {
    errors.brandOperational(this, 'InvalidReleaseLock');
  }

  constructor(path: string, fault: ReleaseLockFault) {
    super(
      `${path} ${describe(fault)}`,
      'cause' in fault ? { cause: fault.cause } : {},
    );
  }
}
