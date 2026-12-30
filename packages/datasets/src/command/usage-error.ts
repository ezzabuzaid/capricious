import plur from 'plur';

import { errors } from '../error-scope.ts';

/**
 * A wrong command line: the command prints the message, then its help, and
 * exits with 2. A family: only a leaf is thrown.
 */
export abstract class UsageError extends Error {
  abstract override readonly name:
    | 'UnreadableArgumentsError'
    | 'CommandNameError'
    | 'MisplacedOptionError'
    | 'DatasetNameError'
    | 'RootFolderError'
    | 'UnknownDatasetsError';
  static {
    errors.brandFamily(this, 'UsageError');
  }
}

/**
 * parseArgs refused the arguments, and its message names the one to correct. A
 * copy: docs/copied-code.md.
 */
export class UnreadableArgumentsError extends UsageError {
  override readonly name = 'UnreadableArgumentsError';
  static {
    errors.brandOperational(this, 'UnreadableArgumentsError');
  }

  constructor(refusal: TypeError) {
    super(refusal.message, { cause: refusal });
  }
}

/** The command is missing or unknown: give one. A copy: docs/copied-code.md. */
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

const commandOfOption = {
  '--no-refresh': 'build',
  '--yes': 'publish',
} as const;

/** An option of another command: drop it. */
export class MisplacedOptionError extends UsageError {
  override readonly name = 'MisplacedOptionError';
  static {
    errors.brandOperational(this, 'MisplacedOptionError');
  }

  constructor(option: keyof typeof commandOfOption) {
    super(`${option} belongs to ${commandOfOption[option]} alone`);
  }
}

/** `publish` got no name, or more than one: give one. */
export class DatasetNameError extends UsageError {
  override readonly name = 'DatasetNameError';
  static {
    errors.brandOperational(this, 'DatasetNameError');
  }

  constructor() {
    super('publish takes the name of one dataset');
  }
}

/** `--root` names no folder: correct it. */
export class RootFolderError extends UsageError {
  override readonly name = 'RootFolderError';
  static {
    errors.brandOperational(this, 'RootFolderError');
  }

  constructor(
    root: string,
    fault: 'missing' | 'not a folder',
    options: ErrorOptions,
  ) {
    super(
      `--root ${root} ${fault === 'missing' ? 'does not exist' : 'is not a folder'}`,
      options,
    );
  }
}

/** The project declares no dataset of a name that was given: use one that it has. */
export class UnknownDatasetsError extends UsageError {
  override readonly name = 'UnknownDatasetsError';
  static {
    errors.brandOperational(this, 'UnknownDatasetsError');
  }

  constructor(unknown: readonly string[], known: Iterable<string>) {
    super(
      `the project has no ${plur('dataset', unknown.length)} ${unknown.join(', ')}; it has: ${[...known].join(', ')}`,
    );
  }
}
