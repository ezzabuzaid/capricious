import { BeirQrels } from '@zukhruf/evals/ranking';
import type { FileSystem } from '@zukhruf/fs';

import type { Document } from './corpus.ts';
import { CollectionFiles, type Layout } from './layout.ts';
import type { ColumnNames, ColumnsData } from './named-columns.ts';
import {
  type FormatColumns,
  type FormatOptions,
  type GivenFormats,
  LayoutFormats,
} from './row-format.ts';
import type { SplitData } from './topics-with-qrels.ts';
import type { Topics, TopicsData } from './topics.ts';

export type BeirSplitOptions = { readonly split: string };

/** `corpus.jsonl`, `queries.jsonl` and `qrels/<split>.tsv`, as BEIR's GenericDataLoader loads one split of a folder. */
export class BeirLayout<
  Q = string,
  D extends Document = Document,
> implements Layout<Q, D> {
  readonly #split: string;
  readonly #formats: LayoutFormats<Q, D>;
  readonly #files: CollectionFiles<Q, D>;

  /**
   * Reads and writes each query with `queries`, or with none as its `text`
   * (`TextQuery`), and each document with `documents`, or with none as its
   * `title` and `text` (`TitledDocument`).
   */
  constructor(options: BeirSplitOptions & FormatOptions<Q, D>);
  constructor({ split, ...formats }: BeirSplitOptions & GivenFormats<Q, D>) {
    this.#split = split;
    this.#formats = new LayoutFormats(formats);
    this.#files = new CollectionFiles(
      `qrels/${split}.tsv`,
      new BeirQrels(),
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

  toJSON(): { readonly format: 'beir'; readonly split: string } {
    return { format: 'beir', split: this.#split };
  }

  columns(): FormatColumns {
    return this.#formats.columns();
  }
}
