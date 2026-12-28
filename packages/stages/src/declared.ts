import type { QueryType } from '@zukhruf/retrieval';

import type { Evaluation } from '@capricious/declarations';
import type {
  LoadedCheck,
  LoadedComparison,
  LoadedDecision,
  LoadedEvaluation,
} from '@capricious/declarations/loaders';

import type { Place } from './confirmation-ledger.ts';
import type {
  FileContentError,
  ShallowRepositoryError,
  SpentSplitError,
} from './errors.ts';
import type { DecisionSplit, HeldOut } from './held-out.ts';

export type Declared = {
  readonly evaluations: readonly LoadedEvaluation[];
  readonly comparisons: readonly LoadedComparison[];
  readonly decisions: readonly LoadedDecision[];
  readonly checks: readonly LoadedCheck[];
  readonly heldOut: HeldOut;
  readonly confirmed: Confirmations;
};

// A held-out split of a decision that a whole record of its declaration
// confirmed, in git or on disk: final, so no stage runs a system on it or
// scores it again, and the record stays as it was first written (ADR 0007).
// The key is the record's, which differs from the split's once the data
// changed. The record's text is read in full only to be shown.
export type Confirmed = {
  readonly decision: LoadedDecision;
  readonly split: string;
  readonly stage: string;
  readonly key: string;
  readonly place: Place;
  readonly text: string;
};

// A held-out split that a record spent or can have spent and that no record
// tells to be confirmed: a whole record of another declaration, a cut record,
// one in a folder that cannot be read, one that a shallow clone lacks, or one of
// other data while the split does not load. It has no stage and its confirm is
// blocked.
export type Unconfirmable = {
  readonly decision: LoadedDecision;
  readonly split: string;
  readonly reason: FileContentError | ShallowRepositoryError | SpentSplitError;
};

// A held-out split that no record spent, and what keeps its confirm from an
// output that it reads or writes. Its confirm is blocked, and its run and judge
// stages are not: what they make, the confirm reads once nothing is in the way.
export type Obstructed = {
  readonly decision: LoadedDecision;
  readonly split: string;
  readonly obstruction: FileContentError;
};

// The confirmed splits that a command knows: those found when it declared its
// stages, and each that a confirm stage found of its own declaration when it
// ran; the splits that could not be confirmed when it declared its stages, and
// the obstructed ones; and, for a command that loads no split, the unread ones:
// a record of other data has their declaration, and only their queries tell
// whether it confirmed them.
export class Confirmations {
  readonly #each: Confirmed[];
  readonly unconfirmable: readonly Unconfirmable[];
  readonly unread: readonly DecisionSplit[];
  readonly #obstructed: readonly Obstructed[];

  constructor(
    each: readonly Confirmed[],
    unconfirmable: readonly Unconfirmable[],
    unread: readonly DecisionSplit[],
    obstructed: readonly Obstructed[],
  ) {
    this.#each = [...each];
    this.unconfirmable = unconfirmable;
    this.unread = unread;
    this.#obstructed = obstructed;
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

  // Whether the split has stages.
  isOpen(decision: LoadedDecision, split: string): boolean {
    return (
      this.of(decision, split) === undefined &&
      ![...this.unconfirmable, ...this.unread].some(
        (each) => each.decision === decision && each.split === split,
      )
    );
  }

  // What is in the way of the confirm of an open split.
  obstruction(
    decision: LoadedDecision,
    split: string,
  ): FileContentError | undefined {
    return this.#obstructed.find(
      (each) => each.decision === decision && each.split === split,
    )?.obstruction;
  }

  // With each unread split open: the stages that the root can have.
  withUnreadOpen(): Confirmations {
    return new Confirmations(
      this.#each,
      this.unconfirmable,
      [],
      this.#obstructed,
    );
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
        .filter((split) => confirmed.isOpen(decision, split))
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
