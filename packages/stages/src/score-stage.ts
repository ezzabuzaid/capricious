import {
  type Measure,
  Run,
  type RunEvaluation,
  Unjudged,
} from '@zukhruf/evals/ranking';
import type { QueryType } from '@zukhruf/retrieval';

import { HoleFilling, RoutedJudge } from '@capricious/assessor';
import { RetrievalEvaluator, TestCollection } from '@capricious/collections';
import {
  type Evaluation,
  type LoadCollection,
  loadForJudge,
} from '@capricious/declarations';
import type {
  FilledSplit,
  GradesName,
  SplitForJudge,
} from '@capricious/declarations/collection';
import type {
  JudgedLoadedEvaluation,
  LoadedEvaluation,
} from '@capricious/declarations/loaders';

import { UngradedTopicsError } from './errors.ts';
import type { Emit, Remedy, StagesEvent, Warning } from './events.ts';
import { readJudgments, readRuns, shown, writeScores } from './files.ts';
import { CollectionJudgePaths, Paths } from './paths.ts';

// The runner's own coverage of a run, Unjudged@k (trec_eval's unj): the
// share of its top that no one graded. No evaluation declares it, and it is
// written to no scores file: the declared measures are the user's.
export function unjudgedCoverage(depth: number): Measure {
  return new Unjudged({ k: depth });
}

// The top that a run's coverage reads: of a judged evaluation, its pool's
// depth, the top that the judge grades; of one with no judge, the run's whole
// depth, which the collection's qrels alone grade (ADR 0011).
export function coverageDepth(evaluation: Evaluation<QueryType>): number {
  return evaluation.judge === undefined
    ? evaluation.depth
    : evaluation.pool.depth;
}

export function judgmentsFolder(
  outDir: string,
  { collection, judge }: JudgedLoadedEvaluation,
  split: string,
): string {
  return CollectionJudgePaths.from(outDir, { collection, split, judge })
    .judgments;
}

export async function score(
  loaded: LoadedEvaluation,
  split: string,
  { outDir, paths }: { readonly outDir: string; readonly paths: Paths },
  loadCollection: LoadCollection,
  emit: Emit<StagesEvent>,
): Promise<void> {
  const collection = await filledCollection(
    loaded,
    split,
    outDir,
    loadCollection,
    emit,
  );
  const runs = await readRuns(Object.keys(loaded.evaluation.systems), paths);
  const names = runs.map((run) => run.name);
  const repeated = names.filter((run, index) => names.indexOf(run) !== index);
  if (repeated.length > 0)
    throw new TypeError(
      `Each run of a scoring has its own name, which names its scores file; repeated: ${[...new Set(repeated)].join(', ')}`,
    );
  const { evaluated, coverage, unjudged } = evaluateRuns(
    loaded.evaluation,
    collection,
    runs,
  );
  emit({ type: 'means', evaluations: [evaluated] });
  for (const scores of evaluated) {
    const path = paths.scores(scores.run);
    await writeScores(path, scores);
    emit({ type: 'scores-written', path, measures: scores.scores.size });
  }
  // Each run's coverage, in its own file, which compare puts beside the
  // verdicts.
  for (const scores of unjudged) {
    const path = paths.coverage(scores.run);
    await writeScores(path, scores);
    emit({ type: 'coverage-written', path, measure: coverage.name });
  }
  unjudgedWarnings(unjudged, scoredRemedy(loaded)).forEach(emit);
}

// How score, a past operand, confirm and a smoke run score runs: each run
// under the evaluation's measures, and its coverage.
export function evaluateRuns(
  evaluation: Evaluation<QueryType>,
  collection: TestCollection<QueryType>,
  runs: readonly Run[],
): {
  readonly evaluated: readonly RunEvaluation[];
  readonly coverage: Measure;
  readonly unjudged: readonly RunEvaluation[];
} {
  const evaluator = new RetrievalEvaluator(collection, evaluation.measures);
  const coverage = unjudgedCoverage(coverageDepth(evaluation));
  const coverageEvaluator = new RetrievalEvaluator(collection, [coverage]);
  return {
    evaluated: runs.map((run) => evaluator.evaluate(run)),
    coverage,
    unjudged: runs.map((run) => coverageEvaluator.evaluate(run)),
  };
}

// A warning of each measure of a run's coverage above 0, not a refusal: the
// judge can fail a pair for good, and a hole of an evaluation with no judge
// counts as not relevant.
export function unjudgedWarnings(
  unjudged: readonly RunEvaluation[],
  remedy: Remedy,
): Warning[] {
  return unjudged.flatMap(({ run, meanScores }) =>
    [...meanScores]
      .filter(([, mean]) => mean > 0)
      .map(
        ([measure, mean]) =>
          ({ type: 'unjudged', run, measure, mean, remedy }) as const,
      ),
  );
}

// What score and a smoke run advise of a run's unjudged pairs.
export function scoredRemedy({ name, judge }: LoadedEvaluation): Remedy {
  return { kind: judge === undefined ? 'no-judge' : 'judge', evaluation: name };
}

// The split that score scores: of a collection that no one graded, only the
// queries that the judge graded; of an evaluation with no judge, the
// collection's qrels as they are, where a hole counts as not relevant (ADR
// 0011).
export async function filledCollection(
  loaded: LoadedEvaluation,
  split: string,
  outDir: string,
  loadCollection: LoadCollection,
  emit: Emit<Warning>,
): Promise<TestCollection<QueryType>> {
  if (loaded.judge === undefined)
    return (await loadCollection(loaded.evaluation.collection, split))
      .collection;
  const folder = judgmentsFolder(outDir, loaded, split);
  const { scored } = await filling(
    loaded,
    split,
    await readJudgments(folder),
    loadCollection,
    emit,
  );
  if (scored === undefined)
    throw new UngradedTopicsError(shown(folder), loaded.name);
  return scored;
}

// Judgments as they were read, each with the file that holds it, which a
// warning about its grades names.
export type ReadJudgments = Awaited<ReturnType<typeof readJudgments>>;

export async function filling(
  { name, evaluation, collection }: JudgedLoadedEvaluation,
  split: string,
  { sources, judgments }: ReadJudgments,
  loadCollection: LoadCollection,
  emit: Emit<Warning>,
): Promise<
  FilledSplit<QueryType> &
    Pick<SplitForJudge<QueryType, GradesName>, 'judgeTopics'>
> {
  const holeFilling = new HoleFilling(new RoutedJudge(evaluation.judge));
  const loaded = await loadForJudge(
    collection,
    evaluation.collection,
    split,
    loadCollection,
  );
  const filled = await evaluation.collection.grades.fill(
    holeFilling,
    loaded,
    judgments,
  );
  const { outside, changed } = filled;
  // Warnings, not refusals: the other grades of the file are still the
  // collection's, and they were paid for.
  for (const [at, { id }] of judgments.entries()) {
    const file = sources[at];
    if (file === undefined)
      throw new Error(`no source file was kept of judgments ${id}`);
    const away = outside.filter((pair) => pair.judgments === id);
    const [firstAway] = away;
    if (firstAway !== undefined)
      emit({
        type: 'pairs-outside',
        file,
        pairs: away.length,
        first: { query: firstAway.query, document: firstAway.document },
      });
    const holes = changed.filter((pair) => pair.judgments === id);
    const [firstHole] = holes;
    if (firstHole !== undefined)
      emit({
        type: 'holes-again',
        file,
        pairs: holes.length,
        first: { query: firstHole.query, document: firstHole.document },
        evaluation: name,
      });
  }
  return { ...filled, judgeTopics: loaded.judgeTopics };
}
