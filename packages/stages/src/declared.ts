import type { QueryType } from '@zukhruf/retrieval';

import type { Evaluation } from '@capricious/declarations';
import type {
  LoadedCheck,
  LoadedComparison,
  LoadedDecision,
  LoadedEvaluation,
} from '@capricious/declarations/loaders';

import type { FileContentError } from './errors.ts';
import type { HeldOut } from './held-out.ts';

export type Declared = {
  readonly evaluations: readonly LoadedEvaluation[];
  readonly comparisons: readonly LoadedComparison[];
  readonly decisions: readonly LoadedDecision[];
  readonly checks: readonly LoadedCheck[];
  readonly heldOut: HeldOut;
  readonly confirmed: Confirmations;
};

// A held-out split of a decision that a record of the split's declaration
// and key confirmed, in git or on disk: final, so no stage runs a system on
// it or scores it again, and the record stays as it was first written (ADR
// 0007). The record's text is read in full only to be shown.
export type Confirmed = {
  readonly decision: LoadedDecision;
  readonly split: string;
  readonly stage: string;
  readonly place: Place;
  readonly text: string;
};

// A held-out split whose data a record on disk that does not read may have
// confirmed, this decision's or another's: what it confirmed is unknown, so the
// split has no stage and its confirm is blocked.
export type Damaged = {
  readonly decision: LoadedDecision;
  readonly split: string;
  readonly reason: FileContentError;
};

// The confirmed splits that a command knows: those found when it declared its
// stages, and each that a confirm stage found of its own declaration when it
// ran; and the splits whose record was damaged when it declared its stages.
export class Confirmations {
  readonly #each: Confirmed[];
  readonly damaged: readonly Damaged[];

  constructor(each: readonly Confirmed[], damaged: readonly Damaged[]) {
    this.#each = [...each];
    this.damaged = damaged;
  }

  add(confirmed: Confirmed): void {
    this.#each.push(confirmed);
  }

  // In the order of the decisions, then of their held-out splits.
  all(): readonly Confirmed[] {
    return this.#each;
  }

  by(decision: LoadedDecision): readonly Confirmed[] {
    return this.#each.filter((each) => each.decision === decision);
  }

  of(decision: LoadedDecision, split: string): Confirmed | undefined {
    return this.by(decision).find((each) => each.split === split);
  }

  // The confirmed split whose confirm stage the name would be.
  named(stage: string): Confirmed | undefined {
    return this.#each.find((each) => each.stage === stage);
  }
}

// A split that stages run systems on: a split of an evaluation's collection
// that no decision holds out, or a held-out split of a decision whose change
// is set, with the decision's evaluation narrowed to its baseline and its
// change, so its run, judge and confirm stages read those two systems only.
export type SplitRun =
  | {
      readonly kind: 'evaluation';
      readonly loaded: LoadedEvaluation;
      readonly split: string;
    }
  | Confirming;

export type Confirming = {
  readonly kind: 'confirmation';
  readonly loaded: LoadedEvaluation;
  readonly split: string;
  readonly decision: LoadedDecision;
  readonly change: string;
};

export function splitRuns({
  evaluations,
  decisions,
  heldOut,
  confirmed,
}: Pick<
  Declared,
  'evaluations' | 'decisions' | 'heldOut' | 'confirmed'
>): SplitRun[] {
  return [
    ...evaluations.flatMap((loaded) =>
      evaluationSplits(loaded, heldOut).map((split): SplitRun => ({
        kind: 'evaluation',
        loaded,
        split,
      })),
    ),
    ...decisions.flatMap((decision) => {
      const { baseline, change, splits } = decision.decision.confirm;
      if (change === undefined) return [];
      const loaded = narrowed(decision.evaluation, [baseline, change]);
      return splits
        .filter(
          (split) =>
            confirmed.of(decision, split) === undefined &&
            !confirmed.damaged.some(
              (each) => each.decision === decision && each.split === split,
            ),
        )
        .map((split): SplitRun => ({
          kind: 'confirmation',
          loaded,
          split,
          decision,
          change,
        }));
    }),
  ];
}

// The splits of an evaluation's collection that its own stages run: every
// split that no decision holds out.
export function evaluationSplits(
  { evaluation }: LoadedEvaluation,
  heldOut: HeldOut,
): string[] {
  return evaluation.collection.splits.filter(
    (split) => heldOut.by(evaluation.collection, split).length === 0,
  );
}

function narrowed(
  loaded: LoadedEvaluation,
  systems: readonly string[],
): LoadedEvaluation {
  const kept = (all: Evaluation<QueryType>['systems']) =>
    Object.fromEntries(
      Object.entries(all).filter(([system]) => systems.includes(system)),
    );
  // Apart, so each keeps its judge with its evaluation.
  return loaded.judge === undefined
    ? {
        ...loaded,
        evaluation: {
          ...loaded.evaluation,
          systems: kept(loaded.evaluation.systems),
        },
      }
    : {
        ...loaded,
        evaluation: {
          ...loaded.evaluation,
          systems: kept(loaded.evaluation.systems),
        },
      };
}

// Where a record is: a commit and its path from the repository's top, or a
// file on disk, by its path from the top (from the root outside git).
export type Place =
  | { readonly kind: 'commit'; readonly commit: string; readonly path: string }
  | { readonly kind: 'file'; readonly path: string };
