import { RefusedDataError } from '@zukhruf/evals/ranking';

import type { ColumnValues } from './named-columns.ts';
import { isId } from './row-format.ts';

/** The value that each named column of a row must have. */
export type SliceValues = Readonly<Record<string, string | boolean>>;

/** What a pair slice asks of one side of a pair: of the row of its query, or of its document. */
export class RowCondition {
  readonly #slice: string;
  readonly #side: 'query' | 'document';
  readonly #values: readonly (readonly [
    column: string,
    value: string | boolean,
  ])[];

  constructor(slice: string, side: 'query' | 'document', values: SliceValues) {
    this.#slice = slice;
    this.#side = side;
    this.#values = Object.entries(values).toSorted(([one], [other]) =>
      one < other ? -1 : 1,
    );
    if (this.#values.length === 0)
      throw new RangeError(
        `The slice "${slice}" names no column of the ${side}: a pair slice names one or more for the query and for the document`,
      );
    const id = this.columns().find(isId);
    if (id !== undefined)
      throw new RangeError(
        `The slice "${slice}" names the column "${id}" of the ${side}, which a layout reads as the id of a row`,
      );
  }

  columns(): readonly string[] {
    return this.#values.map(([column]) => column);
  }

  /** Which of the ids have a row that matches, and how many have one that a null leaves unknown. */
  match(
    ids: Iterable<string>,
    rows: ReadonlyMap<string, ColumnValues>,
  ): { readonly matching: ReadonlySet<string>; readonly unknown: number } {
    const by = Map.groupBy(ids, (id) => this.#test(id, rows.get(id) ?? {}));
    return {
      matching: new Set(by.get('matching')),
      unknown: by.get('unknown')?.length ?? 0,
    };
  }

  toJSON(): SliceValues {
    return Object.fromEntries(this.#values);
  }

  // As SQL's AND reads a null: a row with another value in one column does not
  // match, whatever its other columns hold, and else a null leaves it unknown.
  #test(id: string, row: ColumnValues): 'matching' | 'differing' | 'unknown' {
    const held = this.#values.map(([column, value]) => {
      const found = row[column];
      if (found === undefined)
        throw new RangeError(
          `The rows have no column "${column}": read them with the columns() of the slice`,
        );
      // One row of a JSON Lines file can hold "true" where the others hold
      // true, and would leave the slice with no word.
      if (found !== null && typeof found !== typeof value)
        throw new RefusedDataError(
          `the slice "${this.#slice}" names the ${typeof value} ${JSON.stringify(value)} for the column "${column}" of the ${this.#side}, and the row "${id}" holds the ${typeof found} ${JSON.stringify(found)}`,
        );
      return { found, value };
    });
    if (held.some(({ found, value }) => found !== null && found !== value))
      return 'differing';
    return held.some(({ found }) => found === null) ? 'unknown' : 'matching';
  }
}
