import type { BatchProgress, RequestCounts, Route } from '@zukhruf/batch';
import type { RunEvaluation } from '@zukhruf/evals/ranking';
import type {
  KeepGoingEvent,
  PruneEvent,
  PruneStep,
} from '@zukhruf/incremental';

import type { Agreement, Judgments } from '@capricious/assessor';
import type { Pool } from '@capricious/collections';

import type { CheckResult } from './check-stage.ts';
import type { SliceAgreement, SliceScores } from './declared-slice.ts';
import type { Confirmed } from './declared.ts';
import type { Blocked } from './errors.ts';
import type { ConfirmationRecord, SlicedVerdicts } from './files.ts';
import type { JudgeEstimate } from './judge-stage.ts';

// What a judge that sends one call for each request tells while it waits: the
// first call, its counts at a steady pace, with the milliseconds since its last
// answer, and the last answer.
export type CallsProgress =
  | {
      readonly kind: 'started';
      readonly requests: number;
      readonly concurrency: number;
    }
  | {
      readonly kind: 'status';
      readonly counts: RequestCounts;
      readonly sinceProgress: number;
    }
  | { readonly kind: 'ended'; readonly counts: RequestCounts };

// Data only: the engine prints nothing, and a host renders each event. Every
// path is absolute.
export type StagesEvent =
  | KeepGoingEvent
  | {
      readonly type: 'resumed';
      readonly system: string;
      readonly answered: number;
      readonly queries: number;
    }
  | {
      readonly type: 'indexed';
      readonly system: string;
      readonly buildMs: number;
      readonly workers: number;
    }
  | {
      readonly type: 'run-written';
      readonly path: string;
      readonly queries: number;
    }
  | {
      readonly type: 'speed-written';
      readonly path: string;
      readonly times: number;
    }
  // Before a run stage fails on them: the reason of each failed query, by query
  // id, and how many of them the message of the stage's error leaves out.
  | {
      readonly type: 'queries-failed';
      readonly stage: string;
      readonly queries: ReadonlyMap<string, string>;
      readonly unlisted: number;
    }
  | { readonly type: 'sending'; readonly stage: 'judge'; readonly pool: Pool }
  | {
      readonly type: 'sending';
      readonly stage: 'judge-check';
      readonly pool: Pool;
      readonly toCheck: number;
    }
  | {
      readonly type: 'batch';
      readonly progress: BatchProgress;
      readonly routes: readonly Route[];
    }
  | {
      readonly type: 'calls';
      readonly model: string;
      readonly progress: CallsProgress;
    }
  | {
      readonly type: 'estimated';
      readonly estimate: Exclude<
        JudgeEstimate,
        { readonly status: 'runs-stale' | 'unreadable' }
      >;
    }
  // An earlier process of the judge stopped, and its journal holds replies.
  | {
      readonly type: 'judging-resumed';
      readonly judge: string;
      readonly answered: number;
      readonly requests: number;
    }
  // After the skip or the cutoff of a judge or judge-check stage: a batch is
  // recorded for it, which nothing reads until a change makes the stage stale.
  | {
      readonly type: 'batch-recorded';
      readonly stage: string;
      readonly records: readonly [string, ...string[]];
    }
  | { readonly type: 'nothing-to-grade' }
  | {
      readonly type: 'judgments-written';
      readonly path: string;
      readonly judgments: Judgments<number>;
      readonly grades: readonly number[];
    }
  // Before the first judge-check the agreement holds no pair, and the
  // evaluation names the command that checks.
  | {
      readonly type: 'no-judge-check';
      readonly evaluation: string;
      readonly path: string;
    }
  | {
      readonly type: 'agreement';
      readonly checks: number;
      // The pairs that people graded and a judge check sends: the agreement is
      // partial while it holds fewer.
      readonly gradedPairs: number;
      readonly agreement: Agreement;
      readonly path: string;
    }
  // After the agreement, which holds each checked pair whatever its slice.
  | {
      readonly type: 'slice-agreement';
      readonly slices: readonly SliceAgreement[];
    }
  | {
      readonly type: 'checked';
      readonly check: string;
      readonly result: CheckResult;
      readonly path: string;
    }
  | Means
  | {
      readonly type: 'scores-written';
      readonly path: string;
      readonly measures: number;
    }
  | {
      readonly type: 'coverage-written';
      readonly path: string;
      readonly measure: string;
    }
  // After the scores of the whole split. The folder holds a slice's files.
  | {
      readonly type: 'slice-scored';
      readonly scores: SliceScores;
      readonly folder: string;
    }
  | Warning
  | ({ readonly type: 'verdicts'; readonly path: string } & SlicedVerdicts)
  | { readonly type: 'report-written'; readonly path: string }
  | { readonly type: 'confirmed'; readonly confirmed: Confirmed }
  | {
      readonly type: 'record-restored' | 'record-written';
      readonly path: string;
    }
  | { readonly type: 'confirmation'; readonly record: ConfirmationRecord }
  | { readonly type: 'held'; readonly stages: readonly [string, ...string[]] }
  | { readonly type: 'blocked'; readonly blocked: Blocked };

// The means of each run, under the measures of every evaluation of it.
export type Means = {
  readonly type: 'means';
  readonly evaluations: readonly (readonly RunEvaluation[])[];
};

// Not a refusal: what was scored or filled holds a gap a person may close.
export type Warning =
  | {
      readonly type: 'unjudged';
      readonly run: string;
      readonly measure: string;
      readonly mean: number;
      readonly remedy: Remedy;
    }
  | {
      readonly type: 'pairs-outside';
      readonly file: string;
      readonly pairs: number;
      readonly first: Pair;
    }
  | {
      readonly type: 'holes-again';
      readonly file: string;
      readonly pairs: number;
      readonly first: Pair;
      readonly evaluation: string;
    };

export type Pair = { readonly query: string; readonly document: string };

// What closes the gap of unjudged pairs at a run's top: nothing, as the
// evaluation declares no judge; the judge; or the judge before a confirm,
// whose record is final.
export type Remedy = {
  readonly kind: 'no-judge' | 'judge' | 'judge-before-confirm';
  readonly evaluation: string;
};

export type SmokeEvent =
  | { readonly type: 'smoke'; readonly limit: number }
  // Before a smoke run fails on them, as queries-failed of a run stage. The
  // stage is the run stage that the smoke run samples.
  | {
      readonly type: 'smoke-queries-failed';
      readonly evaluation: string;
      readonly limit: number;
      readonly stage: string;
      readonly queries: ReadonlyMap<string, string>;
      readonly unlisted: number;
    }
  | {
      readonly type: 'smoke-answered';
      readonly split: string;
      readonly run: string;
      readonly queries: number;
      readonly depth: number;
    }
  | {
      readonly type: 'smoke-ungraded';
      readonly split: string;
      readonly queries: number;
    }
  | {
      readonly type: 'smoke-means';
      readonly split: string;
      readonly judged: number;
      readonly evaluated: readonly RunEvaluation[];
      readonly unjudged: readonly RunEvaluation[];
    }
  | Warning;

export type Decided = {
  readonly type: 'decided';
  readonly decision: 'ship' | 'dont-ship';
};

// A stage whose policy is retain is no target of the prune, so the engine's
// event of one never comes: a kept step names its files.
export type RootPruneEvent =
  | Exclude<PruneEvent, { readonly type: 'retain' }>
  | { readonly type: 'kept'; readonly step: PruneStep }
  | { readonly type: 'blocked'; readonly blocked: Blocked };

export type Emit<Event> = (event: Event) => void;
