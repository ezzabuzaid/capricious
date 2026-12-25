import { glob, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';

import {
  type ComparisonResult,
  type DecisionResult,
  JsonDecision,
  JsonVerdicts,
  type Run,
  type RunScores,
  TrecRes,
  TrecRun,
} from '@zukhruf/evals/ranking';
import { isErrno } from '@zukhruf/fs';
import type { JsonValue } from '@zukhruf/incremental';
import { z } from 'zod';

import { type Judgments, JudgmentsFile } from '@capricious/assessor';
import { timedLog } from '@capricious/report';
import { type RunSpeed, SpeedRecord } from '@capricious/run';

import { FileContentError, MissingSpeedRecordError } from './errors.ts';

// An error class that a format refuses its text with.
type Refusal = abstract new (...args: never[]) => Error;

// evals and run refuse a text by the line or the JSON path, with no file: a
// refusal of the classes named becomes a FileContentError that names the file.
function fromFile<T>(
  file: string,
  build: () => T,
  ...refusals: readonly [Refusal, ...Refusal[]]
): T {
  try {
    return build();
  } catch (error) {
    if (
      Error.isError(error) &&
      refusals.some((refusal) => error instanceof refusal)
    )
      throw new FileContentError(file, { cause: error });
    throw error;
  }
}

export function shown(path: string): string {
  return relative(process.cwd(), path);
}

export async function readRun(path: string, system: string): Promise<Run> {
  return parseRun(shown(path), await readFile(path, 'utf8'), system);
}

// The run stage tags each line with the system's key, so TrecRun refuses a
// line of another tag, as it refuses a bad line.
export function parseRun(file: string, trec: string, system: string): Run {
  return fromFile(
    file,
    () => new TrecRun().parse(trec, { name: system }),
    RangeError,
    SyntaxError,
  );
}

// A scores file holds trec_eval -q text, each value a full double.
export async function writeScores(
  path: string,
  scores: RunScores,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, new TrecRes().stringify(scores));
}

export async function readScores(path: string): Promise<RunScores> {
  const text = await readFile(path, 'utf8');
  return fromFile(shown(path), () => new TrecRes().parse(text), RangeError);
}

export async function readVerdicts(path: string): Promise<ComparisonResult> {
  const text = await readFile(path, 'utf8');
  return fromFile(
    shown(path),
    () => new JsonVerdicts().parse(text),
    SyntaxError,
  );
}

// A run's speed record, and the file that names it in an error.
export class SpeedFile {
  readonly #file: string;
  readonly #record: RunSpeed;

  private constructor(file: string, record: RunSpeed) {
    this.#file = file;
    this.#record = record;
  }

  static parse(file: string, text: string): SpeedFile {
    return new SpeedFile(
      file,
      fromFile(file, () => new SpeedRecord().parse(text), SyntaxError),
    );
  }

  // The log of the run that the record times, with its scores; timedLog
  // refuses a record that does not fit the run.
  log(
    scores: RunScores,
    run: Run,
    createdAt: Date,
  ): ReturnType<typeof timedLog> {
    return fromFile(
      this.#file,
      () => timedLog(scores, run, this.#record, createdAt),
      RangeError,
    );
  }
}

export async function readSpeed(
  path: string,
  evaluation: string,
): Promise<SpeedFile> {
  const file = shown(path);
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (isErrno(error, 'ENOENT'))
      throw new MissingSpeedRecordError([`${file} does not exist`], evaluation);
    throw error;
  }
  return SpeedFile.parse(file, text);
}

// What a decision's record holds beside evals' JsonDecision (ADR 0007): the
// collection and the split as declared, the split's key, the declaration and
// the queries it confirmed, the commit that HEAD was at, the splits of the
// data that had scores before it, the keys of the lost records that the
// decision accepted, and the digest of the record without the digest.
const confirmation = z.strictObject({
  collection: z.string(),
  split: z.string(),
  snapshot: z.custom<JsonValue>(
    (value) => z.json().safeParse(value).success,
    'is not JSON',
  ),
  declaration: z.string(),
  queries: z.array(z.string()),
  commit: z.string().nullable(),
  foreknowledge: z.array(z.string()),
  lost: z.tuple([z.string()], z.string()).readonly().optional(),
  digest: z.string(),
});

export type ConfirmationRecord = DecisionResult & {
  readonly confirmation: z.infer<typeof confirmation>;
};

export async function readConfirmation(
  path: string,
): Promise<ConfirmationRecord> {
  return parseConfirmation(await readFile(path, 'utf8'), shown(path));
}

// evals' JsonDecision reads its own keys and leaves capricious's out, which
// zod reads; its refusal is a SyntaxError, as JsonDecision's is.
export function parseConfirmation(
  text: string,
  source: string,
): ConfirmationRecord {
  return fromFile(
    source,
    () => {
      const result = new JsonDecision().parse(text);
      const fields = z
        .looseObject({ confirmation })
        .safeParse(JSON.parse(text));
      if (!fields.success)
        throw new SyntaxError(z.prettifyError(fields.error), {
          cause: fields.error,
        });
      return { ...result, confirmation: fields.data.confirmation };
    },
    SyntaxError,
  );
}

// Each judgments file of a folder, but a batch's record that an earlier version
// left there: score and agreement can read the folder before a judge moves the
// record out. In the order of the names that the working directory gives them,
// which a refusal to read one names.
export async function readJudgments(folder: string): Promise<{
  readonly sources: readonly string[];
  readonly judgments: readonly Judgments<number>[];
}> {
  const sources = (
    await Array.fromAsync(
      glob(join(folder, '*.json'), {
        exclude: [join(folder, '*.batch.json')],
      }),
    )
  ).toSorted((one, other) => (shown(one) < shown(other) ? -1 : 1));
  const judgments = await Promise.all(
    sources.map((source) => new JudgmentsFile(shown(source)).read()),
  );
  return { sources, judgments };
}

// The runs of the systems named, not every file of
// runs/<collection>/<split>/: the evaluations of a collection share that
// folder.
export async function readRuns(
  systems: readonly string[],
  paths: { run(system: string): string },
): Promise<Run[]> {
  return Promise.all(
    systems.map((system) => readRun(paths.run(system), system)),
  );
}
