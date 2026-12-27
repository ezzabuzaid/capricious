import { RefusedDataError } from '@zukhruf/evals/ranking';

/**
 * A slice whose values the rows have and that holds no query to score on this
 * collection: a fact of the data, which a host can report beside the scores of
 * the whole. Every other `RefusedDataError` of `PairSlice.of` is a mistake in the
 * declaration or in the data. The message has the counts of what matches.
 */
export class EmptySliceError extends RefusedDataError {}
