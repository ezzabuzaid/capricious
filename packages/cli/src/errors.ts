export class DeclarationError extends Error {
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
    this.name = 'DeclarationError';
    this.file = file;
    this.problems = problems;
  }
}

export class UnknownEvaluationError extends Error {
  readonly evaluation: string;
  readonly known: readonly string[];

  constructor(folder: string, evaluation: string, known: readonly string[]) {
    super(
      `${folder} has no evaluation "${evaluation}"; it has: ${known.length === 0 ? 'none' : known.join(', ')}`,
    );
    this.name = 'UnknownEvaluationError';
    this.evaluation = evaluation;
    this.known = known;
  }
}

export class UnknownComparisonError extends Error {
  readonly comparison: string;
  readonly known: readonly string[];

  constructor(folder: string, comparison: string, known: readonly string[]) {
    super(
      `${folder} has no comparison "${comparison}"; it has: ${known.length === 0 ? 'none' : known.join(', ')}`,
    );
    this.name = 'UnknownComparisonError';
    this.comparison = comparison;
    this.known = known;
  }
}

export class UnknownNameError extends Error {
  readonly declaration: string;
  readonly known: readonly string[];

  constructor(srcDir: string, name: string, known: readonly string[]) {
    super(
      `${srcDir} has no evaluation and no comparison "${name}"; it has: ${known.length === 0 ? 'none' : known.join(', ')}`,
    );
    this.name = 'UnknownNameError';
    this.declaration = name;
    this.known = known;
  }
}

// A split that the collection does not declare, or none of a collection that
// declares more than one.
export class UnknownSplitError extends Error {
  readonly split: string | undefined;
  readonly known: readonly string[];

  constructor(split: string | undefined, known: readonly string[]) {
    super(
      split === undefined
        ? `no split is named, and the collection has ${known.length}: ${known.join(', ')}`
        : `the collection has no split "${split}"; it has: ${known.join(', ')}`,
    );
    this.name = 'UnknownSplitError';
    this.split = split;
    this.known = known;
  }
}

// A test collection that CollectionLoader or TopicsLoader refuses, with each
// problem it found: a missing file, a refusal of a file or of the collection
// by @zukhruf/evals, a grade off the scale.
export class TestCollectionError extends Error {
  readonly problems: readonly string[];

  constructor(
    location: string,
    problems: readonly string[],
    options?: ErrorOptions,
  ) {
    super(
      `The test collection in ${location} has ${problems.length} problems:\n- ${problems.join('\n- ')}`,
      options,
    );
    this.name = 'TestCollectionError';
    this.problems = problems;
  }
}

// An evaluation of a collection that no one graded, whose judge has graded
// none of its pairs yet: trec_eval and BEIR score only the queries that the
// qrels judge, and there is none.
export class UngradedTopicsError extends Error {
  readonly evaluation: string;

  constructor(folder: string, evaluation: string) {
    super(
      `${folder} holds no grade, and the collection of ${evaluation} has no human grade: a score needs one graded query or more; capricious judge ${evaluation} grades the pool`,
    );
    this.name = 'UngradedTopicsError';
    this.evaluation = evaluation;
  }
}

// The agreement of a judge that no judge-check ran for yet: the check's
// folder, which judge-check makes before it grades, does not exist.
export class NoJudgeCheckError extends Error {
  readonly evaluation: string;

  constructor(folder: string, evaluation: string) {
    super(
      `no judge-check yet, ${folder} does not exist: run capricious judge-check ${evaluation}`,
    );
    this.name = 'NoJudgeCheckError';
    this.evaluation = evaluation;
  }
}

// A run file that TrecRun refuses: the refusal names the line, this
// error names the file, by the path the CLI shows or as <revision>:<path> for
// a past operand's file.
export class RunFileError extends Error {
  readonly file: string;

  constructor(
    file: string,
    options: { readonly cause: RangeError | SyntaxError },
  ) {
    super(`${file}: ${options.cause.message}`, options);
    this.name = 'RunFileError';
    this.file = file;
  }
}

// A past operand whose revision has no run file of its system.
export type UnresolvedOperand = {
  readonly label: string;
  readonly at: string;
  readonly path: string;
};

// The error of a comparison's stages when the revision of a past operand
// lacks its run file. Only those stages fail: a revision that gains the file
// resolves them at the next call.
export class UnresolvedOperandError extends Error {
  readonly file: string;
  readonly operands: readonly [UnresolvedOperand, ...UnresolvedOperand[]];

  constructor(
    file: string,
    operands: readonly [UnresolvedOperand, ...UnresolvedOperand[]],
  ) {
    super(
      `${file}: ${operands.map(({ at, path }) => `the revision ${at} has no ${path}`).join('; ')}`,
    );
    this.name = 'UnresolvedOperandError';
    this.file = file;
    this.operands = operands;
  }
}

// Runs with no speed record, which report reads (ADR 0003): a run file made
// before runs wrote one, or a past revision that did not commit it. Each
// entry names the file, or the revision and the path.
export class MissingSpeedRecordError extends Error {
  readonly missing: readonly [string, ...string[]];

  constructor(missing: readonly [string, ...string[]], evaluation: string) {
    super(
      `${missing.join('; ')}: report reads the speed record of each run, which capricious run ${evaluation} writes beside its run file; a past revision needs it committed with its run file`,
    );
    this.name = 'MissingSpeedRecordError';
    this.missing = missing;
  }
}

// US dollars as every line of the bin prints them.
export function usd(amount: number): string {
  return `$${amount.toFixed(4)}`;
}

// A judge or judge-check batch whose estimate's high cost is above the
// evaluation's budget: nothing is sent.
export class OverBudgetError extends Error {
  readonly file: string;
  readonly budget: number;

  constructor(
    file: string,
    budget: number,
    estimate: {
      readonly pairs: number;
      readonly inputTokens: number;
      readonly maxOutputTokens: number;
      readonly low: number;
      readonly high: number;
    },
  ) {
    super(
      `${estimate.pairs} pairs of ${estimate.inputTokens} input tokens and at most ${estimate.maxOutputTokens} output tokens cost ${usd(estimate.low)} to ${usd(estimate.high)}, above the budget of ${usd(budget)} that ${file} declares; nothing was sent`,
    );
    this.name = 'OverBudgetError';
    this.file = file;
    this.budget = budget;
  }
}

// A name that `repro` gets and that no stage of the root has.
export class UnknownStageError extends Error {
  readonly stage: string;

  constructor(stage: string) {
    super(`no stage is named "${stage}"; capricious plan prints every stage`);
    this.name = 'UnknownStageError';
    this.stage = stage;
  }
}

// A judge or judge-check stage that `repro` gets: it sends a paid batch, so
// only its own command runs it.
export class PaidStageError extends Error {
  readonly stage: string;

  constructor(
    stage: string,
    {
      command,
      evaluation,
    }: {
      readonly command: string;
      readonly evaluation: string;
    },
  ) {
    super(
      `${stage} sends a paid batch, which repro never does; run capricious ${command} ${evaluation}`,
    );
    this.name = 'PaidStageError';
    this.stage = stage;
  }
}
