import { ErrorScope } from '@zukhruf/errors';

const errors = new ErrorScope('@capricious/declarations');

export class DeclarationError extends Error {
  override readonly name = 'DeclarationError';
  static {
    errors.brand(this, 'DeclarationError');
  }
  readonly file: string;
  readonly problems: readonly string[];

  constructor(
    file: string,
    problems: readonly string[],
    options?: { readonly cause: unknown },
  ) {
    super(
      `${file} has ${problems.length} ${problems.length === 1 ? 'problem' : 'problems'}:\n- ${problems.join('\n- ')}`,
      options,
    );
    this.file = file;
    this.problems = problems;
  }
}

export class UnknownEvaluationError extends Error {
  override readonly name = 'UnknownEvaluationError';
  static {
    errors.brand(this, 'UnknownEvaluationError');
  }
  readonly evaluation: string;
  readonly known: readonly string[];

  constructor(folder: string, evaluation: string, known: readonly string[]) {
    super(
      `${folder} has no evaluation "${evaluation}"; it has: ${known.length === 0 ? 'none' : known.join(', ')}`,
    );
    this.evaluation = evaluation;
    this.known = known;
  }
}

export class UnknownComparisonError extends Error {
  override readonly name = 'UnknownComparisonError';
  static {
    errors.brand(this, 'UnknownComparisonError');
  }
  readonly comparison: string;
  readonly known: readonly string[];

  constructor(folder: string, comparison: string, known: readonly string[]) {
    super(
      `${folder} has no comparison "${comparison}"; it has: ${known.length === 0 ? 'none' : known.join(', ')}`,
    );
    this.comparison = comparison;
    this.known = known;
  }
}

export class UnknownDecisionError extends Error {
  override readonly name = 'UnknownDecisionError';
  static {
    errors.brand(this, 'UnknownDecisionError');
  }
  readonly decision: string;
  readonly known: readonly string[];

  constructor(folder: string, decision: string, known: readonly string[]) {
    super(
      `${folder} has no decision "${decision}"; it has: ${known.length === 0 ? 'none' : known.join(', ')}`,
    );
    this.decision = decision;
    this.known = known;
  }
}

export class UnknownCheckError extends Error {
  override readonly name = 'UnknownCheckError';
  static {
    errors.brand(this, 'UnknownCheckError');
  }
  readonly check: string;
  readonly known: readonly string[];

  constructor(folder: string, check: string, known: readonly string[]) {
    super(
      `${folder} has no check "${check}"; it has: ${known.length === 0 ? 'none' : known.join(', ')}`,
    );
    this.check = check;
    this.known = known;
  }
}

// A split that the collection does not declare, or none of a collection that
// declares more than one.
export class UnknownSplitError extends Error {
  override readonly name = 'UnknownSplitError';
  static {
    errors.brand(this, 'UnknownSplitError');
  }
  readonly split: string | undefined;
  readonly known: readonly string[];

  constructor(split: string | undefined, known: readonly string[]) {
    super(
      split === undefined
        ? `no split is named, and the collection has ${known.length}: ${known.join(', ')}`
        : `the collection has no split "${split}"; it has: ${known.join(', ')}`,
    );
    this.split = split;
    this.known = known;
  }
}

// A test collection that CollectionLoader refuses, with each problem it
// found: a missing file, a refusal of a file or of the collection by
// @zukhruf/evals, a grade off the scale of its HumanGrades.
export class TestCollectionError extends Error {
  override readonly name = 'TestCollectionError';
  static {
    errors.brand(this, 'TestCollectionError');
  }
  readonly problems: readonly string[];

  constructor(
    location: string,
    problems: readonly string[],
    options?: ErrorOptions,
  ) {
    super(
      `The test collection in ${location} has ${problems.length} ${problems.length === 1 ? 'problem' : 'problems'}:\n- ${problems.join('\n- ')}`,
      options,
    );
    this.problems = problems;
  }
}
