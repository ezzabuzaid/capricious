import type { ModelCall } from '@zukhruf/evals';
import type { Topics } from '@zukhruf/evals/ranking';
import type {
  Passage,
  QueryType,
  RankedPassage,
  Retriever,
} from '@zukhruf/retrieval';

import type { Outcome } from './runner.ts';
import type { Built } from './speed-record.ts';

// Builds a system on the scope its resources are disposed with. It is the
// system's factory, so its time is the system's index time (MTEB's
// index(corpus)) and its model calls are the build's (#7989, #8119).
export type BuildSystem<Q extends QueryType> = (
  scope: AsyncDisposableStack,
) => Promise<Retriever<Q, Passage, RankedPassage<Passage>>>;

// What a process of a run is before its first query: the build of its
// system, its workers and the retrievals in flight on each.
export type Process = {
  readonly build: Built;
  readonly workers: number;
  readonly concurrency: number;
};

// What a run tells as it answers, each awaited before the run goes on: the
// process once its system is built, before the first query, and each query's
// outcome with the model calls its answer made and the ms from the first
// query to its end. A rejection stops the run.
export interface Progress {
  began(process: Process): Promise<void>;
  answered(
    outcome: Outcome,
    calls: readonly ModelCall[],
    wallMs: number,
  ): Promise<void>;
}

// Where a system answers its queries (ADR 0004): it builds the system, asks
// each query of the topics and gives their outcomes in the order of the
// topics' queries. A failed query is an outcome; Runner's assemble turns the
// outcomes into a run, or a RunError. An abort of the signal starts no
// further query and rejects with the signal's reason once the queries in
// flight have settled; the system's scope is disposed of either way.
export interface Answering<Q extends QueryType> {
  answer(
    topics: Topics<Q>,
    options?: {
      readonly signal?: AbortSignal;
      readonly progress?: Progress;
    },
  ): Promise<readonly Outcome[]>;
}
