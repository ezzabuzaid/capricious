import { RefusedDataError } from '@zukhruf/evals/ranking';
import type { FileSystem } from '@zukhruf/fs';

import { newId, parseValue } from './collection-row.ts';
import type { Corpus, Document } from './corpus.ts';
import { RefusedCollectionError } from './errors.ts';
import type { IdFields, RowFile } from './row-file.ts';
import type { RowFormat } from './row-format.ts';

// A file of the corpus and the place in the corpus where its places start:
// the place of a row in the corpus is `start` and its place in the file.
type Placed = { readonly file: RowFile; readonly start: number };

/**
 * The corpus of the files of a split, in their order: the documents stay in
 * the files, and the corpus index holds the place of each id's row. Each
 * `get` and each pass opens a file and closes it (ADR 0007).
 */
class FileCorpus<D extends Document> implements Corpus<D> {
  readonly #fileSystem: FileSystem;
  readonly #files: readonly Placed[];
  readonly #index: ReadonlyMap<string, number>;
  readonly #ids: IdFields;
  readonly #format: RowFormat<D>;

  constructor(
    fileSystem: FileSystem,
    files: readonly Placed[],
    index: ReadonlyMap<string, number>,
    ids: IdFields,
    format: RowFormat<D>,
  ) {
    this.#fileSystem = fileSystem;
    this.#files = files;
    this.#index = index;
    this.#ids = ids;
    this.#format = format;
  }

  get size(): number {
    return this.#index.size;
  }

  has(id: string): boolean {
    return this.#index.has(id);
  }

  async get(id: string): Promise<D | undefined> {
    const place = this.#index.get(id);
    if (place === undefined) return undefined;
    const held = this.#files.findLast((each) => each.start <= place);
    if (held === undefined)
      throw new Error(`No file of the corpus holds the row ${place}`);
    const { file, start } = held;
    const at = place - start;
    const changed = (cause?: unknown) =>
      new Error(
        `${file.place(at)}: the file changed after the read and no longer holds the row of "${id}" here`,
        { cause },
      );
    try {
      const row = await file.row(this.#fileSystem, at);
      if (row?.id(this.#ids) !== id) throw changed();
      return parseValue(row, this.#format, this.#ids);
    } catch (error) {
      if (
        error instanceof RefusedCollectionError ||
        error instanceof RefusedDataError
      )
        throw changed(error);
      throw error;
    }
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<[id: string, document: D]> {
    for (const { file } of this.#files)
      for await (const { row } of file.rows(this.#fileSystem))
        yield [row.id(this.#ids), parseValue(row, this.#format, this.#ids)];
  }
}

/**
 * Reads each file in one pass and checks each row: an id in the fields
 * `ids`, listed once across all the files, and a document that `format`
 * parses.
 */
export async function readCorpus<D extends Document>(
  fileSystem: FileSystem,
  files: readonly RowFile[],
  ids: IdFields,
  format: RowFormat<D>,
): Promise<Corpus<D>> {
  const index = new Map<string, number>();
  const placed: Placed[] = [];
  let start = 0;
  for (const file of files) {
    let end = start;
    for await (const { at, row } of file.rows(fileSystem)) {
      index.set(newId(row, index, ids), start + at);
      parseValue(row, format, ids);
      end = start + at + 1;
    }
    // A file with no row holds no place, so no get looks for one in it.
    if (end > start) placed.push({ file, start });
    start = end;
  }
  return new FileCorpus(fileSystem, placed, index, ids, format);
}
