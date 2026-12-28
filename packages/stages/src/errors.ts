import { ErrorScope } from '@zukhruf/errors';
import type { Stage } from '@zukhruf/incremental';
import type { CorruptJournalError } from '@zukhruf/journal';
import plur from 'plur';

const errors = new ErrorScope('@capricious/stages');

export class UnknownNameError extends Error {
  override readonly name = 'UnknownNameError';
  static {
    errors.brandOperational(this, 'UnknownNameError');
  }
  readonly declaration: string;
  readonly known: readonly string[];

  // nouns: the kinds of declaration that the name was looked up in.
  constructor(
    srcDir: string,
    nouns: readonly string[],
    name: string,
    known: readonly string[],
  ) {
    super(
      `${srcDir} has ${new Intl.ListFormat('en-GB').format(nouns.map((noun) => `no ${noun}`))} "${name}"; it has: ${known.length === 0 ? 'none' : known.join(', ')}`,
    );
    this.declaration = name;
    this.known = known;
  }
}

// An evaluation of a collection that no one graded, whose judge has graded
// none of its pairs yet: trec_eval and BEIR score only the queries that the
// qrels judge, and there is none.
export class UngradedTopicsError extends Error {
  override readonly name = 'UngradedTopicsError';
  static {
    errors.brandOperational(this, 'UngradedTopicsError');
  }
  readonly evaluation: string;

  constructor(folder: string, evaluation: string) {
    super(
      `${folder} holds no grade, and the collection of ${evaluation} has no human grade: a score needs one graded query or more; capricious judge ${evaluation} grades the pool`,
    );
    this.evaluation = evaluation;
  }
}

// judge or judge-check of an evaluation with no judge: its score reads its
// collection's qrels as they are (ADR 0011), so it has nothing to grade.
export class NoJudgeError extends Error {
  override readonly name = 'NoJudgeError';
  static {
    errors.brandOperational(this, 'NoJudgeError');
  }
  readonly evaluation: string;

  constructor(evaluation: string) {
    super(`${evaluation} declares no judge`);
    this.evaluation = evaluation;
  }
}

// judge-check of an evaluation whose collection no person graded (NoGrades):
// it holds no answer to check its judge on.
export class NoHumanGradesError extends Error {
  override readonly name = 'NoHumanGradesError';
  static {
    errors.brandOperational(this, 'NoHumanGradesError');
  }
  readonly evaluation: string;

  constructor(evaluation: string) {
    super(
      `no person graded a pair of the collection of ${evaluation}, so judge-check has none to check its judge on`,
    );
    this.evaluation = evaluation;
  }
}

// A check some of whose pairs have no grade of the judge, such as one whose
// reply failed: it neither passes nor fails.
export class NoVerdictError extends Error {
  override readonly name = 'NoVerdictError';
  static {
    errors.brandOperational(this, 'NoVerdictError');
  }
  readonly check: string;

  constructor(check: string, checked: number, pairs: number) {
    super(
      `${check} has no verdict: ${checked} of its ${pairs} pairs hold a grade of the judge`,
    );
    this.check = check;
  }
}

// A file whose text its format refuses: the refusal names the line or the
// JSON path, this error names the file, by the path the CLI shows or as
// <revision>:<path> for a file that git holds. A decision's record is read in
// full only to be printed, so a record that this version cannot read leaves
// its split final. A confirm stage is blocked with it too, by a record or a
// folder of records that does not tell whether the split is spent, and by what
// keeps the stage from one of its outputs: its record, the runs, the scores or
// the grades.
export class FileContentError extends Error {
  override readonly name = 'FileContentError';
  static {
    errors.brandOperational(this, 'FileContentError');
  }
  readonly file: string;

  constructor(file: string, options: { readonly cause: Error }) {
    super(`${file}: ${options.cause.message}`, options);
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
  override readonly name = 'UnresolvedOperandError';
  static {
    errors.brandOperational(this, 'UnresolvedOperandError');
  }
  readonly file: string;
  readonly operands: readonly [UnresolvedOperand, ...UnresolvedOperand[]];

  constructor(
    file: string,
    operands: readonly [UnresolvedOperand, ...UnresolvedOperand[]],
  ) {
    super(
      `${file}: ${operands.map(({ at, path }) => `the revision ${at} has no ${path}`).join('; ')}`,
    );
    this.file = file;
    this.operands = operands;
  }
}

// Runs with no speed record, which report reads (ADR 0003): a run file made
// before runs wrote one, or a past revision that did not commit it. Each
// entry names the file, or the revision and the path.
export class MissingSpeedRecordError extends Error {
  override readonly name = 'MissingSpeedRecordError';
  static {
    errors.brandOperational(this, 'MissingSpeedRecordError');
  }
  readonly missing: readonly [string, ...string[]];

  constructor(missing: readonly [string, ...string[]], evaluation: string) {
    super(
      `${missing.join('; ')}: report reads the speed record of each run, which capricious run ${evaluation} writes beside its run file; a past revision needs it committed with its run file`,
    );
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
  override readonly name = 'OverBudgetError';
  static {
    errors.brandOperational(this, 'OverBudgetError');
  }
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
      `the cost of ${estimate.pairs} ${plur('pair', estimate.pairs)}, ${estimate.inputTokens} input tokens and at most ${estimate.maxOutputTokens} output tokens, is ${usd(estimate.low)} to ${usd(estimate.high)}, above the budget of ${usd(budget)} that ${file} declares; nothing was sent`,
    );
    this.file = file;
    this.budget = budget;
  }
}

// A name that `repro` gets and that no stage of the root has.
export class UnknownStageError extends Error {
  override readonly name = 'UnknownStageError';
  static {
    errors.brandOperational(this, 'UnknownStageError');
  }
  readonly stage: string;

  constructor(stage: string) {
    super(`no stage is named "${stage}"; capricious plan prints every stage`);
    this.stage = stage;
  }
}

// A comparison that `diff` gets whose every operand is a past run file: diff
// compares a system as it runs now with its run file at a revision.
export class NothingToDiffError extends Error {
  override readonly name = 'NothingToDiffError';
  static {
    errors.brandOperational(this, 'NothingToDiffError');
  }
  readonly file: string;

  constructor(file: string) {
    super(
      `${file}: names no system as it runs now, so capricious diff has none to compare with a revision`,
    );
    this.file = file;
  }
}

// A held-out split of a decision whose change is not set yet: no stage runs a
// system on the split before the change is picked on the selection split, so
// the error names the leader there, or how to score it.
export class ChangeNotSetError extends Error {
  override readonly name = 'ChangeNotSetError';
  static {
    errors.brandOperational(this, 'ChangeNotSetError');
  }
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
    this.decision = decision;
  }
}

// A held-out split some of whose queries, or whose data by its key, the record
// of another declaration confirmed: held-out data confirms one change once, so
// a new rule or a new change needs a new held-out split (ADR 0007). The record
// names its own collection and split, which can differ from this one's; where
// names the commit that holds it, or its file.
export class SpentSplitError extends Error {
  override readonly name = 'SpentSplitError';
  static {
    errors.brandOperational(this, 'SpentSplitError');
  }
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
      `split '${split}' of ${collection} is spent: decision ${confirmed.decision} confirmed ${confirmed.collection}@${confirmed.split} ${confirmed.where}; replace it in confirm.splits with a new held-out split`,
    );
    this.collection = collection;
    this.split = split;
    this.decision = confirmed.decision;
  }
}

// A held-out split in a shallow clone: a commit that the clone lacks can hold
// the record that spent it.
export class ShallowRepositoryError extends Error {
  override readonly name = 'ShallowRepositoryError';
  static {
    errors.brandOperational(this, 'ShallowRepositoryError');
  }

  constructor() {
    super(
      'the repository is a shallow clone, whose history can lack the record of a spent split; git fetch --unshallow brings it',
    );
  }
}

// A GIT_DIR that names another repository than the root's folder is in: the
// records that its user means can be there, where the engine does not look.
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
// records that its user means can be there. A relative one counts from the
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

// A judge or judge-check stage that `repro` gets: it sends paid requests, so
// only its own command runs it.
export class PaidStageError extends Error {
  override readonly name = 'PaidStageError';
  static {
    errors.brandOperational(this, 'PaidStageError');
  }
  readonly stage: string;

  constructor(
    stage: string,
    {
      sends,
      command,
      name,
    }: {
      readonly sends: 'a paid batch' | 'paid calls';
      readonly command: string;
      readonly name: string;
    },
  ) {
    super(
      `${stage} sends ${sends}, which repro never does; run capricious ${command} ${name}`,
    );
    this.stage = stage;
  }
}

// A judge or judge-check stage that has a pair with no grade where nothing may
// be sent: repro, or any command but its own, which builds it in no-send mode
// (#8387), and a confirmation, whose record would miss the grades of the batch
// that is recorded for the stage. It is refused before any request is sent.
export class PendingRequestsError extends Error {
  override readonly name = 'PendingRequestsError';
  static {
    errors.brandOperational(this, 'PendingRequestsError');
  }
  readonly stage: string;
  readonly waiting:
    | { readonly kind: 'to-send' | 'in-batch'; readonly requests: number }
    | {
        readonly kind: 'before-confirm';
        // Undefined when a run that the stage pools is not on disk.
        readonly requests: number | undefined;
      };

  constructor(
    stage: string,
    waiting: PendingRequestsError['waiting'],
    {
      command,
      name,
    }: {
      readonly command: string;
      readonly name: string;
    },
  ) {
    const { kind, requests } = waiting;
    const counted = (noun: string) =>
      requests === undefined
        ? `an unknown number of ${plur(noun, 2)}`
        : `${requests} ${plur(noun, requests)}`;
    const recorded = `has ${counted('pair')} with no grade and a batch recorded for it`;
    const run = `run capricious ${command} ${name}`;
    const lines = {
      'to-send': `would send ${counted('request')}, which repro never does; ${run}`,
      'in-batch': `${recorded}; ${run}, which reads that batch`,
      'before-confirm': `${recorded}, and a confirmation is final, so nothing was decided; ${run} first, which reads that batch`,
    };
    super(`${stage} ${lines[kind]}`);
    this.stage = stage;
    this.waiting = waiting;
  }
}

// A judge or judge-check stage that got no grade for a pair that it sent, such
// as one whose reply failed. It fails although its files are written: the lock
// would hold a stage that succeeds as up to date, and no command would send the
// pair again.
export class IncompleteJudgingError extends Error {
  override readonly name = 'IncompleteJudgingError';
  static {
    errors.brandOperational(this, 'IncompleteJudgingError');
  }
  readonly sent: number;
  readonly failed: number;

  constructor({
    sent,
    failed,
  }: {
    readonly sent: number;
    readonly failed: number;
  }) {
    super(
      `${failed} of the ${sent} ${plur('pair', sent)} sent got no grade; run the same command again: it sends only the pairs with no grade`,
    );
    this.sent = sent;
    this.failed = failed;
  }
}

// A damaged line in the journal of a judging. A run starts again without its
// journal, but the replies here were paid for, so the line names the remedy
// that keeps them. The replies below a judging's first line are read as those
// of the judge that it names, so without it they have none or the wrong one.
// refusal is in the message, as report prints nothing below a marked error.
export class CorruptJudgingError extends Error {
  override readonly name = 'CorruptJudgingError';
  static {
    errors.brandOperational(this, 'CorruptJudgingError');
  }

  constructor(refusal: CorruptJournalError) {
    super(
      `${refusal.message}; repair or delete that line, never the file, which holds paid replies; a line that starts a judging, such as line 1, can only be repaired`,
      { cause: refusal },
    );
  }
}

// Two records of the batch of one judge stage, at the path of now and at that
// of an earlier version. Each names a batch that may be paid for, so a person
// picks, and neither is ever deleted: a batch is found only by its record.
export class TwoBatchRecordsError extends Error {
  override readonly name = 'TwoBatchRecordsError';
  static {
    errors.brandOperational(this, 'TwoBatchRecordsError');
  }
  readonly records: readonly [string, string];

  constructor(records: readonly [string, string]) {
    super(
      `${records.join(' and ')} each record a batch of the same judge, and one of them records the batch that runs: keep that one, move the other out of the root, and run the command again; never delete a record of a batch, which may be paid for`,
    );
    this.records = records;
  }
}

// The record of a batch that the file system does not let a start move from
// the path of an earlier version. A start with no record at the path of now
// would pay for a second batch, so nothing is sent.
export class BatchRecordNotMovedError extends Error {
  override readonly name = 'BatchRecordNotMovedError';
  static {
    errors.brandOperational(this, 'BatchRecordNotMovedError');
  }
  readonly from: string;
  readonly to: string;

  constructor(from: string, to: string, options: { readonly cause: Error }) {
    super(
      `${from} records a batch and could not be moved to ${to}: ${options.cause.message}; nothing was sent, and the record is where it was: move the file to that path by hand, and run the command again`,
      options,
    );
    this.from = from;
    this.to = to;
  }
}

// The record of a provider's batch, and a judge that sends one call for each
// request: it reads no batch, so its calls could pay again for what the batch
// answers. The same as a BatchMismatchError of @zukhruf/batch, which
// refuses a batch that was started for other requests. The record can hold a
// start whose outcome is unknown, so only the provider's list proves that no
// batch runs.
export class UncollectedBatchError extends Error {
  override readonly name = 'UncollectedBatchError';
  static {
    errors.brandOperational(this, 'UncollectedBatchError');
  }
  readonly record: string;

  constructor(
    record: string,
    {
      judge,
      command,
      name,
    }: {
      readonly judge: string;
      readonly command: string;
      readonly name: string;
    },
  ) {
    super(
      `${record} records a provider batch, or a start of one, that was not settled, and ${judge} now sends one call for each request, which could pay for the same pairs again; give that judge its batch sending back and run capricious ${command} ${name} to settle it, or delete the record once the provider's list shows no such batch`,
    );
    this.record = record;
  }
}

// A start that gave no batch and may have made one, such as one that the
// provider answered with a 500. The record of the start stays, and plan prints
// how to settle it. refusal is in the message, as report prints nothing below
// a marked error.
export class StartOutcomeUnknownError extends Error {
  override readonly name = 'StartOutcomeUnknownError';
  static {
    errors.brandOperational(this, 'StartOutcomeUnknownError');
  }

  constructor(refusal: string, options: { readonly cause: unknown }) {
    super(
      `${refusal}; the provider may have started the batch: run capricious plan for the way out`,
      options,
    );
  }
}

// A stage that cannot run in the root's state: the root declares no stage
// for it, and the plan names it with the error that keeps it out (ADR 0014).
export type Blocked = {
  readonly stage: string;
  readonly trigger: Stage['trigger'];
  readonly reason:
    | ChangeNotSetError
    | FileContentError
    | ShallowRepositoryError
    | SpentSplitError
    | UnresolvedOperandError
    | MissingSpeedRecordError;
};

// The line of a blocked stage, as plan prints it.
export function blockedLine({ stage, trigger, reason }: Blocked): string {
  return `${stage}: blocked (${trigger}): ${reason.message}`;
}

// A stage that a command targets and that is blocked: the command refuses
// before it runs anything.
export class BlockedStageError extends Error {
  override readonly name = 'BlockedStageError';
  static {
    errors.brandOperational(this, 'BlockedStageError');
  }
  readonly blocked: readonly [Blocked, ...Blocked[]];

  constructor(blocked: readonly [Blocked, ...Blocked[]]) {
    super(blocked.map(blockedLine).join('; '));
    this.blocked = blocked;
  }
}

// What fails `plan --check`: an automatic stage that the lock does not hold as
// up to date, or one that is blocked.
export type Failing =
  | { readonly kind: 'stale'; readonly stage: string }
  | { readonly kind: 'blocked'; readonly blocked: Blocked };
