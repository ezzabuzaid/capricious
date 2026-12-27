import { ErrorScope } from '@zukhruf/errors';

const errors = new ErrorScope('@capricious/collections');

/**
 * A slice whose values the rows have and that holds no query to score on this
 * collection: a fact of the data, which a host can report beside the scores of
 * the whole. It is no `RefusedDataError`, which `PairSlice.of` throws for a
 * mistake in the declaration or in the data. The message has the counts of what
 * matches.
 */
export class EmptySliceError extends Error {
  override readonly name = 'EmptySliceError';
  static {
    errors.brandOperational(this, 'EmptySliceError');
  }
}
