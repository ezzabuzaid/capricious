/** Which rows a Sample draws. */
export interface Draw {
  /** The rule as a sentence, for the description of the view. */
  readonly description: string;
  /** The columns of the candidates that `selectDrawn` names. */
  readonly reads: readonly string[];
  /**
   * An SQL condition that is true for a drawn row. `row` is the SQL name of a
   * candidate and `number` that of its number, a whole number from 0 to below
   * 2 ** 52. Name a column as `<row>."<column>"`: SQLite reads an unknown name
   * that stands alone as a text.
   */
  selectDrawn(names: { readonly row: string; readonly number: string }): string;
}
