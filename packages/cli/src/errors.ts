import { ErrorScope } from '@zukhruf/errors';
import plur from 'plur';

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
    errors.brandOperational(this, 'StaleStagesError');
  }
  readonly failing: readonly [Failing, ...Failing[]];

  constructor(failing: readonly [Failing, ...Failing[]], root: string) {
    const lines: string[] = [];
    const stale = failing.flatMap((each) =>
      each.kind === 'stale' ? [each.stage] : [],
    );
    if (stale.length > 0)
      lines.push(
        `${stale.length} stale automatic ${plur('stage', stale.length)}: ${stale.join(', ')}; run capricious repro --root ${root}`,
      );
    for (const each of failing)
      if (each.kind === 'blocked') lines.push(blockedLine(each.blocked));
    super(lines.join('; '));
    this.failing = failing;
  }
}

// The project has no @capricious/datasets whose command can start.
export abstract class DatasetsCommandNotFoundError extends Error {
  abstract override readonly name:
    'DatasetsOutdatedError' | 'DatasetsNotInstalledError';
  static {
    errors.brandFamily(this, 'DatasetsCommandNotFoundError');
  }
}

export class DatasetsOutdatedError extends DatasetsCommandNotFoundError {
  override readonly name = 'DatasetsOutdatedError';
  static {
    errors.brandOperational(this, 'DatasetsOutdatedError');
  }

  constructor() {
    super(
      'the installed @capricious/datasets is older than its command: update it with npm install @capricious/datasets@latest',
    );
  }
}

export class DatasetsNotInstalledError extends DatasetsCommandNotFoundError {
  override readonly name = 'DatasetsNotInstalledError';
  static {
    errors.brandOperational(this, 'DatasetsNotInstalledError');
  }

  constructor(options: ErrorOptions) {
    super(
      '@capricious/datasets is not installed in this project: run npm install @capricious/datasets',
      options,
    );
  }
}

// A wrong command line: the bin prints the message, then its help, and exits
// with 2.
export abstract class UsageError extends Error {
  abstract override readonly name:
    | 'UnreadableArgumentsError'
    | 'OperandError'
    | 'OptionValueError'
    | 'CommandNameError';
  static {
    errors.brandFamily(this, 'UsageError');
  }
}

// parseArgs refused the arguments, and its message names the one to correct.
export class UnreadableArgumentsError extends UsageError {
  override readonly name = 'UnreadableArgumentsError';
  static {
    errors.brandOperational(this, 'UnreadableArgumentsError');
  }

  constructor(refusal: TypeError) {
    super(refusal.message, { cause: refusal });
  }
}

// What the placeholder of an optional name in a usage line names.
const optionalNouns = {
  name: 'evaluation, comparison, decision or check',
  stage: 'stage',
} as const;

export type WantedOperand =
  | {
      readonly kind: 'one';
      readonly noun:
        'evaluation' | 'comparison' | 'decision' | 'evaluation or check';
    }
  | {
      readonly kind: 'one-or-none';
      readonly placeholder: keyof typeof optionalNouns;
    };

function wantedText(command: string, wanted: WantedOperand): string {
  switch (wanted.kind) {
    case 'one':
      return `give one ${wanted.noun}, as in capricious ${command} <${wanted.noun}>`;
    case 'one-or-none':
      return `give one ${optionalNouns[wanted.placeholder]}, or none, as in capricious ${command} [${wanted.placeholder}]`;
  }
}

export class OperandError extends UsageError {
  override readonly name = 'OperandError';
  static {
    errors.brandOperational(this, 'OperandError');
  }

  constructor(command: string, wanted: WantedOperand) {
    super(`${command}: ${wantedText(command, wanted)}`);
  }
}

export class OptionValueError extends UsageError {
  override readonly name = 'OptionValueError';
  static {
    errors.brandOperational(this, 'OptionValueError');
  }

  constructor(option: string, given: string) {
    super(`${option} is "${given}", not a whole number of 1 or more`);
  }
}

export class CommandNameError extends UsageError {
  override readonly name = 'CommandNameError';
  static {
    errors.brandOperational(this, 'CommandNameError');
  }

  constructor(given: string | undefined) {
    super(
      given === undefined ? 'give a command' : `unknown command "${given}"`,
    );
  }
}
