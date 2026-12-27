import type { Row } from '@zukhruf/evals/ranking';
import type { FileSystem } from '@zukhruf/fs';

/** Each name that some layout reads as the id of a row: BEIR's `_id` and MTEB v2's `id`. */
export const ID_FIELDS = ['_id', 'id'] as const;

/**
 * The names of the field that holds the id of a row, in the order a reader
 * tries them: BEIR's `_id`, or also MTEB v2's `id`.
 */
export type IdFields = readonly ['_id'] | typeof ID_FIELDS;

/** A row of a file and its place in the file: a byte offset or a row number. */
export type Placed = { readonly at: number; readonly row: Row };

/**
 * A file of rows, JSON Lines or parquet, which a layout reads in one pass and
 * a corpus reads one row of by its place. Each pass and each read opens the
 * file and closes it.
 */
export interface RowFile {
  /** The name of the file in its file system. */
  readonly name: string;
  /**
   * Each row in the order of the file, with places that only grow. With
   * `wanted`, a file that keeps its columns apart, as parquet does, decodes
   * those columns alone; a file that does not gives each row whole.
   */
  rows(
    fileSystem: FileSystem,
    wanted?: readonly string[],
  ): AsyncGenerator<Placed>;
  /** The row at the place that `rows` gave, or `undefined` when the file holds none there now. */
  row(fileSystem: FileSystem, at: number): Promise<Row | undefined>;
  /**
   * The name of each column: those of the schema of a parquet file, also one
   * whose every value is null, and each field that some row of a JSON Lines
   * file has, since that file has no schema.
   */
  columns(fileSystem: FileSystem): Promise<readonly string[]>;
  /** The name of the file and the place in it, which an error starts with, such as `corpus.parquet: row 2`. */
  place(at: number): string;
}
