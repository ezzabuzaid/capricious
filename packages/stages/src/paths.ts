import { join, relative, sep } from 'node:path';

import type {
  LoadedComparison,
  LoadedEvaluation,
} from '@capricious/declarations/loaders';

// The runs of one split of a collection: every evaluation that declares the
// collection shares them. Each split has a folder of its own beside the
// others' (ADR 0006).
type RunPaths = {
  run(system: string): string;
  // The speed record of a run, beside its TREC run file, which has no column
  // for time (ADR 0003).
  speed(system: string): string;
  // The journals of the runs of the split (ADR 0009): files of no stage, in a
  // folder that git ignores by the .gitignore of the journals' root.
  readonly journals: JournalPaths;
};

function runPaths(
  outDir: string,
  collection: { readonly name: string },
  split: string,
): RunPaths {
  const runs = join(outDir, 'runs', collection.name, split);
  return {
    run: (system) => join(runs, `${system}.txt`),
    speed: (system) => join(runs, `${system}.json`),
    journals: {
      ignore: join(outDir, '.journal', '.gitignore'),
      folder: join(outDir, '.journal', collection.name, split),
    },
  };
}

// The files of one split of a collection and of its grades by one judge.
// Every evaluation that declares both shares them: a grade belongs to a
// (query, document) pair, not to an evaluation, as TREC keeps qrels per
// collection and UMBRELA caches them per collection and model.
export type CollectionJudgePaths = RunPaths & {
  readonly judgments: string;
  // Not under judgments: the engine refuses an output inside another stage's
  // output.
  readonly judgeChecks: string;
  // Not under judgeChecks, for the same reason.
  readonly agreement: string;
  // The journal of a judging that has not ended, and of a check that has not:
  // outside the judgments, as score and agreement read each file there.
  readonly judgmentsJournal: string;
  readonly judgeChecksJournal: string;
  // The record of a batch that has not ended, beside the journal: the lock
  // file that @zukhruf/batch keeps beside it would otherwise be an output of
  // the stage, which a clone lacks.
  readonly pendingBatch: string;
  readonly pendingCheckBatch: string;
  // A record that an earlier version left in the stage's output. Its batch is
  // paid for, so the next start moves it to the path above.
  readonly formerPendingBatch: string;
  readonly formerPendingCheckBatch: string;
};

export const CollectionJudgePaths = {
  from(
    outDir: string,
    {
      collection,
      split,
      judge,
    }: {
      readonly collection: { readonly name: string };
      readonly split: string;
      readonly judge: { readonly name: string };
    },
  ): CollectionJudgePaths {
    const judgments = join(
      outDir,
      'judgments',
      collection.name,
      split,
      judge.name,
    );
    const judgeChecks = join(
      outDir,
      'judge-checks',
      collection.name,
      split,
      judge.name,
    );
    const runs = runPaths(outDir, collection, split);
    const journals = join(runs.journals.folder, 'judgments');
    const checkJournals = join(runs.journals.folder, 'judge-checks');
    const journal = `${judge.name}.jsonl`;
    const batch = `${judge.name}.batch.json`;
    return {
      ...runs,
      judgments,
      judgeChecks,
      agreement: join(
        outDir,
        'agreements',
        collection.name,
        split,
        `${judge.name}.json`,
      ),
      judgmentsJournal: join(journals, journal),
      judgeChecksJournal: join(checkJournals, journal),
      pendingBatch: join(journals, batch),
      pendingCheckBatch: join(checkJournals, batch),
      formerPendingBatch: join(judgments, 'pending.batch.json'),
      formerPendingCheckBatch: join(judgeChecks, 'pending.batch.json'),
    };
  },
};

export type JournalPaths = {
  readonly ignore: string;
  readonly folder: string;
};

// The files of the scores of a split, or of one slice of it.
export type ScorePaths = {
  scores(system: string): string;
  // A past run file, by the hash of its git blob, scored today.
  pastScores(system: string, blob: string): string;
  // The coverage file: the runner's own Unjudged@k of a run, which is no
  // measure of the evaluation, beside its scores, now and past. Its
  // folder is named after the measure, `unjudged/`, since a `coverage/` folder
  // is what a host's .gitignore hides as test coverage (#8165).
  coverage(system: string): string;
  pastCoverage(system: string, blob: string): string;
};

// The files of one slice of a split (ADR 0022): those that the whole has, and
// how much of the split it holds, which no scores file says.
export type SlicePaths = ScorePaths & { readonly counts: string };

type SplitScorePaths = ScorePaths & { slice(name: string): SlicePaths };

// A past run's files can be in another folder than those of now (DiffPaths).
function scorePaths(now: string, past: string): ScorePaths {
  const pastFile = (system: string, blob: string) =>
    `${system}@${blob.slice(0, 12)}.txt`;
  return {
    scores: (system) => join(now, `${system}.txt`),
    pastScores: (system, blob) => join(past, pastFile(system, blob)),
    coverage: (system) => join(now, 'unjudged', `${system}.txt`),
    pastCoverage: (system, blob) =>
      join(past, 'unjudged', pastFile(system, blob)),
  };
}

function splitScorePaths(now: string, past: string): SplitScorePaths {
  return {
    ...scorePaths(now, past),
    slice: (name) => {
      const folder = join(now, 'slices', name);
      return {
        ...scorePaths(folder, join(past, 'slices', name)),
        counts: join(folder, 'counts.json'),
      };
    },
  };
}

// The files of one split of an evaluation: its runs, and its scores. The
// grades of a judged evaluation are its CollectionJudge's.
export type Paths = RunPaths & SplitScorePaths;

export const Paths = {
  from(
    outDir: string,
    { name, collection }: LoadedEvaluation,
    split: string,
  ): Paths {
    const scores = scoresFolder(outDir, name, split);
    return {
      ...runPaths(outDir, collection, split),
      ...splitScorePaths(scores, scores),
    };
  },
};

function scoresFolder(
  outDir: string,
  evaluation: string,
  split: string,
): string {
  return join(outDir, 'scores', evaluation, split);
}

export type ComparisonPaths = Paths & {
  readonly verdicts: string;
  readonly report: string;
};

export const ComparisonPaths = {
  from(
    outDir: string,
    { name, evaluation, split }: LoadedComparison,
  ): ComparisonPaths {
    return {
      ...Paths.from(outDir, evaluation, split),
      verdicts: join(outDir, 'verdicts', `${name}.json`),
      report: join(outDir, 'reports', `${name}.html`),
    };
  },
};

// The files of capricious diff, which compares one system of a comparison as
// it runs now with its run file at a revision: no stage declares them, so the
// lock records none (#8777). Its past scores, verdicts and page sit in folders
// named as a comparison's are, which a root's git ignores as it ignores those.
// It reads the runs and scores of now where the stages wrote them.
export const DiffPaths = {
  from(
    outDir: string,
    { name, evaluation, split }: LoadedComparison,
    system: string,
  ): ComparisonPaths {
    const diff = join(outDir, 'diffs', name);
    return {
      ...Paths.from(outDir, evaluation, split),
      ...splitScorePaths(
        scoresFolder(outDir, evaluation.name, split),
        join(diff, 'scores'),
      ),
      verdicts: join(diff, 'verdicts', `${system}.json`),
      report: join(diff, 'reports', `${system}.html`),
    };
  },
};

// The record of each held-out split that a decision confirmed: one file for
// each split, which the root commits, so git keeps the split spent (ADR 0007).
// Its name has the key of the split's data, which outlives a cut content.
export type DecisionPaths = {
  record(split: string, key: string): string;
};

export const DecisionPaths = {
  from(outDir: string, { name }: { readonly name: string }): DecisionPaths {
    return {
      record: (split, key) =>
        join(DecisionPaths.folder(outDir), name, `${split}.${key}.json`),
    };
  },
  folder(outDir: string): string {
    return join(outDir, 'decisions');
  },
  // The key in the name of a record; undefined for a file of another tool.
  key(path: string): string | undefined {
    return /(?:^|[\\/])decisions[\\/][^\\/]+[\\/][^\\/]+\.([\da-f]{16})\.json$/.exec(
      path,
    )?.[1];
  },
  // Every record of every decision under any root and outDir, as a glob from
  // the repository's top: a held-out query is spent by any record that
  // confirmed it.
  anyRecord: `**/decisions/*/*.${'[0-9a-f]'.repeat(16)}.json`,
};

// The verdict of a check on its judge.
export function checkFile(
  outDir: string,
  { name }: { readonly name: string },
): string {
  return join(outDir, 'checks', `${name}.json`);
}

// A path from a folder with / on every platform, as the lock and git name a
// file.
export function posixPath(from: string, path: string): string {
  return relative(from, path).split(sep).join('/');
}
