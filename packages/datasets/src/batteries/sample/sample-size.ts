import type { Draw } from './draw.ts';

/** Draws a number of rows, or all when there are fewer. */
export class SampleSize implements Draw {
  readonly description: string;
  readonly reads: readonly string[] = Object.freeze([]);
  readonly #rows: number;

  constructor({ rows }: { rows: number }) {
    if (!(Number.isInteger(rows) && rows > 0))
      throw new RangeError(
        `The rows of a sample size must be a whole number above 0; got ${rows}.`,
      );
    this.#rows = rows;
    this.description = `The rows with the lowest numbers are drawn, at most ${rows}. A row that already has a reason takes no place.`;
    Object.freeze(this);
  }

  selectDrawn({
    row,
    number,
  }: {
    readonly row: string;
    readonly number: string;
  }): string {
    return `rank() OVER (PARTITION BY ${row}.reason IS NULL ORDER BY ${number}, ${row}._id) <= ${this.#rows}`;
  }
}
