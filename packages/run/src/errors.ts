import { ErrorScope } from '@zukhruf/errors';
import plur from 'plur';

const errors = new ErrorScope('@capricious/run');

// A run with failed queries, none of them answered with its own document.
export class RunError extends Error {
  override readonly name = 'RunError';
  static {
    errors.brandOperational(this, 'RunError');
  }
  // system → query → what went wrong
  readonly failures: ReadonlyMap<string, ReadonlyMap<string, string>>;

  constructor(failures: ReadonlyMap<string, ReadonlyMap<string, string>>) {
    super(failuresMessage(failures));
    this.failures = failures;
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

  constructor(failures: ReadonlyMap<string, ReadonlyMap<string, string>>) {
    super(failuresMessage(failures));
    this.failures = failures;
  }
}

function failuresMessage(
  failures: ReadonlyMap<string, ReadonlyMap<string, string>>,
): string {
  return [...failures]
    .map(
      ([system, queries]) =>
        `${system} failed on ${queries.size} ${plur('query', queries.size)}:\n${[...queries].map(([query, reason]) => `- ${query}: ${reason}`).join('\n')}`,
    )
    .join('\n');
}
