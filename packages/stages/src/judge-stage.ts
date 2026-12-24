import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import {
  type BatchEstimate,
  BatchMismatchError,
  ProviderBatch,
  UnknownPriceError,
  UnknownStartError,
} from '@zukhruf/batch';
import { DepthPool, Pool, Topics } from '@zukhruf/evals/ranking';
import type { QueryType } from '@zukhruf/retrieval';
import { APICallError, LoadAPIKeyError } from 'ai';

import {
  type Judge,
  JudgeCheck,
  JudgingRoutes,
  JudgmentsFile,
  JudgmentsFileError,
  type Prompt,
  makeDurableFolder,
} from '@capricious/assessor';
import type { LoadCollection } from '@capricious/declarations';
import type { CollectionLoader } from '@capricious/declarations/collection';

import { CollectionJudge } from './collection-judge.ts';
import { OverBudgetError, PendingRequestsError } from './errors.ts';
import type { Emit, StagesEvent, Warning } from './events.ts';
import { readJudgments, readRuns, shown } from './files.ts';
import { CollectionJudgePaths } from './paths.ts';
import { filling } from './score-stage.ts';
import { stageNames } from './stage-names.ts';

// Whether a judge or judge-check stage that runs may send its requests: only
// the commands judge and judge-check send; every other command runs one only
// when it would send none, and refuses it before the send otherwise (#8387).
export type Judging = 'send' | 'no-send';

// What a judge stage sends: the prompts of its pairs, each rendered once with
// its request, the pool they are drawn from, the folder of its judgments
// files and the file of its running batch.
type Sending = {
  readonly pool: Pool;
  readonly prompts: readonly Prompt[];
  readonly folder: string;
  readonly pendingBatch: string;
};

// A judge stage: the command that runs it, what it sends and the event it
// gives before it sends.
export type JudgeStage = {
  readonly command: 'judge' | 'judge-check';
  sending(
    collectionJudge: CollectionJudge,
    paths: CollectionJudgePaths,
    loadCollection: LoadCollection,
    emit: Emit<Warning>,
  ): Promise<Sending>;
  event(sending: Sending): StagesEvent;
};

// The holes of the pool against the filled qrels, so a pair a judge already
// graded is no hole again. Any of its evaluations names the judge command in
// an error.
export const grading: JudgeStage = {
  command: 'judge',
  async sending(collectionJudge, paths, loadCollection, emit) {
    const { pooled } = await filling(
      collectionJudge.evaluations[0],
      collectionJudge.split,
      paths.judgments,
      loadCollection,
      emit,
    );
    const pool = await poolRuns(collectionJudge, paths, pooled);
    return {
      pool,
      prompts: await collectionJudge.routed.prompts(
        pooled,
        pool.select('to-grade'),
      ),
      folder: paths.judgments,
      pendingBatch: paths.pendingBatch,
    };
  },
  event: ({ pool }) => ({ type: 'sending', stage: 'judge', pool }),
};

// The pairs of the pool that people graded, less each that a check holds a
// grade of with the request the judge sends now.
export const checking: JudgeStage = {
  command: 'judge-check',
  async sending(collectionJudge, paths, loadCollection) {
    const topics = await humanGraded(
      collectionJudge.declared.collection,
      collectionJudge.split,
      loadCollection,
    );
    const pool = await poolRuns(collectionJudge, paths, topics);
    const { judgments: checks } = await readJudgments(paths.judgeChecks);
    return {
      pool,
      prompts: await new JudgeCheck(collectionJudge.routed).unchecked(
        topics,
        pool.select('graded'),
        checks,
      ),
      folder: paths.judgeChecks,
      pendingBatch: paths.pendingCheckBatch,
    };
  },
  event: ({ pool, prompts }) => ({
    type: 'sending',
    stage: 'judge-check',
    pool,
    toCheck: prompts.length,
  }),
};

// The topics that the judge check pools, with their human grades: DepthPool
// keeps each grade of a TestCollection, and a collection that no one graded
// has none, so its pool holds no pair to check.
async function humanGraded(
  collection: CollectionLoader<QueryType>,
  split: string,
  loadCollection: LoadCollection,
): Promise<Topics<QueryType>> {
  return collection.grades.topics(await loadCollection(collection, split));
}

async function poolRuns(
  collectionJudge: CollectionJudge,
  paths: CollectionJudgePaths,
  topics: Topics<unknown>,
): Promise<Pool> {
  const runs = await readRuns(collectionJudge.pooledSystems, paths);
  return new DepthPool({ depth: collectionJudge.poolDepth }).pool(topics, runs);
}

export async function judge(
  collectionJudge: CollectionJudge,
  paths: CollectionJudgePaths,
  stage: JudgeStage,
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
  const sending = await stage.sending(
    collectionJudge,
    paths,
    loadCollection,
    emit,
  );
  const { prompts } = sending;
  if (judging === 'no-send' && prompts.length > 0)
    throw new PendingRequestsError(
      stageNames[stage.command](
        collectionJudge.collection.name,
        collectionJudge.split,
        collectionJudge.judge.name,
      ),
      prompts.length,
      {
        command: stage.command,
        evaluation: collectionJudge.evaluations[0].name,
      },
    );
  await makeDurableFolder(sending.folder);
  emit(stage.event(sending));
  await grade(collectionJudge, sending, { signal, emit });
}

// A rerun after a crash or an abort attaches to the batch at reference and
// pays nothing twice, and refuses a start there that got no batch. The batch
// refuses a model it has no price for before it starts, so the refusal costs
// nothing.
function newBatch(
  judge: Judge,
  pendingBatch: string,
  emit: Emit<StagesEvent>,
): ProviderBatch {
  const { routes } = judge.sending;
  return new ProviderBatch({
    sending: judge.sending,
    progress: (progress) => emit({ type: 'batch', progress, routes }),
    reference: pendingBatch,
    interval: pollInterval,
    clock: globalThis,
  });
}

const pollInterval = 30_000;

async function grade(
  collectionJudge: CollectionJudge,
  sending: Sending,
  {
    signal,
    emit,
  }: { readonly signal: AbortSignal; readonly emit: Emit<StagesEvent> },
): Promise<void> {
  const { prompts, folder, pendingBatch } = sending;
  if (prompts.length === 0) {
    emit({ type: 'nothing-to-grade' });
    return;
  }

  const { routed } = collectionJudge;
  const declared = collectionJudge.declared.judge;
  const batch = newBatch(declared, pendingBatch, emit);
  // One rendering: the batch is sent these prompts, and each grade keeps the
  // request of the route that answered it.
  const options = routed.options(prompts, signal);
  // The count is free and the batch is not: a budget is kept before the send.
  // A resumed batch is paid already.
  const budget = collectionJudge.budget;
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
    emit({ type: 'estimated', estimate: estimated(estimate, budget.usd) });
  }
  const replies = await Array.fromAsync(
    routed.judged(prompts, batch.send(options)),
  );
  const graded = new JudgingRoutes(
    routed.judges.map((sent) => ({ id: randomUUID(), judge: sent })),
  ).judgments(replies);

  // The batch's reference is gone once its results are read: nothing that
  // can fail comes between the grades and their files.
  const written = [];
  for (const judgments of graded) {
    const path = join(folder, `${judgments.id}.json`);
    await new JudgmentsFile(path).write(judgments);
    written.push({ path, judgments });
  }
  for (const { path, judgments } of written)
    emit({
      type: 'judgments-written',
      path,
      judgments,
      grades: declared.prompt.grades,
    });
}

// How many requests a judge stage would send, from the pool of its runs as
// they are: read from the disk alone, with no call of the provider, not even
// its free count.
export async function pendingRequests(
  collectionJudge: CollectionJudge,
  paths: CollectionJudgePaths,
  stage: JudgeStage,
  loadCollection: LoadCollection,
  emit: Emit<Warning>,
): Promise<number> {
  return (await stage.sending(collectionJudge, paths, loadCollection, emit))
    .prompts.length;
}

// What a held judge stage would send and pay, for plan: its runs must be up
// to date to pool them. Each count is a free call of the provider's count
// endpoint; nothing is sent.
export type JudgeEstimate =
  | { readonly status: 'runs-stale' }
  // A judgments file of the stage that the judge would refuse to read, such
  // as one written before judges declared their sampling: the pairs to grade
  // are known once it is gone.
  | { readonly status: 'unreadable'; readonly reason: string }
  | {
      readonly status: 'counted';
      readonly pairs: number;
      readonly inputTokens: number;
      readonly maxOutputTokens: number;
      readonly cost: { readonly low: number; readonly high: number };
      readonly attempts: number;
      readonly budget?: number;
    }
  | { readonly status: 'resumed'; readonly pairs: number }
  | {
      readonly status: 'uncounted';
      readonly pairs: number;
      readonly attempts: number;
    }
  // The stage's batch file holds a start that got no batch, which judge refuses
  // too. The reason is the batch package's own text: a reader needs it whole.
  | {
      readonly status: 'unknown-start';
      readonly pairs: number;
      readonly reason: string;
    }
  | {
      readonly status: 'not-counted';
      readonly pairs: number;
      readonly reason: string;
    };

export async function estimateJudging(
  collectionJudge: CollectionJudge,
  paths: CollectionJudgePaths,
  stage: JudgeStage,
  loadCollection: LoadCollection,
  emit: Emit<Warning>,
): Promise<JudgeEstimate> {
  let sending: Sending;
  try {
    sending = await stage.sending(collectionJudge, paths, loadCollection, emit);
  } catch (error) {
    if (error instanceof JudgmentsFileError)
      return { status: 'unreadable', reason: error.message };
    throw error;
  }
  try {
    const estimate = await newBatch(
      collectionJudge.declared.judge,
      sending.pendingBatch,
      // An estimate starts no batch, so it gives no progress.
      () => undefined,
    ).estimate(collectionJudge.routed.options(sending.prompts, undefined));
    return estimated(estimate, collectionJudge.budget?.usd);
  } catch (error) {
    if (error instanceof UnknownStartError)
      return {
        status: 'unknown-start',
        pairs: sending.prompts.length,
        reason: error.message,
      };
    // What judge would refuse with, a count the provider refused, or no key
    // to count with (the counter reads ANTHROPIC_API_KEY itself and fails with
    // the AI SDK's LoadAPIKeyError): the plan names it and goes on.
    if (
      error instanceof UnknownPriceError ||
      error instanceof BatchMismatchError ||
      APICallError.isInstance(error) ||
      LoadAPIKeyError.isInstance(error)
    )
      return {
        status: 'not-counted',
        pairs: sending.prompts.length,
        reason: error.message,
      };
    throw error;
  }
}

function estimated(
  estimate: BatchEstimate,
  budget: number | undefined,
): Exclude<JudgeEstimate, { readonly status: 'runs-stale' | 'unreadable' }> {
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
        attempts: estimate.attempts,
        ...(budget === undefined ? {} : { budget }),
      };
    case 'resumed':
      return { status: estimate.status, pairs: estimate.requests };
    case 'uncounted':
      return {
        status: estimate.status,
        pairs: estimate.requests,
        attempts: estimate.attempts,
      };
  }
}
