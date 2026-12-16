// Makes instanceof of an error class of this package recognize an error that
// another copy of the package built: the bin from src beside a declaration
// whose @capricious/cli/collection resolves to dist (#8552), or two installed
// versions. The prototype carries Symbol.for('@capricious/cli/<name>'), which
// every copy shares; the key of a class never changes, a renamed class keeps
// its old key. A subclass with no Symbol.hasInstance of its own inherits this
// one and falls back to the prototype chain. Copied from brand of
// @zukhruf/pool (its ADR 0027, after Temporal's SymbolBasedInstanceOfError);
// docs/copied-code.md keeps the copy.
function brand(
  errorClass: abstract new (...args: never[]) => Error,
  name: string,
): void {
  const marker = Symbol.for(`@capricious/cli/${name}`);
  Object.defineProperty(errorClass.prototype, marker, { value: true });
  Object.defineProperty(errorClass, Symbol.hasInstance, {
    value(this: typeof errorClass, value: unknown): boolean {
      if (typeof value !== 'object' || value === null) return false;
      if (this === errorClass) return Reflect.get(value, marker) === true;
      return Object.prototype.isPrototypeOf.call(this.prototype, value);
    },
  });
}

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
brand(DeclarationError, 'DeclarationError');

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
brand(UnknownEvaluationError, 'UnknownEvaluationError');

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
brand(UnknownComparisonError, 'UnknownComparisonError');

export class UnknownDecisionError extends Error {
  readonly decision: string;
  readonly known: readonly string[];

  constructor(folder: string, decision: string, known: readonly string[]) {
    super(
      `${folder} has no decision "${decision}"; it has: ${known.length === 0 ? 'none' : known.join(', ')}`,
    );
    this.name = 'UnknownDecisionError';
    this.decision = decision;
    this.known = known;
  }
}
brand(UnknownDecisionError, 'UnknownDecisionError');

export class UnknownNameError extends Error {
  readonly declaration: string;
  readonly known: readonly string[];

  constructor(srcDir: string, name: string, known: readonly string[]) {
    super(
      `${srcDir} has no evaluation, no comparison and no decision "${name}"; it has: ${known.length === 0 ? 'none' : known.join(', ')}`,
    );
    this.name = 'UnknownNameError';
    this.declaration = name;
    this.known = known;
  }
}
brand(UnknownNameError, 'UnknownNameError');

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
brand(UnknownSplitError, 'UnknownSplitError');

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
brand(TestCollectionError, 'TestCollectionError');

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
brand(UngradedTopicsError, 'UngradedTopicsError');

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
brand(NoJudgeCheckError, 'NoJudgeCheckError');

// judge or judge-check of an evaluation with no judge: its score reads its
// collection's qrels as they are (ADR 0011), so it has nothing to grade.
export class NoJudgeError extends Error {
  readonly evaluation: string;

  constructor(evaluation: string) {
    super(`${evaluation} declares no judge`);
    this.name = 'NoJudgeError';
    this.evaluation = evaluation;
  }
}
brand(NoJudgeError, 'NoJudgeError');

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
brand(RunFileError, 'RunFileError');

// A decision's record that this version cannot read in full, by the path the
// CLI shows or as <commit>:<path> for a record that git holds. Only a printed
// record is read in full, so the split stays final.
export class RecordFileError extends Error {
  readonly file: string;

  constructor(
    file: string,
    problem: string,
    options: { readonly cause: Error },
  ) {
    super(`${file}: ${problem}`, options);
    this.name = 'RecordFileError';
    this.file = file;
  }
}
brand(RecordFileError, 'RecordFileError');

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
brand(UnresolvedOperandError, 'UnresolvedOperandError');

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
brand(MissingSpeedRecordError, 'MissingSpeedRecordError');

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
brand(OverBudgetError, 'OverBudgetError');

// A name that `repro` gets and that no stage of the root has.
export class UnknownStageError extends Error {
  readonly stage: string;

  constructor(stage: string) {
    super(`no stage is named "${stage}"; capricious plan prints every stage`);
    this.name = 'UnknownStageError';
    this.stage = stage;
  }
}
brand(UnknownStageError, 'UnknownStageError');

// A comparison that `diff` gets whose every operand is a past run file: diff
// compares a system as it runs now with its run file at a revision.
export class NothingToDiffError extends Error {
  readonly file: string;

  constructor(file: string) {
    super(
      `${file}: names no system as it runs now, so capricious diff has none to compare with a revision`,
    );
    this.name = 'NothingToDiffError';
    this.file = file;
  }
}
brand(NothingToDiffError, 'NothingToDiffError');

// A held-out split of a decision whose change is not set yet: no stage runs a
// system on the split before the change is picked on the selection split, so
// the error names the leader there, or how to score it.
export class ChangeNotSetError extends Error {
  readonly decision: string;

  constructor(
    decision: string,
    selection: string,
    leader:
      | {
          readonly kind: 'scored';
          readonly measure: string;
          readonly system: string;
        }
      | { readonly kind: 'unscored'; readonly evaluation: string },
  ) {
    super(
      leader.kind === 'scored'
        ? `confirm.change is not set; on ${selection} the leader on ${leader.measure} is ${leader.system}`
        : `confirm.change is not set; ${selection} has no scores yet: capricious score ${leader.evaluation} scores it`,
    );
    this.name = 'ChangeNotSetError';
    this.decision = decision;
  }
}
brand(ChangeNotSetError, 'ChangeNotSetError');

// A held-out split some of whose queries the record of another declaration
// confirmed: a held-out query confirms one change once, so a new rule or a
// new change needs a new held-out split (ADR 0007). The record names its own
// collection and split, which can differ from this one's; where names the
// commit that holds it, or its file.
export class SpentSplitError extends Error {
  readonly collection: string;
  readonly split: string;
  readonly decision: string;

  constructor(
    collection: string,
    split: string,
    confirmed: {
      readonly decision: string;
      readonly collection: string;
      readonly split: string;
      readonly where: string;
    },
  ) {
    super(
      `split '${split}' of ${collection} is spent: decision ${confirmed.decision} confirmed ${confirmed.collection}@${confirmed.split} ${confirmed.where}; add a new held-out split`,
    );
    this.name = 'SpentSplitError';
    this.collection = collection;
    this.split = split;
    this.decision = confirmed.decision;
  }
}
brand(SpentSplitError, 'SpentSplitError');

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
brand(PaidStageError, 'PaidStageError');

// A judge or judge-check stage that would send one request or more where
// nothing may be sent: repro, or any command but its own, which builds it in
// no-send mode. It is refused before any request is sent (#8387).
export class PendingRequestsError extends Error {
  readonly stage: string;
  readonly requests: number;

  constructor(
    stage: string,
    requests: number,
    {
      command,
      evaluation,
    }: {
      readonly command: string;
      readonly evaluation: string;
    },
  ) {
    super(
      `${stage} would send ${requests} ${requests === 1 ? 'request' : 'requests'}, which repro never does; run capricious ${command} ${evaluation}`,
    );
    this.name = 'PendingRequestsError';
    this.stage = stage;
    this.requests = requests;
  }
}
brand(PendingRequestsError, 'PendingRequestsError');

// What `plan --check` fails with: automatic stages that the lock does not
// hold as up to date, and the repro of each last one of them, which brings
// it and every stale stage upstream of it up to date.
export class StaleStagesError extends Error {
  readonly stages: readonly [string, ...string[]];
  readonly commands: readonly [string, ...string[]];

  constructor(
    stages: readonly [string, ...string[]],
    commands: readonly [string, ...string[]],
  ) {
    super(
      `${stages.length} automatic ${stages.length === 1 ? 'stage is' : 'stages are'} stale: ${stages.join(', ')}; bring ${stages.length === 1 ? 'it' : 'them'} up to date with ${commands.join(' and ')}`,
    );
    this.name = 'StaleStagesError';
    this.stages = stages;
    this.commands = commands;
  }
}
brand(StaleStagesError, 'StaleStagesError');
