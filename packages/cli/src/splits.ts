import { UnknownSplitError } from './errors.ts';

// The splits of a collection, as MTEB's eval_splits: each has its own run,
// judge and score stages and its own folders (ADR 0006).
export type Splits = readonly [string, ...string[]];

export type PickedSplit =
  | { readonly kind: 'picked'; readonly split: string }
  | { readonly kind: 'refused'; readonly error: UnknownSplitError };

// The split that a reader names, or the only one when it names none.
export function pickSplit(
  declared: Splits,
  given: string | undefined,
): PickedSplit {
  if (given === undefined && declared.length === 1)
    return { kind: 'picked', split: declared[0] };
  if (given !== undefined && declared.includes(given))
    return { kind: 'picked', split: given };
  return { kind: 'refused', error: new UnknownSplitError(given, declared) };
}
