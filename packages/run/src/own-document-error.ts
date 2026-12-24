import { RunError } from './run-error.ts';

// A run whose system answered at least one query with the query's own
// document, though ignoreIdenticalIds leaves it out (ADR 0016). A RunError, so
// `failures` also holds the queries that failed for another reason.
export class OwnDocumentError extends RunError {
  constructor(failures: ReadonlyMap<string, ReadonlyMap<string, string>>) {
    super(failures);
    this.name = 'OwnDocumentError';
  }
}
