import { ErrorScope } from '@zukhruf/errors';
import type { RefusedDataError } from '@zukhruf/evals/ranking';
import type { DataFilesProblem, RefusedCardError } from '@zukhruf/hugging-face';

import { valueText } from './value-text.ts';

const errors = new ErrorScope('@capricious/collections');

/**
 * The files or the parts of a test collection hold what this package refuses. A
 * family: only a leaf is thrown, and the leaf says the next step (ADR 0013). What
 * a reader of `@zukhruf/evals` refuses, such as a line that is not JSON, is its
 * `RefusedDataError`. A layout of a host throws a class of its own.
 */
export abstract class RefusedCollectionError extends Error {
  abstract override readonly name:
    | 'RepeatedRowError'
    | 'RefusedRowError'
    | 'RefusedFieldError'
    | 'EmptyIdError'
    | 'EmptyCollectionError'
    | 'UnmatchedQrelsError'
    | 'UnjudgedQueryError'
    | 'RefusedQrelsError'
    | 'RefusedDatasetCardError'
    | 'NotInCardError'
    | 'UnresolvedFilesError'
    | 'SplitFormatError'
    | 'UndecodableParquetError'
    | 'MissingColumnError'
    | 'OtherColumnsError'
    | 'SliceValueError';
  static {
    errors.brandFamily(this, 'RefusedCollectionError');
  }
}

/** Two rows of the corpus or of the queries have one id: remove one of them. */
export class RepeatedRowError extends RefusedCollectionError {
  override readonly name = 'RepeatedRowError';
  static {
    errors.brandOperational(this, 'RepeatedRowError');
  }

  /** `where` is the place of the second row, and `names` are the fields that can hold its id. */
  constructor({
    where,
    names,
    id,
  }: {
    readonly where: string;
    readonly names: readonly string[];
    readonly id: string;
  }) {
    super(
      `${where}: the ${names.join(' or ')} "${id}" is listed a second time`,
    );
  }
}

/** The `RowFormat` of a layout does not parse a row: correct that row. What `parse` threw is the cause. */
export class RefusedRowError extends RefusedCollectionError {
  override readonly name = 'RefusedRowError';
  static {
    errors.brandOperational(this, 'RefusedRowError');
  }

  constructor(where: string, cause: unknown) {
    super(`${where}: ${Error.isError(cause) ? cause.message : String(cause)}`, {
      cause,
    });
  }
}

/** A field that a `RowFormat` of this package reads has another type: write a value of the expected one. */
export class RefusedFieldError extends RefusedCollectionError {
  override readonly name = 'RefusedFieldError';
  static {
    errors.brandOperational(this, 'RefusedFieldError');
  }

  constructor({
    field,
    expected,
    given,
  }: {
    readonly field: string;
    readonly expected: 'a string' | 'a string or missing';
    readonly given: unknown;
  }) {
    super(`${field} is ${expected}, not ${valueText(given)}`);
  }
}

/**
 * An id that a host gives is the empty string: give the query or the document an
 * id. The empty string names nothing, and no line of a TREC file can hold it, so
 * no writer needs a check (ranking ADR 0029 of `@zukhruf/evals`).
 */
export class EmptyIdError extends RefusedCollectionError {
  override readonly name = 'EmptyIdError';
  static {
    errors.brandOperational(this, 'EmptyIdError');
  }

  /** `of` is what has the empty id. */
  constructor(
    of:
      | { readonly kind: 'query-of-pool' }
      | { readonly kind: 'document-of-pool'; readonly query: string }
      | { readonly kind: 'document-of-corpus' }
      | { readonly kind: 'document-of-topics' }
      | { readonly kind: 'query-of-topics' },
  ) {
    let which: string;
    switch (of.kind) {
      case 'query-of-pool':
        which = 'a query id of the pool';
        break;
      case 'document-of-pool':
        which = `a document id of the query "${of.query}" of the pool`;
        break;
      case 'document-of-corpus':
        which = 'a document id of the corpus';
        break;
      case 'document-of-topics':
        which = 'a document id of the corpus of a test collection';
        break;
      case 'query-of-topics':
        which = 'a query id of a test collection';
        break;
    }
    super(`${which} is a non-empty string, not ""`);
  }
}

/** A collection has no document or no query: give a file that has a row. */
export class EmptyCollectionError extends RefusedCollectionError {
  override readonly name = 'EmptyCollectionError';
  static {
    errors.brandOperational(this, 'EmptyCollectionError');
  }

  constructor(part: 'corpus' | 'queries') {
    super(
      part === 'corpus'
        ? 'the corpus of a test collection holds one document or more, not none'
        : 'a test collection holds one query or more, not none',
    );
  }
}

/** The qrels judge a query or a document that the collection lacks: add its row, or remove the grade. */
export class UnmatchedQrelsError extends RefusedCollectionError {
  override readonly name = 'UnmatchedQrelsError';
  static {
    errors.brandOperational(this, 'UnmatchedQrelsError');
  }

  /** `query-of-files` is a query that a layout does not find: the names of its files say where to look. */
  constructor(
    lacked:
      | { readonly kind: 'query'; readonly query: string }
      | {
          readonly kind: 'document';
          readonly document: string;
          readonly query: string;
        }
      | {
          readonly kind: 'query-of-files';
          readonly query: string;
          readonly qrels: readonly string[];
          readonly queries: readonly string[];
        },
  ) {
    let sentence: string;
    switch (lacked.kind) {
      case 'query':
        sentence = `the qrels of the test collection judge the query "${lacked.query}", which its queries lack`;
        break;
      case 'document':
        sentence = `the qrels of the test collection judge the document "${lacked.document}" for the query "${lacked.query}", which its corpus lacks`;
        break;
      case 'query-of-files':
        sentence = `${lacked.qrels.join(', ')}: the qrels judge the query "${lacked.query}", which ${lacked.queries.join(', ')} lacks`;
        break;
    }
    super(sentence);
  }
}

/** A `TestCollection` has a query with no grade: grade it, or hold the parts as `TopicsWithQrels`. */
export class UnjudgedQueryError extends RefusedCollectionError {
  override readonly name = 'UnjudgedQueryError';
  static {
    errors.brandOperational(this, 'UnjudgedQueryError');
  }

  constructor(query: string) {
    super(
      `the test collection holds the query "${query}", which its qrels do not judge`,
    );
  }
}

/**
 * A reader of `@zukhruf/evals` refuses the qrels and knows no file. The refusal
 * is the cause, and its class says the next step.
 */
export class RefusedQrelsError extends RefusedCollectionError {
  override readonly name = 'RefusedQrelsError';
  static {
    errors.brandOperational(this, 'RefusedQrelsError');
  }

  constructor(files: readonly string[], refusal: RefusedDataError) {
    super(`${files.join(', ')}: ${refusal.message}`, { cause: refusal });
  }
}

/** `@zukhruf/hugging-face` refuses the card of a dataset: correct the card. The refusal is the cause. */
export class RefusedDatasetCardError extends RefusedCollectionError {
  override readonly name = 'RefusedDatasetCardError';
  static {
    errors.brandOperational(this, 'RefusedDatasetCardError');
  }

  constructor(refusal: RefusedCardError) {
    super(refusal.message, { cause: refusal });
  }
}

/** The card of a dataset has no config or no split of the asked name: ask for one that it has. */
export class NotInCardError extends RefusedCollectionError {
  override readonly name = 'NotInCardError';
  static {
    errors.brandOperational(this, 'NotInCardError');
  }

  /** `configsFile` is the file whose configs count. `qrels` is the config of the qrels with no subset, which has two names. */
  constructor(
    configsFile: string,
    asked:
      | {
          readonly kind: 'split';
          readonly split: string;
          readonly config: string;
          readonly splits: readonly string[];
        }
      | {
          readonly kind: 'config';
          readonly config: string;
          readonly configs: readonly string[];
        }
      | { readonly kind: 'qrels'; readonly configs: readonly string[] },
  ) {
    let sentence: string;
    if (asked.kind === 'split') {
      sentence = `the config "${asked.config}" has no split "${asked.split}", and more than one split: ${asked.splits.join(', ')}`;
    } else {
      const wanted =
        asked.kind === 'config'
          ? `"${asked.config}"`
          : '"default" or "qrels" for the qrels';
      const named =
        asked.configs.length === 0
          ? 'it names no configs'
          : `its configs are ${asked.configs.join(', ')}`;
      sentence = `the card has no config ${wanted}; ${named}`;
    }
    super(`${configsFile}: ${sentence}`);
  }
}

/** A config of a card gives no files, such as by a path that matches none: correct its `data_files`. */
export class UnresolvedFilesError extends RefusedCollectionError {
  override readonly name = 'UnresolvedFilesError';
  static {
    errors.brandOperational(this, 'UnresolvedFilesError');
  }

  constructor(configsFile: string, problems: readonly DataFilesProblem[]) {
    super(
      problems.map(({ message }) => `${configsFile}: ${message}`).join('; '),
    );
  }
}

/** The files of a split are not all JSON Lines or all parquet: write the split in one of the two. */
export class SplitFormatError extends RefusedCollectionError {
  override readonly name = 'SplitFormatError';
  static {
    errors.brandOperational(this, 'SplitFormatError');
  }

  constructor(
    { config, split }: { readonly config: string; readonly split: string },
    found:
      | { readonly kind: 'other-format'; readonly file: string }
      | {
          readonly kind: 'two-formats';
          readonly files: readonly string[];
          readonly extensions: readonly string[];
        },
  ) {
    const named = `the split "${split}" of the config "${config}"`;
    super(
      found.kind === 'other-format'
        ? `${found.file}: the file is neither JSON Lines (.jsonl) nor parquet (.parquet), and ${named} names it`
        : `${found.files.join(', ')}: ${named} names files of the extensions ${found.extensions.join(' and ')}, and one split is read in one form`,
    );
  }
}

// hyparquet refuses a file that holds no parquet footer, such as one cut short
// after the read, with these messages (src/metadata.js).
const NOT_PARQUET =
  /^parquet (?:file invalid|file is too short|metadata length)/;

/** A file is not parquet, or its bytes are damaged: get the file again. The error of the decode is the cause. */
export class UndecodableParquetError extends RefusedCollectionError {
  override readonly name = 'UndecodableParquetError';
  static {
    errors.brandOperational(this, 'UndecodableParquetError');
  }

  constructor(file: string, cause: Error) {
    const refusal = NOT_PARQUET.test(cause.message)
      ? 'not a parquet file'
      : 'cannot be decoded as parquet';
    super(`${file}: ${refusal}: ${cause.message}`, { cause });
  }
}

/** `readColumns` gets the name of a column that a file lacks: name one that it has. */
export class MissingColumnError extends RefusedCollectionError {
  override readonly name = 'MissingColumnError';
  static {
    errors.brandOperational(this, 'MissingColumnError');
  }

  /** `columns` are those that the file has. */
  constructor({
    file,
    column,
    columns,
  }: {
    readonly file: string;
    readonly column: string;
    readonly columns: readonly string[];
  }) {
    super(
      `${file}: the file has no column "${column}"; its columns are ${columns.join(', ')}`,
    );
  }
}

/** A `PairSlice` gets columns that are not of its collection: read them from the files of the collection. */
export class OtherColumnsError extends RefusedCollectionError {
  override readonly name = 'OtherColumnsError';
  static {
    errors.brandOperational(this, 'OtherColumnsError');
  }

  constructor(
    slice: string,
    difference:
      | { readonly kind: 'added-document'; readonly document: string }
      | {
          readonly kind: 'document-counts';
          readonly columns: number;
          readonly corpus: number;
        }
      | {
          readonly kind: 'lacked-row';
          readonly side: 'query' | 'document';
          readonly id: string;
        },
  ) {
    let sentence: string;
    switch (difference.kind) {
      case 'added-document':
        sentence = `have a row of the document "${difference.document}", which the corpus of the collection lacks`;
        break;
      case 'document-counts':
        sentence = `have rows of ${difference.columns} documents, and the corpus of the collection holds ${difference.corpus}: read them from the files of the collection`;
        break;
      case 'lacked-row':
        sentence = `have no row of the ${difference.side} "${difference.id}", which the qrels of the collection judge`;
        break;
    }
    super(`the columns for the slice "${slice}" ${sentence}`);
  }
}

/** A `PairSlice` names a value that no row has, or one of another type than a row holds: correct the value in the slice. */
export class SliceValueError extends RefusedCollectionError {
  override readonly name = 'SliceValueError';
  static {
    errors.brandOperational(this, 'SliceValueError');
  }

  constructor(
    {
      slice,
      side,
      column,
      value,
    }: {
      readonly slice: string;
      readonly side: 'query' | 'document';
      readonly column: string;
      readonly value: string | boolean;
    },
    rows:
      | { readonly kind: 'none-has-it'; readonly count: number }
      | {
          readonly kind: 'other-type';
          readonly id: string;
          readonly found: string | boolean;
        },
  ) {
    const found =
      rows.kind === 'none-has-it'
        ? `0 of ${rows.count} rows have it`
        : `the row "${rows.id}" holds the ${typeof rows.found} ${JSON.stringify(rows.found)}`;
    super(
      `the slice "${slice}" names the ${typeof value} ${JSON.stringify(value)} for the column "${column}" of the ${side}, and ${found}`,
    );
  }
}

/**
 * A slice whose values the rows have and that holds no query to score on this
 * collection: a fact of the data, which a host can report beside the scores of
 * the whole. It is no `RefusedCollectionError`, which `PairSlice.of` throws for a
 * mistake in the declaration or in the data. The message has the counts of what
 * matches.
 */
export class EmptySliceError extends Error {
  override readonly name = 'EmptySliceError';
  static {
    errors.brandOperational(this, 'EmptySliceError');
  }

  constructor({
    slice,
    queries,
    documents,
  }: {
    readonly slice: string;
    readonly queries: { readonly matching: number; readonly of: number };
    readonly documents: { readonly matching: number; readonly of: number };
  }) {
    super(
      `no query of the slice "${slice}" has a relevant pair in it, so no measure has a value: ${queries.matching} of ${queries.of} queries match, and ${documents.matching} of ${documents.of} documents`,
    );
  }
}
