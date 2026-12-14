import type { SystemRef } from './declarations.ts';

// The name of an operand in the verdicts, the report and the checks of a
// comparison, so a system and its past version are two operands.
export function operandLabel(ref: SystemRef): string {
  return typeof ref === 'string' ? ref : `${ref.system}@${ref.at}`;
}

export function systemName(ref: SystemRef): string {
  return typeof ref === 'string' ? ref : ref.system;
}
