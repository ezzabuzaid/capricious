import type { ModelCall } from '@zukhruf/evals';
import type { QueryType, Retriever } from '@zukhruf/retrieval';

import type { Topics } from '@capricious/collections';

import type { Outcome } from './runner.ts';
import type { Built } from './speed-record.ts';

// Builds a system on the scope its resources are disposed with. It is the
// system's factory, so its time is the system's index time (MTEB's
// index(corpus)) and its model calls are the build's (#7989, #8119). The
// signal aborts when the run is aborted, and not when it ends well. The run
// does not wait for a build that goes on after the abort; what that build put
// on the scope is disposed of once it settles (ADR 0004).
export type BuildSystem<Q extends QueryType> = (
  scope: AsyncDisposableStack,
  signal: AbortSignal,
) => Promise<Retriever<Q>>;

// What a process of a run is before its first query: the build of its
// system, its workers and the retrievals in flight on each.
export type Process = {
  readonly build: Built;
  readonly workers: number;
  readonly concurrency: number;
};

// What a run tells as it answers. The run awaits `began` before it asks its
// first query, and calls no `answered` when `began` rejects. A slot, one of
// the workers x concurrency retrievals in flight, awaits `answered` before it
// takes its next query. So a progress that settles once it has kept the
// answer has at most one answer of each slot not kept yet, however fast the
// queries are. The calls of different slots overlap: they come in the order
// in which the queries end, not the order of the topics, and one can come
// before the one before it has settled. Each query is told at most once. An
// answer in flight when the run stops is told too. A rejection stops the run.
export interface Progress {
  // Once the system is built on every worker.
  began(process: Process): Promise<void>;
  // The outcome, its model calls, and the ms from the first query to the end
  // of the answer, taken before the call.
  answered(
    outcome: Outcome,
    calls: readonly ModelCall[],
    wallMs: number,
  ): Promise<void>;
}

// Where a system answers its queries (ADR 0004): it builds the system, asks
// each query of the topics and gives their outcomes in the order of the
// topics' queries. A failed query is an outcome; Runner's assemble turns the
// outcomes into a run, or throws a RunError or an OwnDocumentError. An abort of
// the signal rejects with the signal's reason: at once while a system is being
// built, else once the queries in flight have settled and the scope is disposed
// of. It starts no further query.
export interface Answering<Q extends QueryType> {
  answer(
    topics: Topics<Q>,
    options: {
      readonly signal: AbortSignal;
      readonly progress?: Progress;
    },
  ): Promise<readonly Outcome[]>;
}
