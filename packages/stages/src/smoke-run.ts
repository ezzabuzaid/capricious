import { Qrels, type Run } from '@zukhruf/evals/ranking';
import type { QueryType } from '@zukhruf/retrieval';

import { TestCollection, Topics } from '@capricious/collections';
import { type LoadCollection, systemTopics } from '@capricious/declarations';
import type { LoadedEvaluation } from '@capricious/declarations/loaders';
import {
  InThread,
  OnWorkers,
  OwnDocumentError,
  RunError,
  Runner,
  type TimedRun,
} from '@capricious/run';

import { UngradedTopicsError } from './errors.ts';
import { EvaluatedRuns } from './evaluated-runs.ts';
import type { Emit, SmokeEvent, Warning } from './events.ts';
import {
  filledCollection,
  scoredRemedy,
  unjudgedWarnings,
} from './score-stage.ts';
import { stageNames } from './stage-names.ts';
import { declaredSystemModule } from './system-module.ts';

// A smoke run, as lm-eval's and inspect's --limit, HELM's
// --max-eval-instances and promptfoo's --filter-first-n: each system answers
// the first queries of each split, in the split's order, whether or not the
// judge graded any of them yet, as lm-eval and promptfoo run the model when
// nothing can be scored. Then it gives its means under the evaluation's
// measures and its coverage, over the graded ones among them. It is no
// stage: it writes no run, speed record, journal, scores file or lock entry,
// and the judge never runs.
export async function smokeRun(
  loaded: LoadedEvaluation,
  splits: readonly string[],
  {
    srcDir,
    outDir,
    limit,
    concurrency,
    workers,
    loadCollection,
    signal,
    emit,
  }: {
    readonly srcDir: string;
    readonly outDir: string;
    readonly limit: number;
    readonly concurrency: number;
    readonly workers: number;
    readonly loadCollection: LoadCollection;
    readonly signal: AbortSignal;
    readonly emit: Emit<SmokeEvent>;
  },
): Promise<void> {
  emit({ type: 'smoke', limit });
  const { evaluation } = loaded;
  const runner = new Runner({
    depth: evaluation.depth,
    concurrency,
    clock: globalThis,
  });
  for (const split of splits) {
    const { topics, snapshot } = await systemTopics(
      evaluation.collection,
      split,
      loadCollection,
    );
    const first = new Topics({
      corpus: topics.corpus,
      queries: new Map([...topics.queries].slice(0, limit)),
      ignoreIdenticalIds: topics.ignoreIdenticalIds,
    });
    const queries = [...first.queries.keys()];
    const runs: TimedRun[] = [];
    for (const [name, system] of Object.entries(evaluation.systems)) {
      // Each system is built as the run stage builds it, on the whole split,
      // and disposed of before the next is built.
      const answering =
        workers === 1
          ? new InThread(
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
            );
      // The event is a copy of the one in run-stage.ts: mirror every fix in
      // both files.
      try {
        const started = performance.now();
        const outcomes = await answering.answer(first, { signal });
        const wallMs = performance.now() - started;
        runs.push(runner.assemble(name, outcomes, wallMs));
      } catch (error) {
        if (error instanceof RunError || error instanceof OwnDocumentError)
          emit({
            type: 'smoke-queries-failed',
            evaluation: loaded.name,
            limit,
            stage: stageNames.run(loaded.collection.name, split, name),
            queries: new Map(
              error.failures.values().flatMap((queries) => queries.entries()),
            ),
            unlisted: error.unlisted,
          });
        // An abort is no failure of the system, as in a stage of the engine.
        signal.throwIfAborted();
        // As the StageFailedError of a run stage names its stage.
        throw new Error(`The system "${name}" failed on split "${split}"`, {
          cause: error,
        });
      }
    }
    const collection = await gradedSoFar(
      loaded,
      split,
      outDir,
      loadCollection,
      emit,
    );
    const judged = new Set(
      queries.filter((query) => collection?.qrels.queries.has(query)),
    );
    if (collection === undefined || judged.size === 0) {
      for (const { run } of runs)
        emit({
          type: 'smoke-answered',
          split,
          run: run.name,
          queries: queries.length,
          depth: depth(run),
        });
      emit({ type: 'smoke-ungraded', split, queries: queries.length });
      continue;
    }
    const { evaluated, unjudged } = EvaluatedRuns.from(
      evaluation,
      new TestCollection<QueryType>({
        corpus: collection.corpus,
        queries: new Map(
          [...collection.queries].filter(([query]) => judged.has(query)),
        ),
        qrels: new Qrels(
          new Map(
            [...judged].map((query) => [
              query,
              collection.qrels.case(query).expected,
            ]),
          ),
        ),
        ignoreIdenticalIds: collection.ignoreIdenticalIds,
      }),
      runs.map(({ run }) => run),
    );
    emit({
      type: 'smoke-means',
      split,
      judged: judged.size,
      evaluated,
      unjudged,
    });
    unjudgedWarnings(unjudged, scoredRemedy(loaded)).forEach(emit);
  }
}

// The split's collection with the grades the judge has given so far, or
// undefined when it holds none yet.
async function gradedSoFar(
  loaded: LoadedEvaluation,
  split: string,
  outDir: string,
  loadCollection: LoadCollection,
  emit: Emit<Warning>,
): Promise<TestCollection<QueryType> | undefined> {
  try {
    return await filledCollection(loaded, split, outDir, loadCollection, emit);
  } catch (error) {
    if (error instanceof UngradedTopicsError) return undefined;
    throw error;
  }
}

function depth(run: Run): number {
  return Math.max(
    0,
    ...[...run.queries].map((query) => run.ranked(query).length),
  );
}
