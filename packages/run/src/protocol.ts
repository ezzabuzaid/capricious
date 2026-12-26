// The calls between OnWorkers and each of its worker threads, over
// @zukhruf/rpc (ADR 0004): what the main thread calls and the worker serves
// (serve.ts). Both ends are the same build, so a check reads the shape of a
// value and not each of its members.
import type { ModelCall } from '@zukhruf/evals';
import { type AnswerChecks, ErrorCodec, type ParamChecks } from '@zukhruf/rpc';

import { SystemFailedError } from './errors.ts';
import type { Outcome } from './runner.ts';

// The envelope of the calls on the worker's port, which a system may use too.
export const tag = '@capricious/run';

// Rebuilds an error that a system throws. The codec knows a DOMException and
// each native class but the two that hold other errors, so these are listed:
// report of @zukhruf/errors finds the errors they hold by the class. A
// SystemFailedError keeps its class, which marks it as one that a person can
// fix. An error of any other class arrives as a ServerError with its name,
// message, code and the fields that clone.
export const errors = new ErrorCodec([
  AggregateError,
  SuppressedError,
  SystemFailedError,
]);

export type WorkerBuild = {
  readonly buildMs: number;
  readonly buildCalls: readonly ModelCall[];
};

export type WorkerAnswer = {
  readonly outcome: Outcome;
  readonly calls: readonly ModelCall[];
};

// The main thread calls a method that gives a promise, and only notifies the
// worker of one that returns void.
export interface WorkerMethods {
  // Settles once the worker's system is built.
  build(): Promise<WorkerBuild>;
  // A query goes by its id: the worker reads the query from its own topics.
  answer(query: string): Promise<WorkerAnswer>;
  // Aborts the signal of the build and of the retrievals in flight; their
  // calls still settle.
  abort(): void;
  // Disposes the system, once its build has settled, and lets the worker exit:
  // no call comes after it.
  close(): void;
}

const none = (params: readonly unknown[]): params is [] => params.length === 0;

export const params: Required<ParamChecks<WorkerMethods>> = {
  build: none,
  answer: (params): params is [string] =>
    params.length === 1 && typeof params[0] === 'string',
  abort: none,
  close: none,
};

export const answers: AnswerChecks<WorkerMethods> = {
  build: (answer): answer is WorkerBuild =>
    isRecord(answer) &&
    typeof answer.buildMs === 'number' &&
    Array.isArray(answer.buildCalls),
  answer: (answer): answer is WorkerAnswer =>
    isRecord(answer) &&
    isOutcome(answer.outcome) &&
    Array.isArray(answer.calls),
};

function isOutcome(value: unknown): value is Outcome {
  return (
    isRecord(value) &&
    typeof value.query === 'string' &&
    typeof value.latencyMs === 'number' &&
    typeof value.retries === 'number' &&
    (typeof value.failure === 'string' || Array.isArray(value.documents))
  );
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null;
}
