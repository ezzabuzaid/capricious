import type {
  DerivedDatasetError,
  DerivedDatasetsError,
  PipelineError,
} from '@eltjs/elt';
import type { SQLiteTable } from '@eltjs/elt-sqlite';
import plur from 'plur';

import { errors } from '../error-scope.ts';

/** The tables of the warehouse are not up to date. A family: only a leaf is thrown, and the leaf says the next step. */
export abstract class RefreshError extends Error {
  abstract override readonly name:
    'RefreshFailedError' | 'StaleWarehouseError' | 'UndeclaredInputError';
  static {
    errors.brandFamily(this, 'RefreshError');
  }
}

/** A source or a table failed: fix what the message names. */
export class RefreshFailedError extends RefreshError {
  override readonly name = 'RefreshFailedError';
  static {
    errors.brandOperational(this, 'RefreshFailedError');
  }

  constructor(
    failure:
      PipelineError<SQLiteTable> | DerivedDatasetError | DerivedDatasetsError,
  ) {
    super(`the refresh failed, so no dataset is built: ${failure.message}`, {
      cause: failure,
    });
  }
}

export type UndeclaredInput = {
  readonly dataset: string;
  /** The datasets that read it, which can be undeclared too. */
  readonly readers: readonly string[];
};

/** The datasets read others that no file declares: declare each, or stop reading it. */
export class UndeclaredInputError extends RefreshError {
  override readonly name = 'UndeclaredInputError';
  static {
    errors.brandOperational(this, 'UndeclaredInputError');
  }

  constructor({
    folder,
    inputs,
  }: {
    readonly folder: string;
    readonly inputs: readonly UndeclaredInput[];
  }) {
    super(
      [
        `no file of ${folder}/silver or ${folder}/gold declares what the project reads, so no refresh makes it, and a build would read old rows:`,
        ...inputs.map(
          ({ dataset, readers }) =>
            `- "${dataset}", read by ${readers.map((reader) => `"${reader}"`).join(', ')}`,
        ),
        `default-export each, or the dataset that it is a member of, from a file of ${folder}/silver, or stop reading it`,
      ].join('\n'),
    );
  }
}

export type StaleWarehouse =
  | {
      readonly kind: 'changed sources';
      readonly folder: string;
      readonly files: readonly string[];
    }
  | { readonly kind: 'no mark'; readonly cause: unknown };

function describe(stale: StaleWarehouse): string {
  switch (stale.kind) {
    case 'changed sources':
      return [
        `${stale.files.length} ${plur('file', stale.files.length)} of ${stale.folder} changed since the last refresh: run without --no-refresh`,
        ...stale.files,
      ].join('\n');
    case 'no mark':
      return 'the last refresh did not finish, or another tool made the warehouse: run without --no-refresh';
  }
}

/** The warehouse is not of the sources there are: run without `--no-refresh`. */
export class StaleWarehouseError extends RefreshError {
  override readonly name = 'StaleWarehouseError';
  static {
    errors.brandOperational(this, 'StaleWarehouseError');
  }

  constructor(stale: StaleWarehouse) {
    super(describe(stale), 'cause' in stale ? { cause: stale.cause } : {});
  }
}
