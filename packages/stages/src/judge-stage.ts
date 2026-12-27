import { existsSync } from 'node:fs';
import { rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import {
  type BatchEstimate,
  BatchMismatchError,
  BatchSdkError,
  ProviderBatch,
  UnknownStartError,
} from '@zukhruf/batch';
import { report } from '@zukhruf/errors';
import { createExclusive, isErrno, syncDirectory } from '@zukhruf/fs';
import { CorruptJournalError } from '@zukhruf/journal';
import type { QueryType } from '@zukhruf/retrieval';

import {
  type EarlierJudging,
  JudgeCheck,
  type Judgments,
  JudgmentsFile,
  JudgmentsFileError,
  JudgmentsJournal,
  type Prompt,
  makeDurableFolder,
} from '@capricious/assessor';
import {
  DepthPool,
  Pool,
  type TestCollection,
  type Topics,
} from '@capricious/collections';
import { type LoadCollection, loadForJudge } from '@capricious/declarations';
import type { SplitForJudge } from '@capricious/declarations/collection';

import type {
  CheckedJudge,
  CollectionJudge,
  SplitJudge,
} from './collection-judge.ts';
import {
  BatchRecordNotMovedError,
  CorruptJudgingError,
  IncompleteJudgingError,
  OverBudgetError,
  PendingRequestsError,
  StartOutcomeUnknownError,
  TwoBatchRecordsError,
  UncollectedBatchError,
} from './errors.ts';
import type { Emit, StagesEvent, Warning } from './events.ts';
import { readJudgments, readRuns, shown } from './files.ts';
import { type JudgeBatch, OneCallEach } from './one-call-each.ts';
import { CollectionJudgePaths } from './paths.ts';
import { type ReadJudgments, filling } from './score-stage.ts';
import { stageNames } from './stage-names.ts';

// Whether a judge or judge-check stage that runs may send its requests: only
// the commands judge and judge-check send; every other command runs one only
// when it would send none, and refuses it before the send otherwise (#8387).
export type Judging = 'send' | 'no-send';

// The files of one judge or judge-check stage: a judgments file of each
// judging that ended, the journal of one that has not, and the record of the
// batch that a provider runs for it, which ProviderBatch writes and deletes.
class JudgingFiles {
  readonly folder: string;
  readonly #pendingBatch: string;
  readonly #formerPendingBatch: string;
  readonly #journalPath: string;
  readonly #ignore: string;
  readonly #journal: JudgmentsJournal;

  constructor({
    folder,
    pendingBatch,
    formerPendingBatch,
    journal,
    ignore,
  }: {
    readonly folder: string;
    readonly pendingBatch: string;
    readonly formerPendingBatch: string;
    readonly journal: string;
    // The .gitignore of the journals' root.
    readonly ignore: string;
  }) {
    this.folder = folder;
    this.#pendingBatch = pendingBatch;
    this.#formerPendingBatch = formerPendingBatch;
    this.#journalPath = journal;
    this.#ignore = ignore;
    this.#journal = new JudgmentsJournal(journal);
  }

  // Each record that is there, of the two places that one can be in.
  get records(): readonly string[] {
    return [this.#formerPendingBatch, this.#pendingBatch].filter((path) =>
      existsSync(path),
    );
  }

  // Where the record is now, for a command that writes nothing too.
  get pendingBatch(): string {
    const [first, second] = this.records;
    if (first === undefined) return this.#pendingBatch;
    if (second !== undefined)
      throw new TwoBatchRecordsError([shown(first), shown(second)]);
    return first;
  }

  // Before a send, which would start a second batch at a path with no record.
  // The root's file lock keeps every other start out while the record moves.
  async carryOver(): Promise<void> {
    const from = this.pendingBatch;
    const to = this.#pendingBatch;
    if (from === to) return;
    try {
      await this.#makeJournals();
      await rename(from, to);
    } catch (error) {
      if (
        Error.isError(error) &&
        ['EACCES', 'EPERM', 'EROFS', 'EXDEV'].some((code) =>
          isErrno(error, code),
        )
      )
        throw new BatchRecordNotMovedError(shown(from), shown(to), {
          cause: error,
        });
      throw error;
    }
    // The new place first: a power loss between the two leaves the record in
    // both, never in neither.
    await syncDirectory(dirname(to));
    await syncDirectory(dirname(from));
  }

  // A recorded batch attaches to the requests it was sent and to no others. So
  // while there is one, the pairs that the journal holds count as pairs to
  // send, and its replies stay in the journal until the batch gave them all.
  get recorded(): boolean {
    return existsSync(this.pendingBatch);
  }

  // What a process that stopped left of its judging; undefined when no reply
  // had come.
  async earlier(): Promise<EarlierJudging | undefined> {
    return await refusingDamage(this.#journal.earlier());
  }

  // The judgments that say which pairs are graded, with nothing written: those
  // of the files, and those that the journal's files will hold once it is
  // settled. A process that died while it settled left both, and a pair takes
  // one grade.
  async read(): Promise<ReadJudgments> {
    const written = await readJudgments(this.folder);
    if (this.recorded) return written;
    const ids = new Set(written.judgments.map(({ id }) => id));
    const kept = ((await this.earlier())?.judgments ?? []).filter(
      ({ id }) => !ids.has(id),
    );
    return {
      sources: [...written.sources, ...kept.map(() => this.#journalPath)],
      judgments: [...written.judgments, ...kept],
    };
  }

  async keep(judging: Parameters<JudgmentsJournal['keep']>[0]): Promise<void> {
    await this.#makeJournals();
    await refusingDamage(this.#journal.keep(judging));
  }

  // The root of the journals ignores itself in git, as pytest's cache folder
  // does, so no root needs a line of its own for it. The folder is durable, as
  // the record in it is what finds a paid batch again.
  async #makeJournals(): Promise<void> {
    await makeDurableFolder(dirname(this.#pendingBatch));
    await createExclusive(this.#ignore, '*\n', { clock: globalThis });
  }

  // Turns the journal into its judgments files. It goes last: a process that
  // dies before that leaves it to the next one, which writes the same files,
  // as the journal holds their ids.
  async settle(): Promise<
    readonly { readonly path: string; readonly judgments: Judgments<number> }[]
  > {
    const written = [];
    for (const judgments of (await this.earlier())?.judgments ?? []) {
      const path = join(this.folder, `${judgments.id}.json`);
      await new JudgmentsFile(path).write(judgments);
      written.push({ path, judgments });
    }
    await this.#journal.ended();
    return written;
  }
}

// Each use of a judging's journal that reads it: the refusal of a damaged line
// says how to keep the paid replies.
async function refusingDamage<Result>(use: Promise<Result>): Promise<Result> {
  try {
    return await use;
  } catch (error) {
    if (error instanceof CorruptJournalError)
      throw new CorruptJudgingError(error);
    throw error;
  }
}

// What a judge stage sends: the prompts of its pairs, each rendered once with
// its request, and the pairs they are drawn from, with their grades.
type Sending = {
  readonly pool: Pool;
  readonly prompts: readonly Prompt[];
};

// A judge stage: the command that runs it, its judge, its files, what it sends
// beside the judgments read from them, and the event it gives before it sends.
export type JudgeStage = {
  readonly command: 'judge' | 'judge-check';
  readonly on: SplitJudge;
  // The systems whose runs its pairs come from.
  readonly pooledSystems: readonly string[];
  files(paths: CollectionJudgePaths): JudgingFiles;
  sending(
    read: ReadJudgments,
    loadCollection: LoadCollection,
    paths: CollectionJudgePaths,
    emit: Emit<Warning>,
  ): Promise<Sending>;
  event(sending: Sending): StagesEvent;
};

export function judgeStageName({
  command,
  on: { collection, split, judge },
}: JudgeStage): string {
  return stageNames[command](collection.name, split, judge.name);
}

// The holes of the pool against the filled qrels, so a pair a judge already
// graded is no hole again. Any of its evaluations names the judge command in
// an error.
export function grading(collectionJudge: CollectionJudge): JudgeStage {
  return {
    command: 'judge',
    on: collectionJudge,
    pooledSystems: collectionJudge.pooledSystems,
    files: (paths) =>
      new JudgingFiles({
        folder: paths.judgments,
        pendingBatch: paths.pendingBatch,
        formerPendingBatch: paths.formerPendingBatch,
        journal: paths.judgmentsJournal,
        ignore: paths.journals.ignore,
      }),
    async sending(read, loadCollection, paths, emit) {
      const { pooled, judgeTopics } = await filling(
        collectionJudge.evaluations[0],
        collectionJudge.split,
        read,
        loadCollection,
        emit,
      );
      const pool = await poolRuns(collectionJudge, paths, pooled);
      return {
        pool,
        prompts: await collectionJudge.routed.prompts(
          judgeTopics,
          pool.select('to-grade'),
        ),
      };
    },
    event: ({ pool }) => ({ type: 'sending', stage: 'judge', pool }),
  };
}

// Every pair that people graded, less each that a check holds a grade of with
// the request the judge sends now. No run is read: how good a judge is does
// not change with the systems, as UMBRELA checks its judge on the NIST qrels.
export function checking(checkedJudge: CheckedJudge): JudgeStage {
  const { routed, collection, graded, split } = checkedJudge;
  return {
    command: 'judge-check',
    on: checkedJudge,
    pooledSystems: [],
    files: (paths) =>
      new JudgingFiles({
        folder: paths.judgeChecks,
        pendingBatch: paths.pendingCheckBatch,
        formerPendingBatch: paths.formerPendingCheckBatch,
        journal: paths.judgeChecksJournal,
        ignore: paths.journals.ignore,
      }),
    sending: async ({ judgments: checks }, loadCollection) =>
      uncheckedPairs(
        new JudgeCheck(routed),
        await loadForJudge(collection, graded, split, loadCollection),
        checks,
      ),
    event: ({ pool, prompts }) => ({
      type: 'sending',
      stage: 'judge-check',
      pool,
      toCheck: prompts.length,
    }),
  };
}

// The pairs that people graded, and the prompts of those that no check holds:
// what a judge check sends, and what a verdict on the judge waits for.
export async function uncheckedPairs(
  judgeCheck: JudgeCheck<number>,
  { collection, judgeTopics }: SplitForJudge<QueryType, 'HumanGrades'>,
  checks: readonly Judgments<number>[],
): Promise<Sending> {
  const pool = qrelsPool(collection);
  return {
    pool,
    prompts: await judgeCheck.unchecked(
      judgeTopics,
      pool.select('graded'),
      checks,
    ),
  };
}

// The pairs of the qrels, with their grades. Where the queries are documents
// of the corpus, a query against itself is left out, as DepthPool leaves it.
export function qrelsPool({
  qrels,
  ignoreIdenticalIds,
}: TestCollection<QueryType>): Pool {
  return new Pool(
    new Map(
      [...qrels.queries].map((query) => [
        query,
        new Map(
          qrels
            .case(query)
            .expected.entries()
            .filter(([document]) => !ignoreIdenticalIds || document !== query),
        ),
      ]),
    ),
  );
}

async function poolRuns(
  collectionJudge: CollectionJudge,
  paths: CollectionJudgePaths,
  topics: Topics<unknown>,
): Promise<Pool> {
  const runs = await readRuns(collectionJudge.pooledSystems, paths);
  return new DepthPool({ depth: collectionJudge.poolDepth }).pool(topics, runs);
}

// A collection with no judgeLayout has nothing to refuse, so its split is not
// parsed for it.
export async function refuseJudgeLayout(
  {
    collection,
    loader,
    split,
  }: Pick<SplitJudge, 'collection' | 'loader' | 'split'>,
  loadCollection: LoadCollection,
): Promise<void> {
  if (loader.judgeTexts === undefined) return;
  await loadForJudge(collection, loader, split, loadCollection);
}

export async function judge(
  stage: JudgeStage,
  paths: CollectionJudgePaths,
  {
    loadCollection,
    judging,
    signal,
    emit,
  }: {
    readonly loadCollection: LoadCollection;
    readonly judging: Judging;
    readonly signal: AbortSignal;
    readonly emit: Emit<StagesEvent>;
  },
): Promise<void> {
  const files = stage.files(paths);
  await files.carryOver();
  const earlier = await files.earlier();
  if (earlier !== undefined)
    emit({
      type: 'judging-resumed',
      judge: stage.on.judge.name,
      answered: earlier.answered,
      requests: earlier.requests,
    });
  // Before the pairs to send are known: each reply that was paid for is in a
  // file by then, and a pair that failed is sent again.
  await settleEarlier(stage, files, emit);
  const sending = await stage.sending(
    await files.read(),
    loadCollection,
    paths,
    emit,
  );
  const { prompts } = sending;
  if (judging === 'no-send') refusePending(stage, files, prompts.length);
  else if (prompts.length > 0) refuseUncollected(stage, files);
  await makeDurableFolder(files.folder);
  emit(stage.event(sending));
  await grade(stage.on, prompts, files, { signal, emit });
}

// Names the command that sends the requests, or attaches to their batch.
export function refusePending(
  stage: JudgeStage,
  files: JudgingFiles,
  requests: number,
): void {
  if (requests === 0) return;
  refuseUncollected(stage, files);
  throw new PendingRequestsError(
    judgeStageName(stage),
    { kind: files.recorded ? 'in-batch' : 'to-send', requests },
    { command: stage.command, name: stage.on.askedBy },
  );
}

// Before the calls of a judge that sends one for each request, while the batch
// that an earlier version of the judge sent is recorded.
export function refuseUncollected(
  { command, on }: JudgeStage,
  files: JudgingFiles,
): void {
  if ('routes' in on.declared.sending || !files.recorded) return;
  throw new UncollectedBatchError(shown(files.pendingBatch), {
    judge: shown(on.judge.file),
    command,
    name: on.askedBy,
  });
}

// Puts each reply that a stopped judge left into a judgments file, and sends
// nothing. The replies of a recorded batch stay, as it attaches only to the
// requests it was sent.
export async function settleEarlier(
  stage: JudgeStage,
  files: JudgingFiles,
  emit: Emit<StagesEvent>,
): Promise<void> {
  if (!files.recorded) await settle(stage.on, files, emit);
}

// A rerun after a crash or an abort attaches to the provider's batch at
// reference and pays nothing twice, and refuses a start there that got no
// batch. One call for each request has no such record: the journal alone holds
// its replies. Either refuses a model it has no price for before it sends, so
// the refusal costs nothing.
function newBatch(
  { declared: { sending } }: SplitJudge,
  pendingBatch: string,
  emit: Emit<StagesEvent>,
): JudgeBatch {
  if (!('routes' in sending))
    return new OneCallEach({
      batch: sending,
      progress: (progress) =>
        emit({ type: 'calls', model: sending.model, progress }),
      interval: pollInterval,
    });
  const { routes } = sending;
  return new ProviderBatch({
    sending,
    progress: (progress) => emit({ type: 'batch', progress, routes }),
    reference: pendingBatch,
    interval: pollInterval,
    clock: globalThis,
  });
}

const pollInterval = 30_000;

async function grade(
  splitJudge: SplitJudge,
  prompts: readonly Prompt[],
  files: JudgingFiles,
  {
    signal,
    emit,
  }: { readonly signal: AbortSignal; readonly emit: Emit<StagesEvent> },
): Promise<void> {
  if (prompts.length === 0) {
    emit({ type: 'nothing-to-grade' });
    return;
  }

  const { routed, budget } = splitJudge;
  const unknownStarts = new Set<unknown>();
  const batch = newBatch(splitJudge, files.pendingBatch, (event) => {
    if (
      event.type === 'batch' &&
      event.progress.kind === 'refused' &&
      event.progress.outcome === 'unknown'
    )
      unknownStarts.add(event.progress.error);
    emit(event);
  });
  // One rendering: the batch is sent these prompts, and each grade keeps the
  // request of the route that answered it.
  const options = routed.options(prompts, signal);
  // The count is free and the batch is not: a budget is kept before the send.
  // A resumed batch is paid already.
  if (budget !== undefined) {
    const estimate = await batch.estimate(options);
    if (
      estimate.status === 'counted' &&
      estimate.cost.high.total_price > budget.usd
    )
      throw new OverBudgetError(shown(budget.file), budget.usd, {
        pairs: estimate.requests,
        inputTokens: estimate.inputTokens,
        maxOutputTokens: estimate.maxOutputTokens,
        low: estimate.cost.low.total_price,
        high: estimate.cost.high.total_price,
      });
    emit({ type: 'estimated', estimate: estimated(estimate, splitJudge) });
  }
  // A provider's batch deletes its record once its last reply is in the
  // journal, so from here the journal alone holds the judging.
  try {
    await files.keep({
      prompts,
      judges: routed.judges,
      replies: routed.judged(prompts, batch.send(options)),
    });
  } catch (error) {
    if (unknownStarts.has(error)) {
      const refusal = report(error);
      if (refusal.kind === 'operational')
        throw new StartOutcomeUnknownError(refusal.message, { cause: error });
    }
    throw error;
  }
  const failed = await settle(splitJudge, files, emit);
  if (failed > 0)
    throw new IncompleteJudgingError({ sent: prompts.length, failed });
}

// Gives how many pairs of the journal have no grade.
async function settle(
  { declared: { prompt } }: SplitJudge,
  files: JudgingFiles,
  emit: Emit<StagesEvent>,
): Promise<number> {
  let failed = 0;
  for (const { path, judgments } of await files.settle()) {
    // An earlier process may have graded with grades that the judge no longer
    // declares.
    const given = [...judgments.qrels.values()].flatMap((documents) =>
      [...documents.values()].map(({ grade }) => grade),
    );
    const grades = [...new Set([...prompt.grades, ...given])].toSorted(
      (one, other) => one - other,
    );
    emit({ type: 'judgments-written', path, judgments, grades });
    failed += judgments.failed.length;
  }
  return failed;
}

// How many requests a judge stage would send, from the root as it is: read
// from the disk alone, with no call of the provider, not even its free count.
export async function pendingRequests(
  stage: JudgeStage,
  paths: CollectionJudgePaths,
  loadCollection: LoadCollection,
  emit: Emit<Warning>,
): Promise<number> {
  const { prompts } = await stage.sending(
    await stage.files(paths).read(),
    loadCollection,
    paths,
    emit,
  );
  return prompts.length;
}

// How a send goes out: in up to attempts batches, or in one call for each
// pair, at most concurrency at once.
export type SentIn =
  { readonly attempts: number } | { readonly concurrency: number };

// What a held judge stage would send and pay, for plan: the runs that it
// pools must be up to date. Each count is a free call of the provider's count
// endpoint; nothing is sent.
export type JudgeEstimate =
  | { readonly status: 'runs-stale' }
  // A judgments file of the stage that the judge would refuse to read, such
  // as one written before judges declared their sampling: the pairs to grade
  // are known once it is gone. Or its journal, with a damaged line. Or two
  // records of its batch, of which a person has to pick one.
  | { readonly status: 'unreadable'; readonly reason: string }
  | ({
      readonly status: 'counted';
      readonly pairs: number;
      readonly inputTokens: number;
      readonly maxOutputTokens: number;
      readonly cost: { readonly low: number; readonly high: number };
      readonly budget?: number;
    } & SentIn)
  | { readonly status: 'resumed'; readonly pairs: number }
  | ({ readonly status: 'uncounted'; readonly pairs: number } & SentIn)
  // The stage's batch file holds a start that got no batch, which judge refuses
  // too. The reason is the batch package's own text: a reader needs it whole.
  | {
      readonly status: 'unknown-start';
      readonly pairs: number;
      readonly reason: string;
    }
  // The stage's batch was started for other requests, such as before the judge
  // changed, which judge refuses too.
  | {
      readonly status: 'mismatched-batch';
      readonly pairs: number;
      readonly reason: string;
    }
  // The reason is what a person can fix: a reader needs it whole.
  | {
      readonly status: 'not-counted';
      readonly pairs: number;
      readonly reason: string;
    }
  // The reason is the message of an AI SDK error, of any length, and no person
  // can fix it by a setting.
  | {
      readonly status: 'sdk-error';
      readonly pairs: number;
      readonly reason: string;
    };

export async function estimateJudging(
  stage: JudgeStage,
  paths: CollectionJudgePaths,
  loadCollection: LoadCollection,
  emit: Emit<Warning>,
): Promise<JudgeEstimate> {
  const { routed } = stage.on;
  const files = stage.files(paths);
  let sending: Sending;
  try {
    sending = await stage.sending(
      await files.read(),
      loadCollection,
      paths,
      emit,
    );
  } catch (error) {
    if (
      error instanceof JudgmentsFileError ||
      error instanceof TwoBatchRecordsError ||
      error instanceof CorruptJudgingError
    )
      return { status: 'unreadable', reason: error.message };
    throw error;
  }
  try {
    if (sending.prompts.length > 0) refuseUncollected(stage, files);
    const estimate = await newBatch(
      stage.on,
      files.pendingBatch,
      // An estimate starts no batch, so it gives no progress.
      () => undefined,
    ).estimate(routed.options(sending.prompts, undefined));
    return estimated(estimate, stage.on);
  } catch (error) {
    const pairs = sending.prompts.length;
    if (error instanceof UnknownStartError)
      return { status: 'unknown-start', pairs, reason: error.message };
    if (error instanceof BatchMismatchError)
      return { status: 'mismatched-batch', pairs, reason: error.message };
    // An error of the AI SDK, such as for a count that cannot be read, is no
    // fault that a person can fix, but it stops nothing else, as below.
    if (error instanceof BatchSdkError)
      return { status: 'sdk-error', pairs, reason: error.message };
    // What a person can fix, such as no key to count with or what judge would
    // refuse with: the plan names it and goes on.
    const reported = report(error);
    if (reported.kind === 'operational')
      return { status: 'not-counted', pairs, reason: reported.message };
    throw error;
  }
}

function estimated(
  estimate: BatchEstimate,
  { declared: { sending }, budget }: SplitJudge,
): Exclude<JudgeEstimate, { readonly status: 'runs-stale' | 'unreadable' }> {
  const sentIn = (attempts: number): SentIn =>
    'routes' in sending ? { attempts } : { concurrency: sending.concurrency };
  switch (estimate.status) {
    case 'counted':
      return {
        status: 'counted',
        pairs: estimate.requests,
        inputTokens: estimate.inputTokens,
        maxOutputTokens: estimate.maxOutputTokens,
        cost: {
          low: estimate.cost.low.total_price,
          high: estimate.cost.high.total_price,
        },
        ...sentIn(estimate.attempts),
        ...(budget === undefined ? {} : { budget: budget.usd }),
      };
    case 'resumed':
      return { status: estimate.status, pairs: estimate.requests };
    case 'uncounted':
      return {
        status: estimate.status,
        pairs: estimate.requests,
        ...sentIn(estimate.attempts),
      };
  }
}
