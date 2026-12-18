import type { Route, Sending, TokenCounter } from '@zukhruf/batch';
import type { DecisionRule } from '@zukhruf/evals';
import type {
  AllPairsDesign,
  ManyToOneDesign,
  Measure,
  Topics,
} from '@zukhruf/evals/ranking';
import type {
  Passage,
  QueryType,
  RankedPassage,
  Retriever,
} from '@zukhruf/retrieval';

import type { RubricJudge, Sampling } from '@capricious/assessor';

import type { CollectionLoader } from './collection-loader.ts';
import type { Splits } from './splits.ts';

// A system gets the collection's topics, its corpus and its queries, and no
// grade: of a graded collection too, no qrels are on them. What the retriever
// holds (an index) goes on scope, which the runner disposes after the run.
// The snapshot names the collection's files, so a system that keeps its index
// between runs keeps one for each snapshot. The run reads only the order of
// its answer, best first, so a scored answer fits and its scores are not read.
// Q is the collection's query: a string, or the host's record that its
// layout's QueryFormat reads, which the retriever gets unchanged (ADR 0005).
export type System<Q extends QueryType = string> = (
  collection: Topics<Q>,
  scope: AsyncDisposableStack,
  snapshot: string,
) => Promise<Retriever<Q, Passage, RankedPassage<Passage>>>;

// The bin runs any judge's grades: a judge file's own type, such as
// RubricJudge<0 | 1 | 2 | 3> of an UmbrelaJudge, holds the judge's.
export type Judge = {
  readonly prompt: RubricJudge<number>;
  // How the batch is sent, of @zukhruf/batch: new WaitForEnd(route) on one
  // route, or new Failover([route, route, ...], stall) that sends the pairs
  // with no answer yet to the next route when an attempt stalls. Each Route
  // is a batch API with its model, its provider options and, where the
  // provider counts tokens, its counter (such as AnthropicTokenCounter of
  // @zukhruf/batch/anthropic). @zukhruf/batch prices each result for the
  // provider and the model of the route that answered it.
  readonly sending: Sending;
  // How the model draws its reply, which each grade's request holds: the
  // temperature (and seed) that the batch sends, as UMBRELA sends 0, or fixed
  // for a model that refuses a temperature, such as Claude with its thinking.
  readonly sampling: Sampling;
  // The most tokens of one reply, thinking included; without it the AI SDK
  // asks for the model's maximum, and an estimate's high cost assumes it.
  readonly maxOutputTokens?: number;
};

// A route whose provider counts each request before the send.
export type CountedRoute = Route & { readonly counter: TokenCounter };

// A judge whose every route counts: a send can fail over to any route, so
// its estimate is counted only when each route is.
export type CountedJudge = Judge & {
  readonly sending: Sending & {
    readonly routes: readonly [CountedRoute, ...CountedRoute[]];
  };
};

// A budget needs a judge that counts: an uncounted batch's cost is not known
// before it is paid, so no budget could be kept.
type Judging =
  | { readonly judge: Judge; readonly budget?: never }
  | {
      readonly judge: CountedJudge;
      // US dollars: the most that one judge or judge-check batch may cost at
      // its estimate's high bound.
      readonly budget: number;
    };

type Scored<Q extends QueryType> = {
  // Each key names a run file and its TREC tag.
  readonly systems: Readonly<Record<string, System<Q>>>;
  // Documents each system returns per query.
  readonly depth: number;
  // Each measure names itself (ir_measures' name, such as nDCG@10), and
  // that name keys its lines in a scores file and names it in a comparison.
  readonly measures: readonly Measure[];
};

// An evaluation whose judge grades the holes of the pool of its runs.
export type JudgedEvaluation<Q extends QueryType = string> = Scored<Q> & {
  // A collection that people graded (HumanGrades), or one that no one graded
  // yet (NoGrades), pooled first and then judged: each stage asks its grades
  // part. Each of its splits is run, judged and scored apart.
  readonly collection: CollectionLoader<Q>;
  readonly pool: { readonly depth: number };
} & Judging;

// An evaluation of a collection whose qrels are complete, scored on them as
// they are, as ir_measures and pytrec_eval score a run: a hole counts as not
// relevant. The pool exists only to feed a judge, so it has neither (ADR
// 0011), and a collection that no one graded has nothing to score it on.
export type UnjudgedEvaluation<Q extends QueryType = string> = Scored<Q> & {
  readonly collection: CollectionLoader<Q, Splits, 'HumanGrades'>;
  readonly pool?: never;
  readonly judge?: never;
  readonly budget?: never;
};

// Its judge tells the two apart: an evaluation with a judge has a pool, and
// one without has neither.
export type Evaluation<Q extends QueryType = string> =
  JudgedEvaluation<Q> | UnjudgedEvaluation<Q>;

// What a comparison reads of its evaluation, whatever the evaluation's query:
// the names of its systems, of its measures and of its collection's splits.
// A System<Q> takes Topics<Q> and answers Q, so no one Evaluation<Q> holds
// every other; a System<never> is one that any System<Q> is.
type Compared = Pick<Evaluation, 'measures'> & {
  readonly systems: Readonly<Record<string, System<never>>>;
  readonly collection: { readonly splits: Splits };
};

type SystemOf<E extends Compared> = keyof E['systems'] & string;
type MeasureOf<E extends Compared> = E['measures'][number]['name'];
type SplitOf<E extends Compared> = E['collection']['splits'][number];

// The split of the evaluation's collection whose scores a comparison
// compares (ADR 0006): needed when the collection declares more than one, and
// its only split when it declares one. A collection whose splits are not
// literal, such as a loaded one, takes any name, which the loader checks.
type SplitField<E extends Compared> =
  string extends SplitOf<E>
    ? { readonly split?: string }
    : E['collection']['splits'] extends readonly [string]
      ? { readonly split?: SplitOf<E> }
      : { readonly split: SplitOf<E> };

// A system as it runs now, by its name, or its run file as the root's git
// holds it at a fixed revision (a commit sha or a tag), scored with today's
// judgments and measures. Its label is <system>@<at>. A revision that moves
// with each commit (HEAD, a branch) is refused: capricious diff compares with
// one, outside the lock (#8777).
export type SystemRef<System extends string = string> =
  System | { readonly system: System; readonly at: string };

export type ManyToOne<E extends Compared = Evaluation<QueryType>> = Omit<
  ManyToOneDesign<string, MeasureOf<E>>,
  'baseline' | 'changes'
> & {
  readonly baseline: SystemRef<SystemOf<E>>;
  readonly changes: readonly [
    SystemRef<SystemOf<E>>,
    ...SystemRef<SystemOf<E>>[],
  ];
};

export type AllPairs<E extends Compared = Evaluation<QueryType>> = Omit<
  AllPairsDesign<string, MeasureOf<E>>,
  'systems'
> & {
  readonly systems: readonly [
    SystemRef<SystemOf<E>>,
    SystemRef<SystemOf<E>>,
    ...SystemRef<SystemOf<E>>[],
  ];
};

// No alpha (evals' ALPHA, 0.05) and no correction: the design decides the
// procedure.
export type Comparison<E extends Compared = Evaluation<QueryType>> = {
  readonly evaluation: E;
  readonly design: ManyToOne<E> | AllPairs<E>;
  readonly test: { readonly resamples: number; readonly seed: number };
} & SplitField<E>;

// The baseline and the change it confirms, two systems of the evaluation: a
// change that is the baseline is no change. The change is set once it is
// picked on the selection split; until then no held-out stage runs (ADR
// 0007). Of an evaluation whose systems are not literal, any two names, which
// the loader checks.
type Confirmed<E extends Compared> =
  string extends SystemOf<E>
    ? { readonly baseline: string; readonly change?: string }
    : {
        [Baseline in SystemOf<E>]: {
          readonly baseline: Baseline;
          readonly change?: Exclude<SystemOf<E>, Baseline>;
        };
      }[SystemOf<E>];

// The held-out splits, one or more, and the rule stated before any of them is
// scored: evals' DecisionRule, whose type refuses a rule with no success
// measure and no guardrail.
type Confirmation<E extends Compared, HeldOut extends string> = {
  readonly splits: readonly [HeldOut, ...HeldOut[]];
  readonly rule: DecisionRule<MeasureOf<E>>;
} & Confirmed<E>;

// The selection split is any split of the collection, and the held-out splits
// are the others: a split that a change is picked on confirms nothing. A
// collection of one split holds none out, so it has no decision.
type Selected<E extends Compared> =
  string extends SplitOf<E>
    ? {
        readonly selection: string;
        readonly confirm: Confirmation<E, string>;
      }
    : {
        [Selection in SplitOf<E>]: {
          readonly selection: Selection;
          readonly confirm: Confirmation<E, Exclude<SplitOf<E>, Selection>>;
        };
      }[SplitOf<E>];

// A confirmatory comparison declared before its held-out scores exist: the
// systems are explored and the change is picked on the selection split, then
// the change is confirmed against the baseline once on each held-out split,
// under the rule (ADR 0007). The test's resamples and seed are evals'
// DeclaredDecision's.
export type Decision<E extends Compared = Evaluation<QueryType>> = {
  readonly evaluation: E;
  readonly test: { readonly resamples: number; readonly seed: number };
} & Selected<E>;
