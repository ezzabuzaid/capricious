import { JsonQrels } from '@zukhruf/evals/ranking';
import type { FileSystem } from '@zukhruf/fs';

import type { Document } from './corpus.ts';
import { CollectionFiles, type Layout } from './layout.ts';
import type { ColumnNames, ColumnsData } from './named-columns.ts';
import {
  type FormatColumns,
  type FormatOptions,
  type GivenFormats,
  LayoutFormats,
  type WhenDocument,
  type WhenText,
} from './row-format.ts';
import type { SplitData } from './topics-with-qrels.ts';
import type { Topics, TopicsData } from './topics.ts';

/** `corpus.jsonl`, `queries.jsonl` and ranx's `qrels.json`. */
export class JsonQrelsLayout<
  Q = string,
  D extends Document = Document,
> implements Layout<Q, D> {
  readonly #formats: LayoutFormats<Q, D>;
  readonly #files: CollectionFiles<Q, D>;

  /**
   * Reads and writes each query with `queries`, or with none as its `text`
   * (`TextQuery`), and each document with `documents`, or with none as its
   * `title` and `text` (`TitledDocument`).
   */
  constructor(options: FormatOptions<Q, D>);
  /** Reads and writes each row with the default formats. */
  constructor(...none: WhenText<Q, WhenDocument<D, []>>);
  constructor(formats: GivenFormats<Q, D> = {}) {
    this.#formats = new LayoutFormats(formats);
    this.#files = new CollectionFiles(
      'qrels.json',
      new JsonQrels(),
      this.#formats,
    );
  }

  read(fileSystem: FileSystem): Promise<SplitData<Q, D>> {
    return this.#files.read(fileSystem);
  }

  readTopics(fileSystem: FileSystem): Promise<TopicsData<Q, D>> {
    return this.#files.readTopics(fileSystem);
  }

  readColumns(
    fileSystem: FileSystem,
    names: ColumnNames,
  ): Promise<ColumnsData> {
    return this.#files.readColumns(fileSystem, names);
  }

  write(topics: Topics<Q, D>, directory: string): Promise<void> {
    return this.#files.write(topics, directory);
  }

  toJSON(): { readonly format: 'json' } {
    return { format: 'json' };
  }

  columns(): FormatColumns {
    return this.#formats.columns();
  }
}
