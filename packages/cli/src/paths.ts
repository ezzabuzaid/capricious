import { join } from 'node:path';

import type { LoadedComparison } from './comparison-loader.ts';
import type { LoadedEvaluation } from './evaluation-loader.ts';

// The files of one collection's grades by one judge. Every evaluation that
// declares both shares them: a grade belongs to a (query, document) pair, not
// to an evaluation, as TREC keeps qrels per collection and UMBRELA caches
// them per collection and model.
export type CollectionJudgePaths = {
  run(system: string): string;
  // The speed record of a run, beside its TREC run file, which has no column
  // for time (ADR 0003).
  speed(system: string): string;
  readonly judgments: string;
  readonly pendingBatch: string;
  // Not under judgments: the engine refuses an output inside another stage's
  // output.
  readonly judgeChecks: string;
  readonly pendingCheckBatch: string;
};

export const CollectionJudgePaths = {
  from(
    outDir: string,
    {
      collection,
      judge,
    }: {
      readonly collection: { readonly name: string };
      readonly judge: { readonly name: string };
    },
  ): CollectionJudgePaths {
    const judgments = join(outDir, 'judgments', collection.name, judge.name);
    const judgeChecks = join(
      outDir,
      'judge-checks',
      collection.name,
      judge.name,
    );
    return {
      run: (system) => join(outDir, 'runs', collection.name, `${system}.txt`),
      speed: (system) =>
        join(outDir, 'runs', collection.name, `${system}.json`),
      judgments,
      pendingBatch: join(judgments, 'pending.batch.json'),
      judgeChecks,
      pendingCheckBatch: join(judgeChecks, 'pending.batch.json'),
    };
  },
};

export type Paths = {
  run(system: string): string;
  speed(system: string): string;
  // The grades of the evaluation's collection by its judge.
  readonly judgments: string;
  scores(system: string): string;
  // A past run file, by the hash of its git blob, scored today.
  pastScores(system: string, blob: string): string;
  // The coverage file: the runner's own unjudged@<pool depth> of a run, which
  // is no measure of the evaluation, beside its scores, now and past. Its
  // folder is named after the measure, `unjudged/`, since a `coverage/` folder
  // is what a host's .gitignore hides as test coverage (#8165).
  coverage(system: string): string;
  pastCoverage(system: string, blob: string): string;
};

export const Paths = {
  from(outDir: string, { name, collection, judge }: LoadedEvaluation): Paths {
    const { run, speed, judgments } = CollectionJudgePaths.from(outDir, {
      collection,
      judge,
    });
    return {
      run,
      speed,
      judgments,
      scores: (system) => join(outDir, 'scores', name, `${system}.txt`),
      pastScores: (system, blob) =>
        join(outDir, 'scores', name, `${system}@${blob.slice(0, 12)}.txt`),
      coverage: (system) =>
        join(outDir, 'scores', name, 'unjudged', `${system}.txt`),
      pastCoverage: (system, blob) =>
        join(
          outDir,
          'scores',
          name,
          'unjudged',
          `${system}@${blob.slice(0, 12)}.txt`,
        ),
    };
  },
};

export type ComparisonPaths = Paths & {
  readonly verdicts: string;
  readonly report: string;
};

export const ComparisonPaths = {
  from(
    outDir: string,
    { name, evaluation }: LoadedComparison,
  ): ComparisonPaths {
    return {
      ...Paths.from(outDir, evaluation),
      verdicts: join(outDir, 'verdicts', `${name}.json`),
      report: join(outDir, 'reports', `${name}.html`),
    };
  },
};
