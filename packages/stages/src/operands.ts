import { ComparisonDesign, Run } from '@zukhruf/evals/ranking';
import type { JsonValue } from '@zukhruf/incremental';
import { ExitError } from '@zukhruf/process';

import { type LoadCollection, operandLabel } from '@capricious/declarations';
import type {
  LoadedComparison,
  LoadedEvaluation,
} from '@capricious/declarations/loaders';

import { declaredSlices, writeSliceScores } from './declared-slice.ts';
import {
  MissingSpeedRecordError,
  type UnresolvedOperand,
  UnresolvedOperandError,
} from './errors.ts';
import { EvaluatedRuns, type RunScoreFiles } from './evaluated-runs.ts';
import type { Emit, StagesEvent } from './events.ts';
import { SpeedFile, parseRun, readRun, readSpeed } from './files.ts';
import { git } from './git.ts';
import type { Paths, ScorePaths } from './paths.ts';
import { filledCollection } from './score-stage.ts';

// A comparison's operand: the scores and the coverage of one system that
// compare reads, on a split or on a slice of it, by the label that the
// comparison gives it.
export interface Operand {
  readonly label: string;
  readonly system: string;
  scoresFile(paths: ScorePaths): string;
  coverageFile(paths: ScorePaths): string;
}

// An operand whose run file and speed record a report reads beside its scores.
export interface RecordedOperand extends Operand {
  run(paths: Paths): Promise<Run>;
  speed(paths: Paths, evaluation: string): Promise<SpeedFile>;
}

// A system as it runs now: its own run and score stages write its files.
class Now implements RecordedOperand {
  readonly label: string;
  readonly system: string;

  constructor(system: string) {
    this.label = system;
    this.system = system;
  }

  scoresFile(paths: ScorePaths): string {
    return paths.scores(this.system);
  }

  coverageFile(paths: ScorePaths): string {
    return paths.coverage(this.system);
  }

  run(paths: Paths): Promise<Run> {
    return readRun(paths.run(this.system), this.system);
  }

  speed(paths: Paths, evaluation: string): Promise<SpeedFile> {
    return readSpeed(paths.speed(this.system), evaluation);
  }
}

// A system's run file at a git revision, by the hash of the blob that the
// revision resolved to. The revision and the run file's path from the root
// name the blob in an error.
class Past implements Operand {
  readonly label: string;
  readonly system: string;
  readonly blob: string;
  protected readonly root: string;
  readonly #at: string;
  readonly #path: string;

  constructor(
    root: string,
    ref: { readonly system: string; readonly at: string },
    path: string,
    blob: string,
  ) {
    this.label = operandLabel(ref);
    this.system = ref.system;
    this.blob = blob;
    this.root = root;
    this.#at = ref.at;
    this.#path = path;
  }

  scoresFile(paths: ScorePaths): string {
    return paths.pastScores(this.system, this.blob);
  }

  coverageFile(paths: ScorePaths): string {
    return paths.pastCoverage(this.system, this.blob);
  }

  #files(paths: ScorePaths): RunScoreFiles {
    return {
      scores: () => this.scoresFile(paths),
      coverage: () => this.coverageFile(paths),
    };
  }

  // The run file scored with today's judgments and measures, as score scores
  // the runs of now.
  async score(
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
    const run = await this.systemRun();
    await EvaluatedRuns.from(loaded.evaluation, collection, [run]).write(
      this.#files(paths),
      emit,
    );
    // The slice's counts are the split's, whatever the run: the score stage of
    // now writes them.
    for (const slice of declaredSlices(loaded, split))
      await writeSliceScores(
        await slice.score(collection, [run]),
        [run.name],
        this.#files(paths.slice(slice.name)),
      );
  }

  // The run named by its system, not by its label: the scores file of one
  // blob is the same bytes whatever comparison names it.
  protected async systemRun(): Promise<Run> {
    const read = await git(this.root, ['cat-file', 'blob', this.blob]);
    if (read.exitCode !== 0) throw new ExitError('git cat-file', read);
    return parseRun(`${this.#at}:${this.#path}`, read.stdout, this.system);
  }
}

// A past operand whose revision holds its run's speed record too, by the hash
// of its blob, and the revision and the path that name it in an error.
class RecordedPast extends Past implements RecordedOperand {
  readonly speedBlob: string;
  readonly #speedFile: string;

  constructor(
    root: string,
    ref: { readonly system: string; readonly at: string },
    path: string,
    blob: string,
    speed: { readonly path: string; readonly blob: string },
  ) {
    super(root, ref, path, blob);
    this.speedBlob = speed.blob;
    this.#speedFile = `${ref.at}:${speed.path}`;
  }

  async run(): Promise<Run> {
    return renamed(await this.systemRun(), this.label);
  }

  async speed(): Promise<SpeedFile> {
    const read = await git(this.root, ['cat-file', 'blob', this.speedBlob]);
    if (read.exitCode !== 0) throw new ExitError('git cat-file', read);
    return SpeedFile.parse(this.#speedFile, read.stdout);
  }
}

// The operands of a comparison, in the order of its design, each list typed
// once by resolveOperands.
type Operands = {
  readonly all: readonly Operand[];
  readonly now: readonly Now[];
  // Each scored by a stage of its own.
  readonly past: readonly Past[];
  // The label of each past operand with its blob: a revision that moves with
  // no change of the run file changes nothing.
  readonly pins: { readonly [label: string]: JsonValue };
  readonly recording: Recording;
};

// Only report reads the speed records, so a revision that lacks one blocks the
// report and not the comparison.
type Recording =
  | {
      readonly kind: 'recorded';
      readonly all: readonly RecordedOperand[];
      // The label of each past operand with the blob of its speed record.
      readonly pins: { readonly [label: string]: JsonValue };
    }
  | { readonly kind: 'unrecorded'; readonly error: MissingSpeedRecordError };

// When the revision of a past operand lacks its run file, the comparison is
// unresolved: its compare and report stages are blocked, it declares no
// stage, and every other stage of the root still plans and runs.
type Resolution =
  | { readonly kind: 'resolved'; readonly operands: Operands }
  | { readonly kind: 'unresolved'; readonly error: UnresolvedOperandError };

// Each past operand resolves to the blob of its run file at its revision,
// so a stage reads what its definition holds.
export async function resolveOperands(
  root: string,
  { file, comparison, evaluation }: LoadedComparison,
  paths: Paths,
  under: (path: string) => string,
): Promise<Resolution> {
  const all: Operand[] = [];
  const now: Now[] = [];
  const past: Past[] = [];
  const recorded: RecordedOperand[] = [];
  const recordedPast: RecordedPast[] = [];
  const unresolved: UnresolvedOperand[] = [];
  const unrecordedSpeeds: UnresolvedOperand[] = [];
  for (const ref of ComparisonDesign.from(comparison.design).systems) {
    if (typeof ref === 'string') {
      const operand = new Now(ref);
      all.push(operand);
      now.push(operand);
      recorded.push(operand);
      continue;
    }
    const path = under(paths.run(ref.system));
    const blob = await blobAt(root, ref.at, path);
    if (blob === undefined) {
      unresolved.push({ label: operandLabel(ref), at: ref.at, path });
      continue;
    }
    const speedPath = under(paths.speed(ref.system));
    const speedBlob = await blobAt(root, ref.at, speedPath);
    if (speedBlob === undefined) {
      const operand = new Past(root, ref, path, blob);
      all.push(operand);
      past.push(operand);
      unrecordedSpeeds.push({
        label: operand.label,
        at: ref.at,
        path: speedPath,
      });
      continue;
    }
    const operand = new RecordedPast(root, ref, path, blob, {
      path: speedPath,
      blob: speedBlob,
    });
    all.push(operand);
    past.push(operand);
    recorded.push(operand);
    recordedPast.push(operand);
  }
  const [first, ...more] = unresolved;
  if (first !== undefined)
    return {
      kind: 'unresolved',
      error: new UnresolvedOperandError(file, [first, ...more]),
    };
  const [missing, ...moreMissing] = unrecordedSpeeds;
  return {
    kind: 'resolved',
    operands: {
      all,
      now,
      past,
      pins: Object.fromEntries(
        past.map((operand) => [operand.label, operand.blob] as const),
      ),
      recording:
        missing === undefined
          ? {
              kind: 'recorded',
              all: recorded,
              pins: Object.fromEntries(
                recordedPast.map(
                  (operand) => [operand.label, operand.speedBlob] as const,
                ),
              ),
            }
          : {
              kind: 'unrecorded',
              error: new MissingSpeedRecordError(
                [unrecorded(missing), ...moreMissing.map(unrecorded)],
                evaluation.name,
              ),
            },
    },
  };
}

// The blob of a file at a revision, or undefined when the revision lacks it.
async function blobAt(
  root: string,
  at: string,
  path: string,
): Promise<string | undefined> {
  const resolved = await git(root, [
    'rev-parse',
    '--verify',
    '--quiet',
    '--end-of-options',
    `${at}:./${path}`,
  ]);
  if (resolved.exitCode === 1) return undefined;
  if (resolved.exitCode !== 0) throw new ExitError('git rev-parse', resolved);
  return resolved.stdout.trim();
}

function unrecorded({ at, path }: UnresolvedOperand): string {
  return `the revision ${at} has no ${path}`;
}

// timedLog takes the samples of the run that its scores are of, by name.
function renamed(run: Run, name: string): Run {
  return new Run(
    new Map([...run.queries].map((query) => [query, run.ranked(query)])),
    { name },
  );
}
