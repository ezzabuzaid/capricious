import {
  type Measure,
  type Run,
  type RunEvaluation,
  Unjudged,
} from '@zukhruf/evals/ranking';
import type { QueryType } from '@zukhruf/retrieval';

import {
  RetrievalEvaluator,
  type TestCollection,
} from '@capricious/collections';
import type { Evaluation } from '@capricious/declarations';

import type { Emit, StagesEvent } from './events.ts';
import { writeScores } from './files.ts';
import type { ScorePaths } from './paths.ts';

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

// Where the files of each run go, by its name.
export type RunScoreFiles = Pick<ScorePaths, 'scores' | 'coverage'>;

// The scores of runs on a split, or on a slice of it, under the evaluation's
// measures, and the coverage of each run. Score, a past operand, confirm and a
// smoke run all score with it.
export class EvaluatedRuns {
  readonly evaluated: readonly RunEvaluation[];
  readonly unjudged: readonly RunEvaluation[];
  readonly #coverage: Measure;

  // evaluate gives each run's scores under the measures that it is asked.
  constructor(
    evaluation: Evaluation<QueryType>,
    evaluate: (measures: readonly Measure[]) => readonly RunEvaluation[],
  ) {
    this.#coverage = unjudgedCoverage(coverageDepth(evaluation));
    this.evaluated = evaluate(evaluation.measures);
    this.unjudged = evaluate([this.#coverage]);
  }

  static from(
    evaluation: Evaluation<QueryType>,
    collection: TestCollection<QueryType>,
    runs: readonly Run[],
  ): EvaluatedRuns {
    return new EvaluatedRuns(evaluation, (measures) => {
      const evaluator = new RetrievalEvaluator(collection, measures);
      return runs.map((run) => evaluator.evaluate(run));
    });
  }

  // Each run's coverage goes in its own file, which compare puts beside the
  // verdicts.
  async write(files: RunScoreFiles, emit: Emit<StagesEvent>): Promise<void> {
    for (const scores of this.evaluated) {
      const path = files.scores(scores.run);
      await writeScores(path, scores);
      emit({ type: 'scores-written', path, measures: scores.scores.size });
    }
    for (const scores of this.unjudged) {
      const path = files.coverage(scores.run);
      await writeScores(path, scores);
      emit({ type: 'coverage-written', path, measure: this.#coverage.name });
    }
  }
}

// The mean that trec_eval gives: the plain sum over the queries, divided by
// their count.
export function meanScore(queries: ReadonlyMap<string, number>): number {
  return (
    queries.values().reduce((total, value) => total + value, 0) / queries.size
  );
}
