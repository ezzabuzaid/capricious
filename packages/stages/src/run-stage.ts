import { dirname } from 'node:path';

import type { ModelCall } from '@zukhruf/evals';
import { TrecRun } from '@zukhruf/evals/ranking';
import { createExclusive, durableWrite } from '@zukhruf/fs';
import type { StageIdentity } from '@zukhruf/incremental';
import type { QueryType } from '@zukhruf/retrieval';

import { makeDurableFolder } from '@capricious/assessor';
import { Topics } from '@capricious/collections';
import {
  type LoadCollection,
  type System,
  systemTopics,
} from '@capricious/declarations';
import type { LoadedEvaluation } from '@capricious/declarations/loaders';
import {
  type Answered,
  type Answering,
  InThread,
  OnWorkers,
  type Outcome,
  OwnDocumentError,
  type Process,
  type Progress,
  RunError,
  type RunJournal,
  RunJournals,
  type RunSpeed,
  Runner,
  type Segment,
  SpeedRecord,
  type TimedRun,
} from '@capricious/run';

import type { Emit, StagesEvent } from './events.ts';
import { OutputPlace, firstRefusal, runFolders, shown } from './files.ts';
import { type JournalPaths, Paths } from './paths.ts';
import { stageNames } from './stage-names.ts';
import { declaredSystemModule } from './system-module.ts';

export async function runSystem(
  loaded: LoadedEvaluation,
  split: string,
  paths: Paths,
  [name, system]: readonly [string, System<QueryType>],
  {
    srcDir,
    concurrency,
    workers,
    loadCollection,
    signal,
    identity,
    emit,
  }: {
    readonly srcDir: string;
    readonly concurrency: number;
    readonly workers: number;
    readonly loadCollection: LoadCollection;
    readonly signal: AbortSignal;
    readonly identity: StageIdentity;
    readonly emit: Emit<StagesEvent>;
  },
): Promise<void> {
  // Before the system is built, as its answers can cost money.
  const refusal = await firstRefusal(runFolders(paths, name), shown);
  if (refusal !== undefined) throw refusal;
  const { evaluation } = loaded;
  const { topics, snapshot } = await systemTopics(
    evaluation.collection,
    split,
    loadCollection,
  );
  const journal = await runJournal(identity, paths.journals, name);
  const earlier = (await journal?.earlier()) ?? {
    answers: new Map<string, Answered>(),
    segments: [],
  };
  const queries = [...topics.queries.keys()];
  // Only the queries that no earlier process of the run answered (ADR 0009).
  const asked = queries.filter((query) => !earlier.answers.has(query));
  if (earlier.answers.size > 0)
    emit({
      type: 'resumed',
      system: name,
      answered: earlier.answers.size,
      queries: queries.length,
    });
  const runner = new Runner({
    depth: evaluation.depth,
    concurrency,
    clock: globalThis,
  });
  // A process builds the system only to ask a query: a rerun whose journal
  // holds every answer builds nothing and adds no segment. An abort rejects
  // before any run file is written.
  const now =
    asked.length === 0
      ? undefined
      : await answerAsked(
          workers === 1
            ? // The factory is a system's index time (MTEB's index(corpus)),
              // and the retriever's retrieve is its query time
              // (search(queries)), so timing the factory times the indexing
              // (#7989).
              new InThread(
                (scope, signal) => system(topics, scope, snapshot, signal),
                runner,
              )
            : new OnWorkers(
                declaredSystemModule({
                  srcDir,
                  evaluation: loaded.name,
                  split,
                  system: name,
                }),
                { workers, runner },
              ),
          new Topics({
            corpus: topics.corpus,
            queries: new Map(
              [...topics.queries].filter(
                ([query]) => !earlier.answers.has(query),
              ),
            ),
            ignoreIdenticalIds: topics.ignoreIdenticalIds,
          }),
          { name, signal, journal, emit },
        );
  // Each query's outcome and calls, of the process that answered it, in the
  // order of the topics' queries, so the run file is the one of a run that
  // never stopped.
  const answers = queries.map(
    (
      query,
    ): {
      readonly outcome: Outcome;
      readonly calls: readonly ModelCall[];
    } => {
      const answered = earlier.answers.get(query);
      if (answered !== undefined) return answered;
      const outcome = now?.outcomes.get(query);
      const calls = now?.calls.get(query);
      if (outcome === undefined || calls === undefined)
        throw new Error(
          `no outcome or model calls were kept of query ${query}`,
        );
      return { outcome, calls };
    },
  );
  const [first, second, ...more] = [
    ...earlier.segments,
    ...(now === undefined ? [] : [now.segment]),
  ];
  if (first === undefined)
    throw new Error(
      `no process answered a query of system ${name}: split ${split} holds none`,
    );
  let timed: TimedRun;
  try {
    timed = runner.assemble(
      name,
      answers.map(({ outcome }) => outcome),
      first.wallMs,
    );
  } catch (error) {
    if (error instanceof RunError || error instanceof OwnDocumentError)
      emit({
        type: 'queries-failed',
        stage: stageNames.run(loaded.collection.name, split, name),
        queries: new Map(
          error.failures.values().flatMap((queries) => queries.entries()),
        ),
        unlisted: error.unlisted,
      });
    throw error;
  }
  const { run, latencyMs } = timed;
  // A second Ctrl-C takes Node's default exit during this write, so one
  // rename puts the whole run file at the path, or nothing. This file and the
  // speed record are durable, as the journal is deleted next and is the only
  // other copy of what they hold: while a write fails, the journal stays.
  const write = async (at: string, text: string) => {
    try {
      // Durable for the same reason as in runJournal: an untracked run keeps no
      // journal, so this can be what makes the outDir.
      await makeDurableFolder(dirname(at));
      await durableWrite(at, text, { clock: globalThis });
    } catch (error) {
      throw await new OutputPlace({
        path: at,
        kind: 'file',
        use: 'write',
        holds: 'run',
      }).unwritten(error);
    }
  };
  const path = paths.run(name);
  await write(path, new TrecRun().stringify(run));
  emit({ type: 'run-written', path, queries: run.queries.size });
  const perQuery = {
    latencyMs: Object.fromEntries(latencyMs),
    // From the journal for a query an earlier process answered.
    retries: Object.fromEntries(
      answers.map(({ outcome }) => [outcome.query, outcome.retries]),
    ),
    calls: Object.fromEntries(
      answers.map(({ outcome, calls }) => [outcome.query, calls]),
    ),
  };
  const speed: RunSpeed =
    second === undefined
      ? {
          kind: 'whole',
          build: first.build,
          workers: first.workers,
          concurrency: first.concurrency,
          wallMs: first.wallMs,
          ...perQuery,
        }
      : { kind: 'resumed', segments: [first, second, ...more], ...perQuery };
  const speedPath = paths.speed(name);
  await write(speedPath, new SpeedRecord().stringify(speed));
  emit({ type: 'speed-written', path: speedPath, times: latencyMs.size });
  await journal?.ended();
}

// The journal of system's run, keyed by the stage's identity (ADR 0009). An
// untracked stage keeps none and deletes each of the system's, so no later
// run of the same code resumes from an answer older than the runs between.
async function runJournal(
  identity: StageIdentity,
  paths: JournalPaths,
  system: string,
): Promise<RunJournal | undefined> {
  const journals = new RunJournals({ folder: paths.folder, system });
  if (identity.kind === 'untracked') {
    await journals.prune();
    return undefined;
  }
  const journal = await journals.open(identity.fingerprint);
  // Durable, as a judging keeps the record of its paid batch below this folder
  // and only the one who makes a folder can tell that it needs a sync.
  await makeDurableFolder(paths.folder);
  // The root of the journals ignores itself in git, as pytest's cache folder
  // does, so no root needs a line of its own for it.
  await createExclusive(paths.ignore, '*\n', { clock: globalThis });
  return journal;
}

// What one process of a run answered: its segment, and the outcome and the
// model calls of each query it asked, by query id.
async function answerAsked(
  answering: Answering<QueryType>,
  asked: Topics<QueryType>,
  {
    name,
    signal,
    journal,
    emit,
  }: {
    readonly name: string;
    readonly signal: AbortSignal;
    readonly journal: RunJournal | undefined;
    readonly emit: Emit<StagesEvent>;
  },
): Promise<{
  readonly segment: Segment;
  readonly outcomes: ReadonlyMap<string, Outcome>;
  readonly calls: ReadonlyMap<string, readonly ModelCall[]>;
}> {
  const calls = new Map<string, readonly ModelCall[]>();
  let began: Process | undefined;
  // A segment starts with the process's first answer, so a segment of no
  // query, whose wall time is 0, is never written (ADR 0009).
  let segment: Segment | undefined;
  const progress: Progress = {
    began: async (process) => {
      began = process;
      // Each worker builds its own system; the build is the slowest worker's
      // factory (ADR 0004).
      emit({
        type: 'indexed',
        system: name,
        buildMs: process.build.latencyMs,
        workers: process.workers,
      });
      await journal?.began(process);
    },
    answered: async (outcome, made, at) => {
      if (began === undefined)
        throw new Error(`system ${name} answered before it began`);
      calls.set(outcome.query, made);
      segment =
        segment === undefined
          ? { ...began, wallMs: at, queries: 1 }
          : {
              ...segment,
              wallMs: Math.max(segment.wallMs, at),
              queries: segment.queries + 1,
            };
      await journal?.answered(outcome, made, at);
    },
  };
  const outcomes = await answering.answer(asked, { signal, progress });
  if (segment === undefined)
    throw new Error(`system ${name} answered none of its asked queries`);
  return {
    segment,
    outcomes: new Map(outcomes.map((outcome) => [outcome.query, outcome])),
    calls,
  };
}
