import { type ErrorReport, ErrorScope } from '@zukhruf/errors';
import plur from 'plur';

const errors = new ErrorScope('@capricious/run');

// The most failed queries of one system that a message lists, as Biome, the Go
// compiler and clang print 20 errors and stop.
const listed = 20;

// A run with failed queries, none of them answered with its own document.
export class RunError extends Error {
  override readonly name = 'RunError';
  static {
    errors.brandOperational(this, 'RunError');
  }
  // system → query → what went wrong
  readonly failures: ReadonlyMap<string, ReadonlyMap<string, string>>;
  // How many of the failed queries the message leaves out.
  readonly unlisted: number;

  constructor(failures: ReadonlyMap<string, ReadonlyMap<string, string>>) {
    const failed = new FailedQueries(failures);
    super(failed.toString());
    this.failures = failures;
    this.unlisted = failed.unlisted;
  }
}

// A run whose system answered at least one query with the query's own
// document, though ignoreIdenticalIds leaves it out (ADR 0016). `failures`
// also holds the queries that failed for another reason.
export class OwnDocumentError extends Error {
  override readonly name = 'OwnDocumentError';
  static {
    errors.brandOperational(this, 'OwnDocumentError');
  }
  // system → query → what went wrong
  readonly failures: ReadonlyMap<string, ReadonlyMap<string, string>>;
  // As of a RunError.
  readonly unlisted: number;

  constructor(failures: ReadonlyMap<string, ReadonlyMap<string, string>>) {
    const failed = new FailedQueries(failures);
    super(failed.toString());
    this.failures = failures;
    this.unlisted = failed.unlisted;
  }
}

// A system that cannot run, for a reason that a person can fix: a model call
// that failed, no key, no file. It relays the sentence that the class of that
// error wrote and cannot hold the error itself, which can carry the request.
// Its message is the same from a worker thread.
export class SystemFailedError extends Error {
  override readonly name = 'SystemFailedError';
  static {
    errors.brandOperational(this, 'SystemFailedError');
  }

  constructor(reported: Extract<ErrorReport, { kind: 'operational' }>) {
    super(reported.message);
  }
}

// The failed queries of a run, as the message of its error tells them.
class FailedQueries {
  readonly #failures: ReadonlyMap<string, ReadonlyMap<string, string>>;

  constructor(failures: ReadonlyMap<string, ReadonlyMap<string, string>>) {
    this.#failures = failures;
  }

  get unlisted(): number {
    return this.#failures
      .values()
      .reduce((sum, { size }) => sum + Math.max(0, size - listed), 0);
  }

  toString(): string {
    return [...this.#failures]
      .flatMap(([system, queries]) => [
        `${system} failed on ${queries.size} ${plur('query', queries.size)}:`,
        ...queries
          .entries()
          .take(listed)
          .map(([query, reason]) => `- ${query}: ${reason}`),
        ...(queries.size > listed
          ? [`... and ${queries.size - listed} more`]
          : []),
      ])
      .join('\n');
  }
}
