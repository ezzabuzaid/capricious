import { ErrorScope } from '@zukhruf/errors';
import plur from 'plur';

const errors = new ErrorScope('@capricious/declarations');

export class DeclarationError extends Error {
  override readonly name = 'DeclarationError';
  static {
    errors.brandOperational(this, 'DeclarationError');
  }
  readonly file: string;
  readonly problems: readonly string[];

  constructor(
    file: string,
    problems: readonly string[],
    options?: { readonly cause: unknown },
  ) {
    super(
      `${file} has ${problems.length} ${plur('problem', problems.length)}:\n- ${problems.join('\n- ')}`,
      options,
    );
    this.file = file;
    this.problems = problems;
  }
}

export class UnknownEvaluationError extends Error {
  override readonly name = 'UnknownEvaluationError';
  static {
    errors.brandOperational(this, 'UnknownEvaluationError');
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
    errors.brandOperational(this, 'UnknownComparisonError');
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
    errors.brandOperational(this, 'UnknownDecisionError');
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
    errors.brandOperational(this, 'UnknownCheckError');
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
    errors.brandOperational(this, 'UnknownSplitError');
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

// A GIT_DIR that names another repository than the root's folder is in: the
// revisions that its user means can be there, where the loader does not look.
export class OtherRepositoryError extends Error {
  override readonly name = 'OtherRepositoryError';
  static {
    errors.brandOperational(this, 'OtherRepositoryError');
  }

  constructor(found: string | undefined, named: string) {
    super(
      `capricious reads the repository that the root's folder is in, which is ${found ?? 'none'}, and GIT_DIR names the repository ${named}: unset GIT_DIR, or keep the root in the repository that holds its records`,
    );
  }
}

// A GIT_DIR that leads to no repository, as on a disk that is not mounted: the
// revisions that its user means can be there. A relative one counts from the
// folder of the process, not from the root.
export class MissingRepositoryError extends Error {
  override readonly name = 'MissingRepositoryError';
  static {
    errors.brandOperational(this, 'MissingRepositoryError');
  }

  constructor(gitDir: string, folder: string) {
    super(
      `GIT_DIR is "${gitDir}", which leads to no repository from the folder ${folder}: unset GIT_DIR, or set it to the repository that the root's folder is in`,
    );
  }
}

// A test collection that CollectionLoader refuses, with each problem it
// found: a missing file, a refusal of a file or of the collection by
// @zukhruf/evals, a grade off the scale of its HumanGrades.
export class TestCollectionError extends Error {
  override readonly name = 'TestCollectionError';
  static {
    errors.brandOperational(this, 'TestCollectionError');
  }
  readonly problems: readonly string[];

  constructor(
    location: string,
    problems: readonly string[],
    options?: ErrorOptions,
  ) {
    super(
      `The test collection in ${location} has ${problems.length} ${plur('problem', problems.length)}:\n- ${problems.join('\n- ')}`,
      options,
    );
    this.problems = problems;
  }
}
