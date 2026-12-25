import { hash } from 'node:crypto';
import { mkdir, opendir, readFile, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import {
  type DecisionResult,
  JsonDecision,
  type RunScores,
  decideRuns,
} from '@zukhruf/evals/ranking';
import { createExclusive, durableWrite, isErrno } from '@zukhruf/fs';
import type { JsonValue } from '@zukhruf/incremental';
import { ExitError } from '@zukhruf/process';
import type { QueryType } from '@zukhruf/retrieval';
import canonicalize from 'canonicalize';
import { z } from 'zod';

import { makeDurableFolder } from '@capricious/assessor';
import {
  DeclarationError,
  type Evaluation,
  type LoadCollection,
  systemTopics,
} from '@capricious/declarations';
import type {
  LoadedDecision,
  LoadedEvaluation,
} from '@capricious/declarations/loaders';

import type { CollectionJudge } from './collection-judge.ts';
import {
  Confirmations,
  type Confirmed,
  type Confirming,
  type Damaged,
  type Place,
} from './declared.ts';
import {
  ChangeNotSetError,
  FileContentError,
  PendingRequestsError,
  SpentSplitError,
} from './errors.ts';
import type { Emit, StagesEvent } from './events.ts';
import {
  type ConfirmationRecord,
  parseConfirmation,
  readScores,
} from './files.ts';
import { readRuns } from './files.ts';
import { git } from './git.ts';
import type { DecisionSplit, HeldOut } from './held-out.ts';
import {
  type JudgeStage,
  grading,
  judgeStageName,
  pendingRequests,
  settleEarlier,
} from './judge-stage.ts';
import {
  CollectionJudgePaths,
  DecisionPaths,
  Paths,
  posixPath,
} from './paths.ts';
import {
  evaluateRuns,
  filledCollection,
  unjudgedWarnings,
} from './score-stage.ts';
import { stageNames } from './stage-names.ts';

// Settles the journal of the split's judge, scores the baseline's and the
// change's runs of the split, decides with evals' decideRuns, and writes the
// record. A refusal writes no record, so a failed run spends nothing.
export async function confirmSplit(
  root: string,
  { decision, loaded, split, change }: Confirming,
  {
    paths,
    record,
    outDir,
    evaluations,
    collectionJudge,
    heldOut,
    confirmed,
    collectionKey,
    declaration,
    loadCollection,
    emit,
  }: {
    readonly paths: Paths;
    readonly record: string;
    readonly outDir: string;
    readonly evaluations: readonly LoadedEvaluation[];
    // The judge of the split, which each decision that holds it out shares; an
    // evaluation with no judge has none.
    readonly collectionJudge: CollectionJudge | undefined;
    readonly heldOut: HeldOut;
    readonly confirmed: Confirmations;
    readonly collectionKey: JsonValue;
    readonly declaration: string;
    readonly loadCollection: LoadCollection;
    readonly emit: Emit<StagesEvent>;
  },
): Promise<void> {
  const commit = await headCommit(root);
  const { confirm, test } = decision.decision;
  const { measures } = loaded.evaluation;
  const { snapshot, topics } = await systemTopics(
    loaded.evaluation.collection,
    split,
    loadCollection,
  );
  const queries = queryDigests(topics.queries);
  const { found, unreadable } = await everyRecord(root);
  const own = spentBy(found, {
    collection: loaded.collection.name,
    split,
    declaration,
    queries,
  });
  const damaged = damagedRecord(unreadable, heldOut, { decision, split }, own);
  if (damaged !== undefined) throw damaged;
  if (own !== undefined) {
    const settled = confirmedBy(decision, split, own);
    confirmed.add(settled);
    emit({ type: 'confirmed', confirmed: settled });
    await restore(record, own.text, emit);
    return;
  }
  // The record is final and its split then has no judge stage, so a grade that
  // is paid already counts now or never. Here, as the engine holds the root's
  // file lock while a stage runs: no judge is at work on the journal. The
  // replies of a recorded batch are the judge's to settle. Each pair that its
  // stage pools counts, one that another decision's change brought in too: a
  // measure such as nDCG reads every grade of a query. A batch that none of
  // them waits for, as a judge that was changed and changed back leaves one,
  // refuses nothing, as the judge would not read it either.
  if (collectionJudge !== undefined) {
    const stage = grading(collectionJudge);
    const judgePaths = CollectionJudgePaths.from(outDir, collectionJudge);
    const files = stage.files(judgePaths);
    if (files.recorded) {
      const requests = await waitingPairs(stage, judgePaths, loadCollection);
      if (requests !== 0)
        throw new PendingRequestsError(
          judgeStageName(stage),
          { kind: 'before-confirm', requests },
          { command: stage.command, name: stage.on.askedBy },
        );
    }
    await settleEarlier(stage, files, emit);
  }
  const collection = await filledCollection(
    loaded,
    split,
    outDir,
    loadCollection,
    emit,
  );
  const runs = await readRuns([confirm.baseline, change], paths);
  const { evaluated, unjudged } = evaluateRuns(
    loaded.evaluation,
    collection,
    runs,
  );
  // The record is final, so a later grade changes nothing in it.
  unjudgedWarnings(unjudged, {
    kind: loaded.judge === undefined ? 'no-judge' : 'judge-before-confirm',
    evaluation: loaded.name,
  }).forEach(emit);
  let result: DecisionResult;
  try {
    result = decideRuns(
      {
        name: decision.name,
        evaluation: loaded.name,
        baseline: confirm.baseline,
        change,
        rule: confirm.rule,
        test,
      },
      evaluated,
      measures,
    );
  } catch (error) {
    // The loader refuses each other RangeError of decideRuns; a relative
    // margin of a measure whose baseline mean is not above 0 needs the
    // scores.
    if (error instanceof RangeError)
      throw new DeclarationError(
        decision.file,
        [`confirm.rule: ${error.message}`],
        { cause: error },
      );
    throw error;
  }
  // In the order of the keys of evals' JsonDecision.
  const written: ConfirmationRecord = {
    ...new JsonDecision().parse(new JsonDecision().stringify(result)),
    confirmation: {
      collection: loaded.collection.name,
      split,
      snapshot: collectionKey,
      declaration,
      queries,
      commit,
      foreknowledge: await foreknowledge(outDir, evaluations, {
        snapshot,
        splits: loaded.evaluation.collection.splits,
        queries,
        found,
      }),
    },
  };
  // Durable, as this record alone says that the split is spent until it is
  // committed: a lost one would let another declaration confirm the split.
  await makeDurableFolder(dirname(record));
  await durableWrite(record, `${JSON.stringify(written, null, 2)}\n`, {
    clock: globalThis,
  });
  emit({ type: 'record-written', path: record });
}

// Undefined when a run that the judge stage pools is not on disk: only the runs
// of its own decision are upstream of a confirm stage.
async function waitingPairs(
  stage: JudgeStage,
  paths: CollectionJudgePaths,
  loadCollection: LoadCollection,
): Promise<number | undefined> {
  // filledCollection gives the same warnings.
  const silent = () => undefined;
  try {
    return await pendingRequests(stage, paths, loadCollection, silent);
  } catch (error) {
    if (isErrno(error, 'ENOENT')) return undefined;
    throw error;
  }
}

// The stage's own record, when the confirmation it found is not at its path
// (only git holds it, or another root or outDir does): the same bytes, so no
// new confirmation, and the stage's output is there again. A file at the path
// stays as it is.
async function restore(
  record: string,
  text: string,
  emit: Emit<StagesEvent>,
): Promise<void> {
  await mkdir(dirname(record), { recursive: true });
  if (await createExclusive(record, text, { clock: globalThis }))
    emit({ type: 'record-restored', path: record });
}

// A split is spent by the queries it holds, whatever its name: each is the
// SHA-256 of the canonical JSON of its id and its value, cut to 16 hex
// digits, so a record lists them all and stays small.
function queryDigests(queries: ReadonlyMap<string, QueryType>): string[] {
  return [...queries]
    .map(([id, query]) =>
      hash('sha256', canonicalJson(wellFormed([id, query])), 'hex').slice(
        0,
        16,
      ),
    )
    .toSorted();
}

// canonicalize refuses a lone surrogate, which a cut emoji leaves in a text;
// toWellFormed puts U+FFFD in its place, as a UTF-8 file of the text would.
function wellFormed(value: unknown): unknown {
  if (typeof value === 'string') return value.toWellFormed();
  if (Array.isArray(value)) return value.map(wellFormed);
  if (typeof value !== 'object' || value === null) return value;
  if ('toJSON' in value && typeof value.toJSON === 'function')
    return wellFormed(Reflect.apply(value.toJSON, value, []));
  return Object.fromEntries(
    Object.entries(value).map(([key, each]) => [
      key.toWellFormed(),
      wellFormed(each),
    ]),
  );
}

function digest(bytes: string | Buffer): string {
  return `sha256:${hash('sha256', bytes, 'hex')}`;
}

// RFC 8785, as the engine hashes a definition: a comment, a reflow or another
// order of keys is the same value.
function canonicalJson(value: unknown): string {
  const text = canonicalize(value);
  if (text === undefined)
    throw new TypeError('canonicalize got undefined, which has no JSON');
  return text;
}

// The record of a confirmed split, read in full only to be shown: a record
// that this version cannot read names its commit and path, and stays final.
export function confirmedRecord({
  place,
  text,
}: Confirmed): ConfirmationRecord {
  return parseConfirmation(
    text,
    place.kind === 'commit' ? `${place.commit}:${place.path}` : place.path,
  );
}

// The commit that HEAD names, or null in a repository with no commit yet.
async function headCommit(root: string): Promise<string | null> {
  const resolved = await git(root, [
    'rev-parse',
    '--verify',
    '--quiet',
    'HEAD',
  ]);
  if (resolved.exitCode === 1) return null;
  if (resolved.exitCode !== 0) throw new ExitError('git rev-parse', resolved);
  return resolved.stdout.trim();
}

// The held-out splits that a record of their own declaration and their
// split's key confirmed. Neither needs the split's data: the declaration is
// the decision's, and the key is the one that held the split out. So one
// search of git and disk, made only when a decision's change is set, finds
// them all; the oldest record is the confirmation.
export async function findConfirmed(
  root: string,
  decisions: readonly LoadedDecision[],
  heldOut: HeldOut,
): Promise<Confirmations> {
  const declaring = decisions.flatMap((decision) => {
    const { change, splits } = decision.decision.confirm;
    if (change === undefined) return [];
    return splits.map((split) => ({
      decision,
      split,
      declaration: declarationHash(decision, change, split),
      key: heldOut.key(decision.evaluation.evaluation.collection, split),
    }));
  });
  if (declaring.length === 0) return new Confirmations([], []);
  const { found, unreadable } = await everyRecord(root);
  const confirmed: Confirmed[] = [];
  const damaged: Damaged[] = [];
  for (const { decision, split, declaration, key } of declaring) {
    const first = found.find(
      ({ confirmation }) =>
        confirmation.declaration === declaration &&
        key !== undefined &&
        canonicalJson(confirmation.snapshot) === canonicalJson(key),
    );
    const reason = damagedRecord(
      unreadable,
      heldOut,
      { decision, split },
      first,
    );
    if (reason !== undefined) damaged.push({ decision, split, reason });
    else if (first !== undefined)
      confirmed.push(confirmedBy(decision, split, first));
  }
  return new Confirmations(confirmed, damaged);
}

// A file that does not read, at the path of a declared decision's record of
// this split's data, may say that the data is spent, under any outDir. It
// blocks each decision that holds the data out but one whose own record reads:
// that result is final.
function damagedRecord(
  unreadable: readonly string[],
  heldOut: HeldOut,
  { decision, split }: DecisionSplit,
  own: FoundRecord | undefined,
): FileContentError | undefined {
  if (own !== undefined && !unreadable.includes(own.place.path))
    return undefined;
  const same = heldOut.same(decision.evaluation.evaluation.collection, split);
  const file = unreadable.find((path) =>
    same.some((each) =>
      path.endsWith(`decisions/${each.decision.name}/${each.split}.json`),
    ),
  );
  if (file === undefined) return undefined;
  return new FileContentError(file, {
    cause: new SyntaxError(
      'does not read as a decision record, and may say that a held-out split is spent, so never delete it: restore it from git or a backup; if neither holds it, confirm on a new held-out split',
    ),
  });
}

function confirmedBy(
  decision: LoadedDecision,
  split: string,
  { place, text }: FoundRecord,
): Confirmed {
  return {
    decision,
    split,
    stage: stageNames.confirm(decision.name, split),
    place,
    text,
  };
}

// A record that confirmed queries, where it is, and its text.
type FoundRecord = z.infer<typeof recorded> & {
  readonly place: Place;
  readonly text: string;
};

// The records that read, and the path from the repository's top of each file on
// disk that has the path of a record and does not read as one.
type Records = {
  readonly found: readonly FoundRecord[];
  readonly unreadable: readonly string[];
};

// Every record of every decision of the repository, whatever its root or its
// outDir: in each commit that git reaches or that a reflog still holds (a
// reset, an amend or an orphan branch keeps it there until gc), so a renamed,
// deleted or reset record counts too, oldest commit first; then each file on
// disk under the repository's top. A repository with no commit gives no log.
// A root outside git has its files on disk only.
async function everyRecord(root: string): Promise<Records> {
  // In English whatever the locale, so the one failure it expects reads the
  // same everywhere.
  const topLevel = await git(root, ['rev-parse', '--show-toplevel'], {
    LC_ALL: 'C',
  });
  if (
    topLevel.exitCode === 128 &&
    topLevel.stderr.includes('not a git repository')
  )
    return recordsOnDisk(root);
  if (topLevel.exitCode !== 0) throw new ExitError('git rev-parse', topLevel);
  const top = topLevel.stdout.trim();
  // -z: each path as it is, with no quoting of a byte outside ASCII.
  const log = await git(root, [
    'log',
    '--all',
    '--reflog',
    '--no-renames',
    '-z',
    '--format=%H',
    '--name-only',
    '--',
    `:(top,glob)${DecisionPaths.anyRecord}`,
  ]);
  if (log.exitCode !== 0) throw new ExitError('git log', log);
  const committed: FoundRecord[] = [];
  // Newest first: each commit's hash, then a newline and the records it
  // changed, by their path from the top, each ended by NUL. No record's path
  // is a hash, as each ends in .json.
  let current: string | undefined;
  let first = false;
  for (const token of log.stdout.split('\0')) {
    if (/^(?:[\da-f]{40}|[\da-f]{64})$/.test(token)) {
      current = token;
      first = true;
      continue;
    }
    if (token === '' || current === undefined) continue;
    const path = first && token.startsWith('\n') ? token.slice(1) : token;
    first = false;
    const blob = await git(root, [
      'rev-parse',
      '--verify',
      '--quiet',
      '--end-of-options',
      `${current}:${path}`,
    ]);
    // The commit that deleted the record holds none.
    if (blob.exitCode === 1) continue;
    if (blob.exitCode !== 0) throw new ExitError('git rev-parse', blob);
    const read = await git(root, ['cat-file', 'blob', blob.stdout.trim()]);
    if (read.exitCode !== 0) throw new ExitError('git cat-file', read);
    const each = recordedBy(read.stdout);
    // No one can repair a commit, so a damaged record in one is passed over.
    if (each !== undefined)
      committed.push({
        ...each,
        place: { kind: 'commit', commit: current, path },
        text: read.stdout,
      });
  }
  const { found, unreadable } = await recordsOnDisk(top);
  return { found: [...committed.toReversed(), ...found], unreadable };
}

// Each record under the folder, dot folders included, which fs.glob skips:
// a walk that leaves out node_modules and .git and follows no symlink.
async function recordsOnDisk(folder: string): Promise<Records> {
  const found: FoundRecord[] = [];
  const unreadable: string[] = [];
  const walk = async (directory: string): Promise<void> => {
    for await (const entry of await opendir(directory)) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules' && entry.name !== '.git')
          await walk(path);
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      if (basename(dirname(directory)) !== 'decisions') continue;
      const text = await readFile(path, 'utf8');
      const each = recordedBy(text);
      const shown = posixPath(folder, path);
      if (each === undefined) unreadable.push(shown);
      else found.push({ ...each, place: { kind: 'file', path: shown }, text });
    }
  };
  await walk(folder);
  return { found, unreadable };
}

// A held-out query is confirmed once (ADR 0007). A record of this split's own
// declaration whose queries meet the split's is its confirmation, found at act
// time (a confirm that ran meanwhile, or the split's data changed after it):
// it is the result. Else a record whose queries meet the split's confirmed
// them under another declaration: the oldest commit names the refusal, else
// the file.
function spentBy(
  found: readonly FoundRecord[],
  {
    collection,
    split,
    declaration,
    queries,
  }: {
    readonly collection: string;
    readonly split: string;
    readonly declaration: string;
    readonly queries: readonly string[];
  },
): FoundRecord | undefined {
  const confirming = new Set(queries);
  const meeting = found.filter(({ confirmation }) =>
    confirmation.queries.some((query) => confirming.has(query)),
  );
  const own = meeting.find(
    ({ confirmation }) => confirmation.declaration === declaration,
  );
  if (own !== undefined) return own;
  const [spending] = meeting;
  if (spending === undefined) return undefined;
  const { place } = spending;
  throw new SpentSplitError(collection, split, {
    decision: spending.name,
    collection: spending.confirmation.collection,
    split: spending.confirmation.split,
    where:
      place.kind === 'commit'
        ? `at ${place.commit.slice(0, 12)}`
        : `in ${place.path}`,
  });
}

// The decision, the split, the data, the declaration and the queries of a
// record, read loosely: finality and spent need these fields only, so a
// record with a field this version does not know still counts.
const recorded = z.looseObject({
  name: z.string(),
  confirmation: z.looseObject({
    collection: z.string(),
    split: z.string(),
    snapshot: z.looseObject({ snapshot: z.string() }),
    declaration: z.string(),
    queries: z.array(z.string()).min(1),
  }),
});

function recordedBy(text: string): z.infer<typeof recorded> | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
  return recorded.safeParse(parsed).data;
}

// The splits of the data that had scores before this confirmation: a scores
// file of an evaluation over a collection of the same snapshot, or a record of
// the same snapshot that confirmed none of this split's queries; in the
// collection's order of splits, then by name.
async function foreknowledge(
  outDir: string,
  evaluations: readonly LoadedEvaluation[],
  {
    snapshot,
    splits,
    queries,
    found,
  }: {
    readonly snapshot: string;
    readonly splits: readonly string[];
    readonly queries: readonly string[];
    readonly found: readonly FoundRecord[];
  },
): Promise<string[]> {
  const scored = new Set<string>();
  const snapshots = new Map<
    Evaluation<QueryType>['collection'],
    Promise<string>
  >();
  for (const loaded of evaluations) {
    const { collection, systems } = loaded.evaluation;
    const same =
      (await snapshots.getOrInsertComputed(collection, () =>
        collection.snapshot(),
      )) === snapshot;
    if (!same) continue;
    for (const split of collection.splits) {
      const paths = Paths.from(outDir, loaded, split);
      for (const system of Object.keys(systems))
        if (await exists(paths.scores(system))) scored.add(split);
    }
  }
  const confirming = new Set(queries);
  for (const { confirmation } of found)
    if (
      confirmation.snapshot.snapshot === snapshot &&
      !confirmation.queries.some((query) => confirming.has(query))
    )
      scored.add(confirmation.split);
  const order = (split: string) =>
    splits.includes(split) ? splits.indexOf(split) : splits.length;
  return [...scored].toSorted(
    (one, other) => order(one) - order(other) || one.localeCompare(other),
  );
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (isErrno(error, 'ENOENT')) return false;
    throw error;
  }
}

// The identity of a decision's declaration on one held-out split: the
// SHA-256 of the canonical JSON of what it declares for the split, so a
// comment or a reflow of its file is the same declaration, another rule,
// baseline, change or test is another, and adding or reordering its other
// held-out splits spends none.
export function declarationHash(
  { evaluation, decision }: LoadedDecision,
  change: string,
  split: string,
): string {
  const { selection, confirm, test } = decision;
  return digest(
    canonicalJson({
      baseline: confirm.baseline,
      change,
      collection: evaluation.collection.name,
      evaluation: evaluation.name,
      rule: confirm.rule,
      selection,
      split,
      test,
    }),
  );
}

// The error of a decision's confirm stages before its change is set: the
// leader on the selection split by the rule's first success measure, else its
// first guardrail, from the scores files there.
export async function changeNotSet(
  outDir: string,
  { name, evaluation: loaded, decision }: LoadedDecision,
): Promise<ChangeNotSetError> {
  const { selection, confirm } = decision;
  const measure =
    confirm.rule.success.at(0) ?? confirm.rule.guardrails.at(0)?.measure;
  const scorer = loaded.evaluation.measures.find(
    ({ name }) => name === measure,
  );
  if (measure === undefined || scorer === undefined)
    throw new TypeError(
      `The decision ${name} is loaded with no measure of its evaluation in its rule`,
    );
  const paths = Paths.from(outDir, loaded, selection);
  const means: { readonly system: string; readonly mean: number }[] = [];
  for (const system of Object.keys(loaded.evaluation.systems)) {
    let scores: RunScores;
    try {
      scores = await readScores(paths.scores(system));
    } catch (error) {
      if (isErrno(error, 'ENOENT')) continue;
      throw error;
    }
    const queries = scores.scores.get(measure);
    if (queries === undefined || queries.size === 0) continue;
    const sum = queries.values().reduce((total, value) => total + value, 0);
    means.push({ system, mean: sum / queries.size });
  }
  const [first, ...rest] = means;
  if (first === undefined)
    return new ChangeNotSetError(name, selection, {
      kind: 'unscored',
      evaluation: loaded.name,
    });
  const better = scorer.higherIsBetter
    ? (one: number, other: number) => one > other
    : (one: number, other: number) => one < other;
  const leader = rest.reduce(
    (best, each) => (better(each.mean, best.mean) ? each : best),
    first,
  );
  return new ChangeNotSetError(name, selection, {
    kind: 'scored',
    measure,
    system: leader.system,
  });
}
