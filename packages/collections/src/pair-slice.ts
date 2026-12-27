import { RefusedDataError } from '@zukhruf/evals/ranking';

import type { Corpus } from './corpus.ts';
import { EmptySliceError } from './empty-slice-error.ts';
import { GradedPairs } from './graded-pairs.ts';
import type {
  ColumnNames,
  ColumnValues,
  ColumnsData,
} from './named-columns.ts';
import type { Pair } from './pool.ts';
import { RowCondition, type SliceValues } from './row-condition.ts';
import { SlicedCollection } from './sliced-collection.ts';
import { TestCollection } from './test-collection.ts';

/**
 * A part of a test collection by the columns of its rows, declared by name to
 * score runs on it beside the whole: the pairs whose query row has each value
 * of `query` and whose document row has each value of `document` (ADR 0012).
 * A null in a row is a value that is not known, and matches none.
 */
export class PairSlice {
  readonly name: string;
  readonly #query: RowCondition;
  readonly #document: RowCondition;

  /**
   * A name that cannot be the name of a folder, a side with no column, and a
   * column that a layout reads as the id of a row are each a `RangeError`.
   * Whether the rows have a column is in the files, so `readColumns` of the
   * layout refuses one that they lack.
   */
  constructor({
    name,
    query,
    document,
  }: {
    readonly name: string;
    readonly query: SliceValues;
    readonly document: SliceValues;
  }) {
    if (['', '.', '..'].includes(name) || /[/\\\0]/.test(name))
      throw new RangeError(
        `The name of a slice is the name of a folder, not ${JSON.stringify(name)}`,
      );
    this.name = name;
    this.#query = new RowCondition(name, 'query', query);
    this.#document = new RowCondition(name, 'document', document);
  }

  /** The columns that the slice asks for, as `readColumns` of a layout takes them. */
  columns(): ColumnNames {
    return {
      queries: this.#query.columns(),
      documents: this.#document.columns(),
    };
  }

  /**
   * The slice of the collection, from the columns that the collection's layout
   * read from its files. A query that does not match leaves the collection, and
   * a document that does not match leaves the qrels. A query that then has no
   * relevant pair, one with a grade of 1 or more, leaves too and is counted. A
   * slice with no query left is an `EmptySliceError`. Each of these is another
   * `RefusedDataError`: columns that lack a query of the collection, columns
   * whose documents are not those of its corpus, a value of another type than the
   * slice names, and a value that no row has. The columns can have more queries,
   * as a collection can hold the judged ones of a split alone.
   */
  of(
    collection: TestCollection<unknown>,
    columns: ColumnsData,
  ): SlicedCollection {
    const all = GradedPairs.from(collection.qrels);
    this.#checkRows('query', all.queries, columns.queries);
    this.#checkRows('document', all.documents, columns.documents);
    this.#checkCorpus(collection.corpus, columns.documents);

    const { queries, documents } = this.#match(
      { queries: all.queries, documents: columns.documents.keys() },
      columns,
    );
    const pairs = all.within(queries.matching, documents.matching);
    if (pairs.queries.size === 0)
      throw new EmptySliceError(
        `no query of the slice "${this.name}" has a relevant pair in it, so no measure has a value: ${queries.matching.size} of ${all.queries.size} queries match, and ${documents.matching.size} of ${columns.documents.size} documents`,
      );

    return new SlicedCollection(
      new TestCollection<unknown>({
        corpus: collection.corpus,
        queries: new Map(
          [...pairs.queries].map((id) => [id, collection.queries.get(id)]),
        ),
        qrels: pairs.toQrels(),
        ignoreIdenticalIds: collection.ignoreIdenticalIds,
      }),
      documents.matching,
      {
        queries: {
          scored: pairs.queries.size,
          of: all.queries.size,
          withoutRelevant: queries.matching.size - pairs.queries.size,
          unknown: queries.unknown,
        },
        pairs: {
          judged: pairs.judged,
          of: all.judged,
          relevant: pairs.relevant,
        },
        documents: {
          matching: documents.matching.size,
          of: columns.documents.size,
          unknown: documents.unknown,
        },
      },
    );
  }

  /**
   * Whether both rows of a judged pair match, whatever its grade is: `of` leaves
   * a query with no relevant pair out of the scores, and its pairs are in the
   * slice all the same. A pair with another value in either row is outside, and
   * else a null in either row leaves it unknown. Columns that lack the query or
   * the document are a `RefusedDataError`, and so is a value that no row has.
   */
  membership(
    { query, document }: Pair,
    columns: ColumnsData,
  ): 'inside' | 'outside' | 'unknown' {
    this.#checkRows('query', new Set([query]), columns.queries);
    this.#checkRows('document', new Set([document]), columns.documents);
    const { queries, documents } = this.#match(
      { queries: [query], documents: [document] },
      columns,
    );
    const sides = [queries, documents];
    if (sides.every(({ matching }) => matching.size === 1)) return 'inside';
    const differs = sides.some(
      ({ matching, unknown }) => matching.size + unknown === 0,
    );
    return differs ? 'outside' : 'unknown';
  }

  /** The declaration as data, with the columns of each side in the order of their names. */
  toJSON(): {
    readonly name: string;
    readonly query: SliceValues;
    readonly document: SliceValues;
  } {
    return {
      name: this.name,
      query: this.#query.toJSON(),
      document: this.#document.toJSON(),
    };
  }

  // The columns of an older copy of the files would take a document that no one
  // judged out of each run, with no word.
  #checkCorpus(corpus: Corpus, rows: ReadonlyMap<string, unknown>): void {
    const added = rows.keys().find((id) => !corpus.has(id));
    if (added !== undefined)
      throw new RefusedDataError(
        `the columns for the slice "${this.name}" have a row of the document "${added}", which the corpus of the collection lacks`,
      );
    if (rows.size !== corpus.size)
      throw new RefusedDataError(
        `the columns for the slice "${this.name}" have rows of ${rows.size} documents, and the corpus of the collection holds ${corpus.size}: read them from the files of the collection`,
      );
  }

  // The one way to an answer about a row, so none is given for a value that no
  // row has. A side with a match has each value.
  #match(
    ids: {
      readonly queries: Iterable<string>;
      readonly documents: Iterable<string>;
    },
    columns: ColumnsData,
  ) {
    const queries = this.#query.match(ids.queries, columns.queries);
    const documents = this.#document.match(ids.documents, columns.documents);
    if (queries.matching.size === 0)
      this.#checkValues('query', this.#query, columns.queries);
    if (documents.matching.size === 0)
      this.#checkValues('document', this.#document, columns.documents);
    return { queries, documents };
  }

  // A misspelled value would read as a slice that is empty in fact. Asked of
  // every row, as a value can be that of the queries of another split alone.
  #checkValues(
    side: 'query' | 'document',
    condition: RowCondition,
    rows: ReadonlyMap<string, ColumnValues>,
  ): void {
    for (const [column, value] of Object.entries(condition.toJSON()))
      if (!rows.values().some((row) => row[column] === value))
        throw new RefusedDataError(
          `the slice "${this.name}" names the ${typeof value} ${JSON.stringify(value)} for the column "${column}" of the ${side}, and 0 of ${rows.size} rows have it`,
        );
  }

  // The columns of another split or of other files would leave a pair out with
  // no word.
  #checkRows(
    side: 'query' | 'document',
    judged: ReadonlySet<string>,
    rows: ReadonlyMap<string, unknown>,
  ): void {
    const lacked = judged.keys().find((id) => !rows.has(id));
    if (lacked !== undefined)
      throw new RefusedDataError(
        `the columns for the slice "${this.name}" have no row of the ${side} "${lacked}", which the qrels of the collection judge`,
      );
  }
}
