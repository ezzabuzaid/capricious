import { z } from 'zod';

import type { PairSlice, SliceCounts } from '@capricious/collections';

// How much of a split a slice holds, in the counts.json of its scores files. A
// slice with no query to score is a fact of the split and no error: it has a
// reason where another has counts.
export type SliceSize =
  | { readonly kind: 'scored'; readonly counts: SliceCounts }
  | { readonly kind: 'unscored'; readonly reason: string };

type Scored = Extract<SliceSize, { readonly kind: 'scored' }>;
type Unscored = Extract<SliceSize, { readonly kind: 'unscored' }>;

export type SliceDifference = {
  readonly baseline: string;
  readonly change: string;
  readonly measure: string;
  readonly difference: number;
};

// A slice of a comparison, in its verdicts file beside evals' own keys: each
// change's difference of the means, with no p, no interval and no verdict (ADR
// 0022).
export type ComparedSlice = { readonly name: string } & (
  (Scored & { readonly differences: readonly SliceDifference[] }) | Unscored
);

// The means of the baseline and of the change under one measure of the rule.
export type SliceMeans = {
  readonly measure: string;
  readonly baseline: number;
  readonly change: number;
  readonly difference: number;
};

// A slice that a held-out split was confirmed with, as it was declared: a
// description that the decision does not read.
export type ConfirmedSlice = ReturnType<PairSlice['toJSON']> &
  ((Scored & { readonly measures: readonly SliceMeans[] }) | Unscored);

const count = z.int().min(0);

const counts: z.ZodType<SliceCounts> = z.strictObject({
  queries: z.strictObject({
    scored: count,
    of: count,
    withoutRelevant: count,
    unknown: count,
  }),
  pairs: z.strictObject({ judged: count, of: count, relevant: count }),
  documents: z.strictObject({ matching: count, of: count, unknown: count }),
});

const scored = { kind: z.literal('scored'), counts };
const unscored = { kind: z.literal('unscored'), reason: z.string() };

export const sliceSize: z.ZodType<SliceSize> = z.discriminatedUnion('kind', [
  z.strictObject(scored),
  z.strictObject(unscored),
]);

const name = z.string();

export const comparedSlices: z.ZodType<readonly ComparedSlice[]> = z.array(
  z.discriminatedUnion('kind', [
    z.strictObject({
      name,
      ...scored,
      differences: z.array(
        z.strictObject({
          baseline: z.string(),
          change: z.string(),
          measure: z.string(),
          difference: z.number(),
        }),
      ),
    }),
    z.strictObject({ name, ...unscored }),
  ]),
);

const values = z.record(z.string(), z.union([z.string(), z.boolean()]));
const declared = { name, query: values, document: values };

export const confirmedSlices: z.ZodType<readonly ConfirmedSlice[]> = z.array(
  z.discriminatedUnion('kind', [
    z.strictObject({
      ...declared,
      ...scored,
      measures: z.array(
        z.strictObject({
          measure: z.string(),
          baseline: z.number(),
          change: z.number(),
          difference: z.number(),
        }),
      ),
    }),
    z.strictObject({ ...declared, ...unscored }),
  ]),
);
