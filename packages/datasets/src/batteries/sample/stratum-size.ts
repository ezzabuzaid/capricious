import type { Draw } from './draw.ts';

/**
 * Draws a number of rows of each stratum, or all of a stratum that has fewer.
 * The rows with the same values in the columns `by` are one stratum, and NULL
 * is a value.
 */
export class StratumSize implements Draw {
  readonly description: string;
  readonly reads: readonly string[];
  readonly #rows: number;

  constructor({
    rows,
    by,
  }: {
    rows: number;
    by: readonly [string, ...string[]];
  }) {
    if (!(Number.isInteger(rows) && rows > 0))
      throw new RangeError(
        `The rows of a stratum size must be a whole number above 0; got ${rows}.`,
      );
    // A declaration runs with no typecheck, so it can give no column here.
    if (by.length === 0)
      throw new TypeError(
        'A stratum size needs at least one column in by: name the columns that make a stratum, or write new SampleSize({ rows }) to draw from all rows.',
      );
    this.#rows = rows;
    this.reads = Object.freeze([...by]);
    this.description = `The rows with the lowest numbers are drawn, at most ${rows} for each ${by.join(' and ')}. A row that already has a reason takes no place.`;
    Object.freeze(this);
  }

  selectDrawn({
    row,
    number,
  }: {
    readonly row: string;
    readonly number: string;
  }): string {
    const strata = this.reads.map((column) => `, ${row}."${column}"`);
    return `rank() OVER (PARTITION BY ${row}.reason IS NULL${strata.join('')} ORDER BY ${number}, ${row}._id) <= ${this.#rows}`;
  }
}
