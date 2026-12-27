import { Note, type Primitive, type Section, Table } from '@zukhruf/evals';

// A comparison on one slice of its split: how much of the split the slice
// holds, with the difference of the means of each change, or why no measure has
// a value there. It has no p, no interval and no verdict, as the comparison
// tests no slice (capricious ADR 0022).
export type ReportedSlice = { readonly name: string } & (
  | {
      readonly kind: 'scored';
      readonly counts: {
        readonly queries: { readonly scored: number; readonly of: number };
        readonly pairs: { readonly judged: number; readonly of: number };
      };
      readonly differences: readonly {
        readonly baseline: string;
        readonly change: string;
        readonly measure: string;
        readonly difference: number;
      }[];
    }
  | { readonly kind: 'unscored'; readonly reason: string }
);

// The section of one slice. A run shows by the label that the caller gives for
// the system.
export class SliceSection implements Section {
  readonly id: string;
  readonly claim: string;
  readonly primitives: readonly Primitive[];

  constructor(slice: ReportedSlice, label: (system: string) => string) {
    this.id = `slice-${slice.name}`;
    if (slice.kind === 'unscored') {
      this.claim = `Slice ${slice.name}: no score`;
      this.primitives = [new Note(slice.reason)];
      return;
    }
    const { queries, pairs } = slice.counts;
    this.claim = `Slice ${slice.name}: ${queries.scored} of ${queries.of} queries, ${pairs.judged} of ${pairs.of} judged pairs, no test`;
    this.primitives = [
      new Table(
        ['change', 'against', 'measure', 'difference'],
        slice.differences.map(({ change, baseline, measure, difference }) =>
          [label(change), label(baseline), measure, difference.toFixed(4)].map(
            (text) => ({ text, tone: 'neutral' as const }),
          ),
        ),
      ),
    ];
  }
}
