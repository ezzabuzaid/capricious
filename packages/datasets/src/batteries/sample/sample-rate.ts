import type { Draw } from './draw.ts';

/** Draws about one share of the rows, and a drawn row stays when rows are added. */
export class SampleRate implements Draw {
  readonly description: string;
  readonly reads: readonly string[] = Object.freeze([]);
  readonly #below: number;

  constructor({ share }: { share: number }) {
    if (!(share > 0 && share < 1))
      throw new RangeError(
        `The share of a sample rate must be above 0 and below 1; got ${share}.`,
      );
    this.#below = Math.ceil(share * 2 ** 52);
    this.description = `A row is drawn when its number is in the lowest ${share} of all numbers that a row can have.`;
    Object.freeze(this);
  }

  selectDrawn({ number }: { readonly number: string }): string {
    return `${number} < ${this.#below}`;
  }
}
