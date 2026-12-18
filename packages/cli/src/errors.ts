import { ErrorScope } from '@zukhruf/errors';

import type { Blocked, Failing } from '@capricious/stages';

const errors = new ErrorScope('@capricious/cli');

// The line of a blocked stage, as plan prints it. A copy of the engine's,
// whose BlockedStageError joins these lines (docs/copied-code.md).
export function blockedLine({ stage, trigger, reason }: Blocked): string {
  return `${stage}: blocked (${trigger}): ${reason.message}`;
}

// What `plan --check` fails with: the stale automatic stages, with the repro
// of the root that brings every one of them up to date, then the blocked
// automatic stages, which no repro runs.
export class StaleStagesError extends Error {
  override readonly name = 'StaleStagesError';
  static {
    errors.brand(this, 'StaleStagesError');
  }
  readonly failing: readonly [Failing, ...Failing[]];

  constructor(failing: readonly [Failing, ...Failing[]], root: string) {
    const lines: string[] = [];
    const stale = failing.flatMap((each) =>
      each.kind === 'stale' ? [each.stage] : [],
    );
    if (stale.length > 0)
      lines.push(
        `${stale.length} automatic ${stale.length === 1 ? 'stage is' : 'stages are'} stale: ${stale.join(', ')}; bring ${stale.length === 1 ? 'it' : 'them'} up to date with capricious repro --root ${root}`,
      );
    for (const each of failing)
      if (each.kind === 'blocked') lines.push(blockedLine(each.blocked));
    super(lines.join('; '));
    this.failing = failing;
  }
}
