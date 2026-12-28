import { type Stats, constants } from 'node:fs';
import {
  access,
  glob,
  lstat,
  mkdir,
  readFile,
  stat,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, parse, relative, resolve, sep } from 'node:path';

import {
  type ComparisonResult,
  type DecisionResult,
  JsonDecision,
  JsonVerdicts,
  RefusedDataError,
  type Run,
  type RunScores,
  TrecRes,
  TrecRun,
} from '@zukhruf/evals/ranking';
import { isErrno, isMissingFileError } from '@zukhruf/fs';
import type { JsonValue } from '@zukhruf/incremental';
import { z } from 'zod';

import { type Judgments, JudgmentsFile } from '@capricious/assessor';
import { timedLog } from '@capricious/report';
import { type RunSpeed, SpeedRecord } from '@capricious/run';

import type { HiddenFolder } from './confirmation-ledger.ts';
import { FileContentError, MissingSpeedRecordError } from './errors.ts';
import type { Paths } from './paths.ts';
import {
  type ComparedSlice,
  type SliceSize,
  comparedSlices,
  confirmedSlices,
  sliceSize,
} from './slice-schemas.ts';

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

// What an output holds, as a refusal names it.
type Held = 'record' | 'run' | 'journal' | 'scores' | 'judgments';

// Why an output cannot be read or written: what hides a folder of records, or
// something that is no folder where one goes, a folder, or a pipe or a socket,
// where a file goes, or a folder that the user has no permission to write in.
type Obstruction = {
  readonly path: string;
  readonly why:
    HiddenFolder['why'] | 'no-folder' | 'folder' | 'no-file' | 'unwritable';
};

// A file or a folder under the outDir that a stage reads or writes, and the one
// question whether it can. It looks before the act, as the systems of a stage
// run, and can cost money, before their first output is written. Renew: a stage
// reads the file, and the stage before it writes it again when it is stale.
export class OutputPlace {
  readonly #path: string;
  readonly #kind: 'file' | 'folder';
  readonly #use: 'read' | 'write' | 'renew';
  readonly #holds: Held;

  constructor({
    path,
    kind,
    use,
    holds,
  }: {
    readonly path: string;
    readonly kind: 'file' | 'folder';
    readonly use: 'read' | 'write' | 'renew';
    readonly holds: Held;
  }) {
    this.#path = resolve(path);
    this.#kind = kind;
    this.#use = use;
    this.#holds = holds;
  }

  noFolder(): string {
    return `is no folder, so it can hold no ${this.#holds}: move it away`;
  }

  // What hides the entries at some paths, and what brings them into sight.
  hiding(
    why: HiddenFolder['why'],
    paths: string,
  ): { readonly state: string; readonly way: string } {
    switch (why) {
      case 'no-permission':
        return {
          state: `you have no permission to read ${paths}`,
          way: 'give yourself the permission',
        };
      case 'link-loop':
        return {
          state: `a link that leads to itself, or through too many links, is in place of ${paths}`,
          way: 'correct the link',
        };
      case 'link-to-nothing': {
        const holds = this.#holds;
        const were =
          holds === 'scores' || holds === 'judgments' ? 'were' : 'was';
        return {
          state: `a link that leads to nothing is in place of ${paths}`,
          way: `bring back what the link leads to, or delete the link when no ${holds} ${were} behind it`,
        };
      }
      case 'too-long':
        return {
          state: `a name or a path that is too long for the system leads to ${paths}`,
          way: 'make it shorter',
        };
      case 'no-answer':
        return {
          state: `the disk does not answer for ${paths}`,
          way: 'connect or repair the disk',
        };
      case 'replaced':
        return {
          state: `during the read, something else took the place of ${paths}`,
          way: 'run the command again',
        };
      default:
        return {
          state: `the system gives ${why} for ${paths}`,
          way: 'put its cause right',
        };
    }
  }

  // Undefined when nothing is in the way, and when nothing is there. Named
  // gives the path that the line begins with.
  async refusal(
    named: (path: string) => string,
  ): Promise<FileContentError | undefined> {
    const now = await this.#onTheWay();
    return typeof now === 'object' ? this.#refused(now, named) : undefined;
  }

  // The error of a read that failed: as it is when nothing is there, which only
  // an ENOENT with nothing in the way says, else one line with its cause.
  async unread(error: unknown): Promise<unknown> {
    const now = await this.#onTheWay();
    if (isErrno(error, 'ENOENT') && now === 'nothing') return error;
    return this.#refused(
      typeof now === 'object'
        ? now
        : { path: this.#path, why: whyHidden(error) },
      shown,
      error,
    );
  }

  // The error of a write that failed: one line when something is in the way,
  // else as it is.
  async unwritten(error: unknown): Promise<unknown> {
    return (await this.refusal(shown)) ?? error;
  }

  // What is on the way to the place now: the first obstruction, nothing from
  // some point on, or an entry at its path.
  async #onTheWay(): Promise<Obstruction | 'nothing' | 'an-entry'> {
    let above = parse(this.#path).root;
    for (const path of entriesTo(this.#path)) {
      const there = await entryAt(path);
      const isFile = this.#kind === 'file' && path === this.#path;
      // The write of a run file replaces the link. The write of a scores file
      // goes through it, so its failure stays as it is (#11118).
      const isReplaced =
        isFile &&
        this.#use !== 'read' &&
        there.kind === 'hidden' &&
        there.why === 'link-to-nothing';
      if (there.kind === 'nothing' || isReplaced)
        return this.#use === 'write'
          ? ((await unpermitted(above, 'unwritable')) ?? 'nothing')
          : 'nothing';
      if (there.kind === 'hidden') return { path, why: there.why };
      if (isFile) {
        if (there.kind === 'folder') return { path, why: 'folder' };
        // The read of a journal waits for the writer of a pipe.
        if (there.kind === 'other' && this.#holds === 'journal')
          return { path, why: 'no-file' };
        break;
      }
      if (there.kind !== 'folder') return { path, why: 'no-folder' };
      above = path;
    }
    return (
      (this.#use === 'write'
        ? await unpermitted(above, 'unwritable')
        : await unpermitted(this.#path, 'no-permission')) ?? 'an-entry'
    );
  }

  #refused(
    { path, why }: Obstruction,
    named: (path: string) => string,
    cause?: unknown,
  ): FileContentError {
    return new FileContentError(named(path), {
      cause: new Error(this.#reason(path, why), { cause }),
    });
  }

  #reason(path: string, why: Obstruction['why']): string {
    switch (why) {
      case 'no-folder':
        return this.noFolder();
      case 'no-file':
        return `is no regular file, so it can hold no ${this.#holds}: move it away`;
      case 'folder':
        return `is a folder, where a ${this.#holds} file goes: move it away`;
      case 'unwritable':
        return 'you have no permission to write in this folder: give yourself the permission';
      default: {
        const isFile = this.#kind === 'file' && path === this.#path;
        const { state, way } = this.hiding(
          why,
          isFile ? 'this file' : 'this folder',
        );
        return `${state}: ${way}`;
      }
    }
  }
}

export async function firstRefusal(
  places: Iterable<OutputPlace>,
  named: (path: string) => string,
): Promise<FileContentError | undefined> {
  for (const place of places) {
    const refusal = await place.refusal(named);
    if (refusal !== undefined) return refusal;
  }
  return undefined;
}

export function runFolders(
  { run, journals }: Pick<Paths, 'run' | 'journals'>,
  system: string,
): readonly OutputPlace[] {
  return [
    new OutputPlace({
      path: dirname(run(system)),
      kind: 'folder',
      use: 'write',
      holds: 'run',
    }),
    new OutputPlace({
      path: journals.folder,
      kind: 'folder',
      use: 'write',
      holds: 'journal',
    }),
  ];
}

// Each entry on the way from the root of the disk to a path, and the path.
function entriesTo(path: string): string[] {
  const { root } = parse(path);
  const names = path.slice(root.length).split(sep);
  return names.map((_, at) => join(root, ...names.slice(0, at + 1)));
}

type Entry =
  | { readonly kind: 'nothing' | 'folder' | 'file' | 'other' }
  | { readonly kind: 'hidden'; readonly why: HiddenFolder['why'] };

// What is at a path, a link as what it leads to.
async function entryAt(path: string): Promise<Entry> {
  let entry: Stats;
  try {
    entry = await lstat(path);
  } catch (error) {
    if (isErrno(error, 'ENOENT')) return { kind: 'nothing' };
    return { kind: 'hidden', why: whyHidden(error) };
  }
  if (entry.isSymbolicLink())
    try {
      entry = await stat(path);
    } catch (error) {
      const why = isMissingFileError(error)
        ? 'link-to-nothing'
        : whyHidden(error);
      return { kind: 'hidden', why };
    }
  if (entry.isDirectory()) return { kind: 'folder' };
  return { kind: entry.isFile() ? 'file' : 'other' };
}

async function unpermitted(
  path: string,
  why: 'unwritable' | 'no-permission',
): Promise<Obstruction | undefined> {
  try {
    await access(
      path,
      why === 'unwritable' ? constants.W_OK | constants.X_OK : constants.R_OK,
    );
    return undefined;
  } catch (error) {
    const hidden = whyHidden(error);
    return { path, why: hidden === 'no-permission' ? why : hidden };
  }
}

// The codes of unwrittenCodes in confirmation-ledger.ts, so that one cause has
// one line wherever a command meets it.
const hiddenCodes: ReadonlyMap<string, HiddenFolder['why']> = new Map([
  ['EACCES', 'no-permission'],
  ['EPERM', 'no-permission'],
  ['ELOOP', 'link-loop'],
  ['ENAMETOOLONG', 'too-long'],
  ['EIO', 'no-answer'],
  ['ESTALE', 'no-answer'],
  ['ENOTCONN', 'no-answer'],
  ['ETIMEDOUT', 'no-answer'],
  ['EHOSTDOWN', 'no-answer'],
]);

// Why an error of the file system leaves open what is at its path. ENOENT,
// ENOTDIR and EISDIR say that it is not what it was a moment ago.
function whyHidden(error: unknown): HiddenFolder['why'] {
  if (isMissingFileError(error) || isErrno(error, 'EISDIR')) return 'replaced';
  for (const [code, why] of hiddenCodes) if (isErrno(error, code)) return why;
  if (Error.isError(error) && 'syscall' in error && 'code' in error) {
    const { code } = error;
    if (typeof code === 'string' && isSystemCode(code)) return code;
  }
  throw error;
}

function isSystemCode(code: string): code is `E${string}` {
  return code.startsWith('E');
}

// O_NONBLOCK: the open of a pipe waits for no writer.
async function readText(path: string, holds: Held): Promise<string> {
  try {
    return await readFile(path, {
      encoding: 'utf8',
      flag: constants.O_RDONLY | constants.O_NONBLOCK,
    });
  } catch (error) {
    throw await new OutputPlace({
      path,
      kind: 'file',
      use: 'read',
      holds,
    }).unread(error);
  }
}

export function shown(path: string): string {
  return relative(process.cwd(), path) || '.';
}

export async function readRun(path: string, system: string): Promise<Run> {
  return parseRun(shown(path), await readText(path, 'run'), system);
}

// The run stage tags each line with the system's key, so TrecRun refuses a
// line of another tag, as it refuses a bad line. A key that is no run name is
// an argument that Run refuses, with a RangeError.
export function parseRun(file: string, trec: string, system: string): Run {
  return fromFile(
    file,
    () => new TrecRun().parse(trec, { name: system }),
    RefusedDataError,
    RangeError,
  );
}

// A scores file holds trec_eval -q text, each value a full double.
export async function writeScores(
  path: string,
  scores: RunScores,
): Promise<void> {
  try {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, new TrecRes().stringify(scores));
  } catch (error) {
    throw await new OutputPlace({
      path,
      kind: 'file',
      use: 'write',
      holds: 'scores',
    }).unwritten(error);
  }
}

export async function readScores(path: string): Promise<RunScores> {
  const text = await readText(path, 'scores');
  return fromFile(
    shown(path),
    () => new TrecRes().parse(text),
    RefusedDataError,
  );
}

// How much of the split a slice holds, or why it has no score, beside its
// scores files.
export async function writeSliceSize(
  path: string,
  size: SliceSize,
): Promise<void> {
  const held: SliceSize =
    size.kind === 'scored'
      ? { kind: size.kind, counts: size.counts }
      : { kind: size.kind, reason: size.reason };
  await writeFile(path, `${JSON.stringify(held, null, 2)}\n`);
}

export async function readSliceSize(path: string): Promise<SliceSize> {
  const text = await readText(path, 'scores');
  return fromFile(
    shown(path),
    () => parsed(sliceSize, JSON.parse(text)),
    SyntaxError,
  );
}

function parsed<T>(schema: z.ZodType<T>, value: unknown): T {
  const read = schema.safeParse(value);
  if (read.success) return read.data;
  throw new SyntaxError(z.prettifyError(read.error), { cause: read.error });
}

// evals' result, and the slices of the comparison's evaluation, which evals'
// JsonVerdicts leaves out of what it reads.
export type SlicedVerdicts = {
  readonly result: ComparisonResult;
  readonly slices: readonly ComparedSlice[];
};

// No key with no slice, so such a comparison keeps the bytes of its file.
export async function writeVerdicts(
  path: string,
  { result, slices }: SlicedVerdicts,
): Promise<void> {
  const text = new JsonVerdicts().stringify(result);
  await writeFile(
    path,
    slices.length === 0
      ? text
      : `${JSON.stringify({ ...JSON.parse(text), slices }, null, 2)}\n`,
  );
}

export async function readVerdicts(path: string): Promise<SlicedVerdicts> {
  const text = await readFile(path, 'utf8');
  return fromFile(
    shown(path),
    () => ({
      result: new JsonVerdicts().parse(text),
      slices:
        parsed(
          z.looseObject({ slices: comparedSlices.optional() }),
          JSON.parse(text),
        ).slices ?? [],
    }),
    RefusedDataError,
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
    text = await readText(path, 'run');
  } catch (error) {
    if (isErrno(error, 'ENOENT'))
      throw new MissingSpeedRecordError([`${file} does not exist`], evaluation);
    throw error;
  }
  return SpeedFile.parse(file, text);
}

// What a decision's record holds beside evals' JsonDecision (ADR 0007): the
// collection and the split as declared, the split's key, the declaration and
// the queries it confirmed (HeldQueries), the commit that HEAD was at, the
// splits of the data that had scores before it, the keys of the lost records
// that the decision accepted, the slices that its evaluation declared (none in
// a record with no such key), and the digest of the record without the digest.
const confirmation = z.strictObject({
  collection: z.string(),
  split: z.string(),
  snapshot: z.custom<JsonValue>(
    (value) => z.json().safeParse(value).success,
    'is not JSON',
  ),
  declaration: z.string(),
  queries: z.array(z.string()),
  queryIds: z.array(z.string()),
  queryColumns: z.array(z.string()).readonly().nullable(),
  commit: z.string().nullable(),
  foreknowledge: z.array(z.string()),
  lost: z.tuple([z.string()], z.string()).readonly().optional(),
  slices: confirmedSlices.optional(),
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

// evals' JsonDecision reads its own keys, refused with a RefusedDataError, and
// leaves capricious's out, which zod reads, refused with a SyntaxError.
export function parseConfirmation(
  text: string,
  source: string,
): ConfirmationRecord {
  return fromFile(
    source,
    () => {
      const result = new JsonDecision().parse(text);
      const fields = parsed(z.looseObject({ confirmation }), JSON.parse(text));
      return { ...result, confirmation: fields.confirmation };
    },
    RefusedDataError,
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
