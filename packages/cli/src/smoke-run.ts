import {
  Qrels,
  type Run,
  TestCollection,
  Topics,
} from '@zukhruf/evals/ranking';
import type { QueryType } from '@zukhruf/retrieval';

import { type LoadCollection, systemTopics } from '@capricious/declarations';
import type { LoadedEvaluation } from '@capricious/declarations/loaders';
import { Runner, type TimedRun } from '@capricious/run';

import { UngradedTopicsError } from './errors.ts';
import { answerOnWorkers } from './run-workers.ts';
import {
  evaluateRuns,
  filledCollection,
  printMeans,
  warnScoredUnjudged,
} from './stages.ts';

// A smoke run, as lm-eval's and inspect's --limit, HELM's
// --max-eval-instances and promptfoo's --filter-first-n: each system answers
// the first queries of each split, in the split's order, whether or not the
// judge graded any of them yet, as lm-eval and promptfoo run the model when
// nothing can be scored. Then its means print under the evaluation's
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
  }: {
    readonly srcDir: string;
    readonly outDir: string;
    readonly limit: number;
    readonly concurrency: number;
    readonly workers: number;
    readonly loadCollection: LoadCollection;
    readonly signal: AbortSignal;
  },
): Promise<void> {
  console.log(
    `smoke run of the first ${limit} queries of each split: its means are not a result, and it writes no file`,
  );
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
    for (const [name, system] of Object.entries(evaluation.systems))
      if (workers === 1) {
        // Each system is built as the run stage builds it, on the whole
        // split, and disposed of before the next is built.
        await using scope = new AsyncDisposableStack();
        const retriever = await system(topics, scope, snapshot);
        runs.push(
          ...(await runner.run(first, new Map([[name, retriever]]), {
            signal,
          })),
        );
      } else {
        const { outcomes, wallMs } = await answerOnWorkers(
          { srcDir, evaluation: loaded.name, split, system: name },
          {
            queries,
            workers,
            concurrency,
            signal,
            built: () => Promise.resolve(),
            answered: () => Promise.resolve(),
          },
        );
        runs.push(
          runner.assemble(
            name,
            queries.map((query) => {
              const outcome = outcomes.get(query);
              if (outcome === undefined)
                throw new Error(`no outcome was kept of query ${query}`);
              return outcome;
            }),
            wallMs,
          ),
        );
      }
    const collection = await gradedSoFar(loaded, split, outDir, loadCollection);
    const judged = new Set(
      queries.filter((query) => collection?.qrels.queries.has(query)),
    );
    if (collection === undefined || judged.size === 0) {
      for (const { run } of runs)
        console.log(
          `${split}: ${run.name} answered ${queries.length} queries, ${depth(run)} documents deep at most`,
        );
      console.log(
        `${split}: nothing is scored, as none of its first ${queries.length} queries is graded`,
      );
      continue;
    }
    console.log(`${split}: means over ${judged.size} queries`);
    const { evaluated, unjudged } = evaluateRuns(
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
    printMeans(evaluated, unjudged);
    warnScoredUnjudged(loaded, unjudged);
  }
}

// The split's collection with the grades the judge has given so far, or
// undefined when it holds none yet.
async function gradedSoFar(
  loaded: LoadedEvaluation,
  split: string,
  outDir: string,
  loadCollection: LoadCollection,
): Promise<TestCollection<QueryType> | undefined> {
  try {
    return await filledCollection(loaded, split, outDir, loadCollection);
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
