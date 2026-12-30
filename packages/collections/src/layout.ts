import { join } from 'node:path';

import {
  type Qrels,
  type QrelsFormat,
  RefusedDataError,
} from '@zukhruf/evals/ranking';
import type { FileSystem } from '@zukhruf/fs';

import { newId, parseValue } from './collection-row.ts';
import type { Document } from './corpus.ts';
import { Drafts } from './drafts.ts';
import { RefusedQrelsError, UnmatchedQrelsError } from './errors.ts';
import { readCorpus } from './file-corpus.ts';
import { JsonLinesFile } from './json-lines-file.ts';
import {
  type ColumnNames,
  type ColumnsData,
  readNamedColumns,
} from './named-columns.ts';
import type { IdFields, RowFile } from './row-file.ts';
import type { FormatColumns, LayoutFormats, RowFormat } from './row-format.ts';
import { type SplitData, TopicsWithQrels } from './topics-with-qrels.ts';
import type { Topics, TopicsData } from './topics.ts';

/**
 * The files of a test collection, a Data Mapper between its parts and a
 * folder: `read` reads the corpus, the queries and the qrels from a file
 * system, `readTopics` reads the corpus and every query of a folder that has
 * no qrels yet and opens no qrels file, and `write` writes the files that
 * `read` reads back to the same parts: the corpus and the queries of any
 * `Topics`, and the qrels only of a `TopicsWithQrels` (a `TestCollection`
 * is one), so `readTopics` reads back topics with no grades yet. Whether
 * the queries are documents of the corpus is not in the files: the host
 * declares it when it builds the `Topics` or the `TestCollection`. Each
 * query is a `Q` and each document a `D`, which the layout's `RowFormat` of
 * each reads from its row and writes back (ADR 0005, ADR 0011). A layout
 * reads each file of the corpus and the queries in one pass as a stream, and
 * the corpus keeps the documents in their files (ADR 0007). `read` and `readTopics` refuse what
 * the files hold with a `RefusedCollectionError`, or with the `RefusedDataError`
 * of `@zukhruf/evals` when its reader refuses a row (ADR 0013). A layout of a
 * host throws an operational class of its own.
 */
export interface Layout<Q = string, D extends Document = Document> {
  read(fileSystem: FileSystem): Promise<SplitData<Q, D>>;
  readTopics(fileSystem: FileSystem): Promise<TopicsData<Q, D>>;
  /**
   * The value of each named column of each query and of each document, by its
   * id, with no text (ADR 0012): of the rows that `readTopics` reads, so of
   * every query of the split. A null is a value that a row lacks. A column that
   * a file lacks is a `MissingColumnError` that names both, before any value is
   * read. A value that is no string, boolean or null is a `RefusedDataError` of
   * `@zukhruf/evals`. A name that a layout reads as the id of a row is a
   * `RangeError`.
   */
  readColumns(fileSystem: FileSystem, names: ColumnNames): Promise<ColumnsData>;
  write(topics: Topics<Q, D>, directory: string): Promise<void>;
  /**
   * The description of the files that the layout reads, which names no field of
   * a row: two layouts that read other fields of the same files are over the
   * same data, and have one description.
   */
  toJSON(): { readonly format: string };
  /**
   * The fields that the layout reads and writes beside the id of a row, which a
   * host keys a result of the texts by, beside `toJSON()`, and never the data.
   */
  columns(): FormatColumns;
}

const CORPUS = 'corpus.jsonl';
const QUERIES = 'queries.jsonl';
const TOPICS = {
  corpus: [new JsonLinesFile(CORPUS)],
  queries: [new JsonLinesFile(QUERIES)],
};
const IDS: IdFields = ['_id'];

// corpus.jsonl and queries.jsonl beside the qrels file of a layout, as BEIR's
// GenericDataLoader loads one split of a folder: read keeps the queries that
// the qrels judge, and readTopics, which opens no qrels file, every query.
export class CollectionFiles<Q, D extends Document> {
  readonly #qrels: string;
  readonly #format: QrelsFormat;
  readonly #formats: LayoutFormats<Q, D>;

  constructor(
    qrels: string,
    format: QrelsFormat,
    formats: LayoutFormats<Q, D>,
  ) {
    this.#qrels = qrels;
    this.#format = format;
    this.#formats = formats;
  }

  // The qrels file is one text that its QrelsFormat parses
  // (ranking ADR 0013 of @zukhruf/evals).
  async read(fileSystem: FileSystem): Promise<SplitData<Q, D>> {
    const [topics, qrels] = await Promise.allSettled([
      this.readTopics(fileSystem),
      readText(fileSystem, this.#qrels),
    ]);
    return splitData(fulfilled(topics), this.#parsed(fulfilled(qrels)), {
      qrels: [this.#qrels],
      queries: [QUERIES],
    });
  }

  readTopics(fileSystem: FileSystem): Promise<TopicsData<Q, D>> {
    return topicsData(fileSystem, TOPICS, IDS, this.#formats);
  }

  readColumns(
    fileSystem: FileSystem,
    names: ColumnNames,
  ): Promise<ColumnsData> {
    return readNamedColumns(fileSystem, TOPICS, IDS, names);
  }

  // A format knows no file, so the layout puts the name before its refusal.
  #parsed(text: string): Qrels {
    try {
      return this.#format.parse(text);
    } catch (error) {
      if (!(error instanceof RefusedDataError)) throw error;
      throw new RefusedQrelsError([this.#qrels], error);
    }
  }

  // The qrels file is written only for topics that hold qrels: a Topics has
  // no grades yet, and no stand-in grade is made for it (ADR 0004).
  async write(topics: Topics<Q, D>, directory: string): Promise<void> {
    const { documents, queries } = this.#formats;
    await using drafts = new Drafts();
    await drafts.write(
      join(directory, CORPUS),
      rowLines(topics.corpus, documents),
    );
    await drafts.write(
      join(directory, QUERIES),
      rowLines(topics.queries, queries),
    );
    if (topics instanceof TopicsWithQrels)
      await drafts.write(join(directory, this.#qrels), [
        this.#format.stringify(topics.qrels),
      ]);
    await drafts.commit();
  }
}

/** A line of JSON Lines for each document or query. */
async function* rowLines<T>(
  rows: AsyncIterable<[id: string, value: T]> | ReadonlyMap<string, T>,
  format: RowFormat<T>,
): AsyncGenerator<string> {
  // JSON.stringify leaves out a field that is undefined, such as a title.
  for await (const [_id, value] of rows)
    yield `${JSON.stringify({ _id, ...format.stringify(value) })}\n`;
}

async function readText(fileSystem: FileSystem, name: string): Promise<string> {
  await using file = await fileSystem.open(name);
  return await file.readFile('utf8');
}

/**
 * The value of a settled read, or its error. Reads that run together each
 * close their files, and a caller that takes their values in the order of
 * its files rejects with the error of the first file in that order.
 */
export function fulfilled<T>(result: PromiseSettledResult<T>): T {
  if (result.status === 'rejected') throw result.reason;
  return result.value;
}

/**
 * The corpus and the queries of a collection from the rows of their files,
 * whose ids are in the fields `ids` and which `formats` parse: every query,
 * in the order of its files. The two are read together, and an error is the
 * corpus's before the queries'.
 */
export async function topicsData<Q, D extends Document>(
  fileSystem: FileSystem,
  files: {
    readonly corpus: readonly RowFile[];
    readonly queries: readonly RowFile[];
  },
  ids: IdFields,
  formats: LayoutFormats<Q, D>,
): Promise<TopicsData<Q, D>> {
  const [corpus, queries] = await Promise.allSettled([
    readCorpus(fileSystem, files.corpus, ids, formats.documents),
    readQueries(fileSystem, files.queries, ids, formats.queries),
  ]);
  return { corpus: fulfilled(corpus), queries: fulfilled(queries) };
}

async function readQueries<Q>(
  fileSystem: FileSystem,
  files: readonly RowFile[],
  ids: IdFields,
  format: RowFormat<Q>,
): Promise<ReadonlyMap<string, Q>> {
  const queries = new Map<string, Q>();
  for (const file of files)
    for await (const { row } of file.rows(fileSystem))
      queries.set(newId(row, queries, ids), parseValue(row, format, ids));
  return queries;
}

/**
 * The parts of a split from its topics and its qrels. Only the queries that
 * the qrels judge are kept, and a judged query that the queries lack is
 * refused with the names of `files`.
 */
export function splitData<Q, D extends Document>(
  { corpus, queries: all }: TopicsData<Q, D>,
  qrels: Qrels,
  files: {
    readonly qrels: readonly string[];
    readonly queries: readonly string[];
  },
): SplitData<Q, D> {
  // BEIR keeps the queries of the qrels, in their order, and fails on one
  // that queries.jsonl lacks (data_loader.py:87).
  // A Q may be undefined, so a box tells a lacked query from it.
  const boxes = new Map([...all].map(([id, query]) => [id, { query }]));
  const queries = new Map<string, Q>();
  for (const id of qrels.queries) {
    const box = boxes.get(id);
    if (box === undefined)
      throw new UnmatchedQrelsError({
        kind: 'query-of-files',
        query: id,
        ...files,
      });
    queries.set(id, box.query);
  }

  return { corpus, queries, qrels };
}
