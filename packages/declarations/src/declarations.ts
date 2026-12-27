import type { LocalBatch, Route, Sending, TokenCounter } from '@zukhruf/batch';
import type { DecisionRule } from '@zukhruf/evals';
import type {
  AllPairsDesign,
  ManyToOneDesign,
  Measure,
} from '@zukhruf/evals/ranking';
import type { QueryType, Retriever } from '@zukhruf/retrieval';

import type { Judge } from '@capricious/assessor';
import type { PairSlice, Topics } from '@capricious/collections';

import type { CollectionLoader } from './collection-loader.ts';
import type { Splits } from './splits.ts';

// A system gets the collection's topics, its corpus and its queries, and no
// grade: of a graded collection too, no qrels are on them. What the retriever
// holds (an index) goes on scope, which the runner disposes after the run.
// The snapshot names the collection's files, so a system that keeps its index
// between runs keeps one for each snapshot. The run reads only the order of
// its answer, best first, so a scored answer fits and its scores are not read.
// Q is the collection's query: a string, or the host's record that its
// layout's RowFormat reads, which the retriever gets unchanged (ADR 0005).
// The signal aborts when the run is aborted: a system gives it to what its
// build waits for, since the run does not wait for the build after an abort
// (ADR 0004).
export type System<Q extends QueryType = string> = (
  collection: Topics<Q>,
  scope: AsyncDisposableStack,
  snapshot: string,
  signal: AbortSignal,
) => Promise<Retriever<Q>>;

// A judge that counts each request before the send: on its every route, as a
// send can fail over to any of them, or on its LocalBatch.
export type CountedJudge = Judge & {
  readonly sending:
    | (Sending & {
        readonly routes: readonly [
          Route<TokenCounter>,
          ...Route<TokenCounter>[],
        ];
      })
    | LocalBatch<TokenCounter>;
};

// A budget needs a judge that counts: the cost of an uncounted send is not
// known before it is paid, so no budget could be kept.
export type JudgeAndBudget =
  | { readonly judge: Judge; readonly budget?: never }
  | {
      readonly judge: CountedJudge;
      // US dollars: the most that one send of judge or judge-check may cost at
      // its estimate's high bound.
      readonly budget: number;
    };

export type ScoredSystems<Q extends QueryType> = {
  // Each key names a run file and its TREC tag.
  readonly systems: Readonly<Record<string, System<Q>>>;
  // Documents each system returns per query.
  readonly depth: number;
  // Each measure names itself (ir_measures' name, such as nDCG@10), and
  // that name keys its lines in a scores file and names it in a comparison.
  readonly measures: readonly Measure[];
  // Parts of each split that score scores apart, beside the whole and under the
  // same measures: they describe and decide nothing (ADR 0022).
  readonly slices?: readonly PairSlice[];
};

// An evaluation whose judge grades the holes of the pool of its runs.
export type JudgedEvaluation<Q extends QueryType = string> =
  ScoredSystems<Q> & {
    // A collection that people graded (HumanGrades), or one that no one graded
    // yet (NoGrades), pooled first and then judged: each stage asks its grades
    // part. Each of its splits is run, judged and scored apart.
    readonly collection: CollectionLoader<Q>;
    readonly pool: { readonly depth: number };
  } & JudgeAndBudget;

// An evaluation of a collection whose qrels are complete, scored on them as
// they are, as ir_measures and pytrec_eval score a run: a hole counts as not
// relevant. The pool exists only to feed a judge, so it has neither (ADR
// 0011), and a collection that no one graded has nothing to score it on.
export type UnjudgedEvaluation<Q extends QueryType = string> =
  ScoredSystems<Q> & {
    readonly collection: CollectionLoader<Q, Splits, 'HumanGrades'>;
    readonly pool?: never;
    readonly judge?: never;
    readonly budget?: never;
  };

// Its judge tells the two apart: an evaluation with a judge has a pool, and
// one without has neither.
export type Evaluation<Q extends QueryType = string> =
  JudgedEvaluation<Q> | UnjudgedEvaluation<Q>;

// The most wrong answers that a judge passes with, of the pairs of one known
// grade. of is declared, so a dataset that gains or loses pairs cannot loosen
// the mark in silence: the check refuses a number that the data does not hold.
export type AtMost = { readonly atMost: number; readonly of: number };

// A false positive is a pair of the known grade 0 that the judge found
// relevant, a false negative one of the known grade 1 that it did not. A mark
// names one of the two or both.
export type PassMark =
  | { readonly falsePositives: AtMost; readonly falseNegatives?: AtMost }
  | { readonly falsePositives?: AtMost; readonly falseNegatives: AtMost };

// A split of known answers that a check asks its judge for. One with no pass
// is reported and decides nothing.
export type CheckPart = {
  readonly collection: CollectionLoader<QueryType, Splits, 'HumanGrades'>;
  readonly split: string;
  readonly pass?: PassMark;
};

// The test of a judge: it passes when each part with a mark passes. No
// Evaluation, as it runs no system and makes no score.
export type Check = JudgeAndBudget & {
  readonly parts: readonly [CheckPart, ...CheckPart[]];
};

// What a comparison reads of its evaluation, whatever the evaluation's query:
// the names of its systems, of its measures and of its collection's splits.
// A System<Q> takes Topics<Q> and answers Q, so no one Evaluation<Q> holds
// every other; a System<never> is one that any System<Q> is.
export type ComparedEvaluation = Pick<Evaluation, 'measures'> & {
  readonly systems: Readonly<Record<string, System<never>>>;
  readonly collection: { readonly splits: Splits };
};

export type SystemNameOf<E extends ComparedEvaluation> = keyof E['systems'] &
  string;
export type MeasureNameOf<E extends ComparedEvaluation> =
  E['measures'][number]['name'];
export type SplitNameOf<E extends ComparedEvaluation> =
  E['collection']['splits'][number];

// The split of the evaluation's collection whose scores a comparison
// compares (ADR 0006): needed when the collection declares more than one, and
// its only split when it declares one. A collection whose splits are not
// literal, such as a loaded one, takes any name, which the loader checks.
export type ComparisonSplit<E extends ComparedEvaluation> =
  string extends SplitNameOf<E>
    ? { readonly split?: string }
    : E['collection']['splits'] extends readonly [string]
      ? { readonly split?: SplitNameOf<E> }
      : { readonly split: SplitNameOf<E> };

// A system as it runs now, by its name, or its run file as the root's git
// holds it at a fixed revision (a commit sha or a tag), scored with today's
// judgments and measures. Its label is <system>@<at>. A revision that moves
// with each commit (HEAD, a branch) is refused: capricious diff compares with
// one, outside the lock (#8777).
export type SystemRef<System extends string = string> =
  System | { readonly system: System; readonly at: string };

export type ManyToOne<E extends ComparedEvaluation = Evaluation<QueryType>> =
  Omit<ManyToOneDesign<string, MeasureNameOf<E>>, 'baseline' | 'changes'> & {
    readonly baseline: SystemRef<SystemNameOf<E>>;
    readonly changes: readonly [
      SystemRef<SystemNameOf<E>>,
      ...SystemRef<SystemNameOf<E>>[],
    ];
  };

export type AllPairs<E extends ComparedEvaluation = Evaluation<QueryType>> =
  Omit<AllPairsDesign<string, MeasureNameOf<E>>, 'systems'> & {
    readonly systems: readonly [
      SystemRef<SystemNameOf<E>>,
      SystemRef<SystemNameOf<E>>,
      ...SystemRef<SystemNameOf<E>>[],
    ];
  };

// No alpha (evals' ALPHA, 0.05) and no correction: the design decides the
// procedure.
export type Comparison<E extends ComparedEvaluation = Evaluation<QueryType>> = {
  readonly evaluation: E;
  readonly design: ManyToOne<E> | AllPairs<E>;
  readonly test: { readonly resamples: number; readonly seed: number };
} & ComparisonSplit<E>;

// The baseline and the change it confirms, two systems of the evaluation: a
// change that is the baseline is no change. The change is set once it is
// picked on the selection split; until then no held-out stage runs (ADR
// 0007). Of an evaluation whose systems are not literal, any two names, which
// the loader checks.
export type ConfirmedSystems<E extends ComparedEvaluation> =
  string extends SystemNameOf<E>
    ? { readonly baseline: string; readonly change?: string }
    : {
        [Baseline in SystemNameOf<E>]: {
          readonly baseline: Baseline;
          readonly change?: Exclude<SystemNameOf<E>, Baseline>;
        };
      }[SystemNameOf<E>];

// The held-out splits, one or more, and the rule stated before any of them is
// scored: evals' DecisionRule, whose type refuses a rule with no success
// measure and no guardrail. lost names the keys of the records whose loss the
// decision accepts: each one is cut everywhere and no declared split has its
// data, so nothing says which queries it spent.
export type DeclaredConfirmation<
  E extends ComparedEvaluation,
  HeldOut extends string,
> = {
  readonly splits: readonly [HeldOut, ...HeldOut[]];
  readonly rule: DecisionRule<MeasureNameOf<E>>;
  readonly lost?: readonly [string, ...string[]];
} & ConfirmedSystems<E>;

// The selection split is any split of the collection, and the held-out splits
// are the others: a split that a change is picked on confirms nothing. A
// collection of one split holds none out, so it has no decision.
export type DecisionSplits<E extends ComparedEvaluation> =
  string extends SplitNameOf<E>
    ? {
        readonly selection: string;
        readonly confirm: DeclaredConfirmation<E, string>;
      }
    : {
        [Selection in SplitNameOf<E>]: {
          readonly selection: Selection;
          readonly confirm: DeclaredConfirmation<
            E,
            Exclude<SplitNameOf<E>, Selection>
          >;
        };
      }[SplitNameOf<E>];

// A confirmatory comparison declared before its held-out scores exist: the
// systems are explored and the change is picked on the selection split, then
// the change is confirmed against the baseline once on each held-out split,
// under the rule (ADR 0007). The test's resamples and seed are evals'
// DeclaredDecision's.
export type Decision<E extends ComparedEvaluation = Evaluation<QueryType>> = {
  readonly evaluation: E;
  readonly test: { readonly resamples: number; readonly seed: number };
} & DecisionSplits<E>;
