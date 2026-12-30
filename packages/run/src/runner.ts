import { GatewayError, GatewayResponseError } from '@ai-sdk/gateway';
import { Backoff, type Clock, delay } from '@zukhruf/async';
import { Run, type ScoredDocument } from '@zukhruf/evals/ranking';
import {
  type Filter,
  type QueryType,
  type RetrievalResult,
  type Retriever,
  isUnavailableError,
} from '@zukhruf/retrieval';
import { APICallError, RetryError } from 'ai';

import type { Topics } from '@capricious/collections';

import { OwnDocumentError, RunError } from './errors.ts';

// One query's answer reduced to what a run keeps: a failure, or each
// document's id and score, and how many times the query was asked again. It
// is plain data, so a worker thread can send it (ADR 0004). `ownDocument`
// marks the failure of an answer that holds the query's own document
// (ADR 0016).
export type Outcome = {
  readonly query: string;
  readonly latencyMs: number;
  readonly retries: number;
} & (
  | { readonly failure: string }
  | { readonly failure: string; readonly ownDocument: true }
  | { readonly documents: readonly ScoredDocument[] }
);

// A system's run and how long it took: the ms of each query's retrieve, by
// query id, a query with no document included, and the wall ms of all of them
// at the runner's concurrency, as ann-benchmarks keeps the time of each query
// beside its results and VectorDBBench the wall time of the search. The times
// stay out of the Run: a TREC run file has no column for them.
export type TimedRun = {
  readonly run: Run;
  readonly wallMs: number;
  readonly latencyMs: ReadonlyMap<string, number>;
};

// A query is asked again at most this many times after a transient failure,
// on top of the AI SDK's own retries of each model call (ADR 0008).
const RETRIES = 2;

// Longer than the AI SDK's 2 s and 4 s, which it has already waited; 60 s is
// promptfoo's cap. Full jitter spreads the retries of queries that failed
// together (ADR 0008).
const backoff = new Backoff({
  initial: 10_000,
  multiplier: 2,
  max: 60_000,
  jitter: { kind: 'full' },
});

// Answers one query of a system and assembles a system's run from the
// outcomes of its queries; an Answering asks the queries with it. A query
// that fails transiently is asked again after a wait on the clock (ADR 0008).
// Failed queries, and queries answered with a source the corpus does not
// hold, end up in one error of the system: a RunError, or an OwnDocumentError
// when a query is answered with its own document under ignoreIdenticalIds. Any
// other thrown error rejects the query. An abort of the signal gives the
// retrieval and the wait the abort, and rejects with the signal's reason.
export class Runner {
  // The documents a run keeps of each query's answer.
  readonly depth: number;
  // The retrievals in flight at once, of one system or of one worker.
  readonly concurrency: number;
  readonly #clock: Clock;

  constructor({
    depth,
    concurrency,
    clock,
  }: {
    readonly depth: number;
    readonly concurrency: number;
    readonly clock: Clock;
  }) {
    this.depth = depth;
    this.concurrency = concurrency;
    this.#clock = clock;
  }

  // One query's outcome, of its id and its query, which the retriever gets as
  // it is. A transient failure asks the query again, at most RETRIES times
  // (ADR 0008): an answer with failures or a thrown error that transient()
  // names. Only the last retrieve is the system's query time; the waits and
  // what follows are the runner's.
  async answer<Q extends QueryType>(
    topics: Topics<Q>,
    retriever: Retriever<Q>,
    [query, topic]: readonly [string, Q],
    { signal }: { readonly signal?: AbortSignal } = {},
  ): Promise<Outcome> {
    for (let retries = 0; ; retries++) {
      try {
        const asked = performance.now();
        const answer = await retriever.retrieve(topic, {
          topK: this.depth,
          signal,
          ...(topics.ignoreIdenticalIds && { filter: otherThan(query) }),
        });
        const latencyMs = performance.now() - asked;
        if (answer.failures.size === 0 || retries === RETRIES)
          return reduce(topics, answer, { query, latencyMs, retries });
      } catch (error) {
        if (
          retries === RETRIES ||
          signal?.aborted ||
          !transient(error, retriever)
        )
          throw error;
      }
      await delay(backoff.duration(retries), { clock: this.#clock, signal });
    }
  }

  // A system's run from the outcomes of its queries, in the order of the
  // topics' queries; failed queries end in a RunError or an OwnDocumentError of
  // that system.
  assemble(
    name: string,
    outcomes: readonly Outcome[],
    wallMs: number,
  ): TimedRun {
    const results = new Map<string, readonly ScoredDocument[]>();
    const failed = new Map<string, string>();
    for (const outcome of outcomes) {
      if ('failure' in outcome) {
        failed.set(outcome.query, outcome.failure);
      } else if (outcome.documents.length > 0) {
        // A run holds no query without a document, as a TREC run file
        // cannot.
        results.set(outcome.query, outcome.documents);
      }
    }
    if (failed.size > 0) {
      const failures = new Map([[name, failed]]);
      throw outcomes.some((outcome) => 'ownDocument' in outcome)
        ? new OwnDocumentError(failures)
        : new RunError(failures);
    }
    return {
      run: new Run(results, { name }),
      wallMs,
      latencyMs: new Map(
        outcomes.map(({ query, latencyMs }) => [query, latencyMs]),
      ),
    };
  }
}

// Every document but the query's own, for the retriever to leave it out before
// any cut, fusion window or rerank of its own (ADR 0016).
function otherThan(query: string): Filter {
  return { field: 'source', operator: '!=', value: query };
}

// A failure that may pass when the query is asked again: an error of a class
// that the retriever declares in `unavailable`, or a call that the AI SDK or
// its gateway calls retryable (408, 409, 429, 5xx, a dropped connection). Two
// errors only hold the failure to judge, because their own fields can call a
// bug retryable: a RetryError has the reason maxRetriesExceeded also when its
// last attempt threw a TypeError, and a GatewayResponseError is retryable also
// when its cause is a TypeError in fetch.
function transient(
  error: unknown,
  retriever: Pick<Retriever, 'unavailable'>,
): boolean {
  if (isUnavailableError(error, retriever)) return true;
  if (RetryError.isInstance(error))
    return transient(error.lastError, retriever);
  if (GatewayResponseError.isInstance(error))
    return transient(error.cause, retriever);
  return (
    (APICallError.isInstance(error) || GatewayError.isInstance(error)) &&
    error.isRetryable
  );
}

// One answer reduced to its outcome.
function reduce<Q extends QueryType>(
  topics: Topics<Q>,
  { passages, failures }: RetrievalResult,
  timed: {
    readonly query: string;
    readonly latencyMs: number;
    readonly retries: number;
  },
): Outcome {
  if (failures.size > 0) {
    return {
      ...timed,
      failure: [...failures]
        .map(([failure, { message }]) => `${failure}: ${message}`)
        .join('\n'),
    };
  }
  // The call's filter leaves this document out, so the system did not give the
  // filter to each of its retrievers: asking again cannot mend it.
  if (
    topics.ignoreIdenticalIds &&
    passages.some(({ passage }) => passage.source === timed.query)
  ) {
    return {
      ...timed,
      ownDocument: true,
      failure: `the answer holds the query's own document "${timed.query}", which the filter of the retrieve options leaves out: give the filter to each retriever, or leave the document out before any cut, fusion or rerank`,
    };
  }
  // A run line names a document: a passage's source. A source the corpus
  // does not hold matches no judgment and would score 0 with no error. It is
  // the system's declaration, so asking again cannot mend it.
  const foreign = passages
    .map(({ passage }) => passage.source)
    .filter((source) => !topics.corpus.has(source));
  const [firstForeign] = foreign;
  if (firstForeign !== undefined) {
    return {
      ...timed,
      failure: `${foreign.length} of ${passages.length} passages come from documents the corpus does not hold, the first "${firstForeign}": a run ranks documents of the corpus, so give each passage the id of its document as its source`,
    };
  }
  // Each document takes the place of its best passage, the first of its
  // source in the answer (MaxP), the standard way to rank passages against
  // document qrels.
  const sources = new Set(passages.map(({ passage }) => passage.source));
  // The answer's order is the run's only truth (@zukhruf/retrieval: a list
  // is best first). trec_eval orders by score, ties by docno, so the score
  // of the document in place i of n is n - i, and no passage score is read.
  return {
    ...timed,
    documents: [...sources].map((id, place) => ({
      id,
      score: sources.size - place,
    })),
  };
}
