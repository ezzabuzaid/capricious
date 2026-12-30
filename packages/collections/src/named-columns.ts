import type { Row } from '@zukhruf/evals/ranking';
import type { FileSystem } from '@zukhruf/fs';

import { newId } from './collection-row.ts';
import { MissingColumnError } from './errors.ts';
import type { IdFields, RowFile } from './row-file.ts';
import { isId } from './row-format.ts';

/** The columns that `readColumns` of a layout reads: of the rows of the queries, and of those of the documents. */
export type ColumnNames = {
  readonly queries: readonly string[];
  readonly documents: readonly string[];
};

/** The value of each named column of one row. A null is a value that the row lacks: it is not known. */
export type ColumnValues = Readonly<Record<string, string | boolean | null>>;

/** The named columns of each query and of each document, by its id, with no text beside them. */
export type ColumnsData = {
  readonly queries: ReadonlyMap<string, ColumnValues>;
  readonly documents: ReadonlyMap<string, ColumnValues>;
};

/** Refuses a name that a file lacks, of either side, before it reads a value. */
export async function readNamedColumns(
  fileSystem: FileSystem,
  files: {
    readonly corpus: readonly RowFile[];
    readonly queries: readonly RowFile[];
  },
  ids: IdFields,
  names: ColumnNames,
): Promise<ColumnsData> {
  const documents = new NamedColumns(
    'documents',
    names.documents,
    files.corpus,
    ids,
  );
  const queries = new NamedColumns(
    'queries',
    names.queries,
    files.queries,
    ids,
  );
  await documents.check(fileSystem);
  await queries.check(fileSystem);
  return {
    queries: await queries.read(fileSystem),
    documents: await documents.read(fileSystem),
  };
}

class NamedColumns {
  readonly #names: readonly string[];
  readonly #files: readonly RowFile[];
  readonly #ids: IdFields;

  constructor(
    side: 'queries' | 'documents',
    names: readonly string[],
    files: readonly RowFile[],
    ids: IdFields,
  ) {
    const id = names.find(isId);
    if (id !== undefined)
      throw new RangeError(
        `readColumns names the column "${id}" of the ${side}, which a layout reads as the id of a row`,
      );
    this.#names = names;
    this.#files = files;
    this.#ids = ids;
  }

  async check(fileSystem: FileSystem): Promise<void> {
    for (const file of this.#files) {
      const columns = await file.columns(fileSystem);
      // A JSON Lines file with no row, as a shard can be: it lacks no column.
      if (columns.length === 0) continue;
      const lacked = this.#names.find((name) => !columns.includes(name));
      if (lacked !== undefined)
        throw new MissingColumnError({
          file: file.name,
          column: lacked,
          columns,
        });
    }
  }

  async read(
    fileSystem: FileSystem,
  ): Promise<ReadonlyMap<string, ColumnValues>> {
    const wanted = [...this.#ids, ...this.#names];
    const rows = new Map<string, ColumnValues>();
    for (const file of this.#files)
      for await (const { row } of file.rows(fileSystem, wanted))
        rows.set(newId(row, rows, this.#ids), this.#values(row));
    return rows;
  }

  #values(row: Row): ColumnValues {
    return Object.fromEntries(
      this.#names.map((name) => [name, columnValue(row, name)]),
    );
  }
}

function columnValue(row: Row, name: string): string | boolean | null {
  const value = row.field(name) ?? null;
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return value;
  throw row.fieldError(name, 'a string, a boolean or null', value);
}
