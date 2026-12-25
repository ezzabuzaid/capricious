import { stat } from 'node:fs/promises';

import {
  type DecisionResult,
  JsonDecision,
  type RunScores,
  decideRuns,
} from '@zukhruf/evals/ranking';
import { isErrno } from '@zukhruf/fs';
import type { JsonValue } from '@zukhruf/incremental';
import { ExitError } from '@zukhruf/process';
import type { QueryType } from '@zukhruf/retrieval';

import {
  DeclarationError,
  type Evaluation,
  type LoadCollection,
  loadEachCollectionOnce,
  systemTopics,
} from '@capricious/declarations';
import { TestCollectionError } from '@capricious/declarations/collection';
import type {
  LoadedDecision,
  LoadedEvaluation,
} from '@capricious/declarations/loaders';

import type { CollectionJudge } from './collection-judge.ts';
import {
  ConfirmationLedger,
  type CutKey,
  type Misplaced,
  type Place,
  type Records,
  type WholeRecord,
  digest,
  shortDigest,
} from './confirmation-ledger.ts';
import {
  Confirmations,
  type Confirmed,
  type Confirming,
  type Unconfirmable,
} from './declared.ts';
import {
  ChangeNotSetError,
  FileContentError,
  PendingRequestsError,
  ShallowRepositoryError,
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
import { CollectionJudgePaths, Paths } from './paths.ts';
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
  const ledger = new ConfirmationLedger({ root, outDir });
  const records = await ledger.read();
  const { whole, cut } = records;
  // One that a confirm wrote after this command declared its stages.
  const key = heldOut.recordKey(loaded.evaluation.collection, split);
  const own = whole.find(
    (each) => each.key === key && each.confirmation.declaration === declaration,
  );
  if (own !== undefined) {
    const settled = confirmedBy(decision, split, own);
    confirmed.add(settled);
    emit({ type: 'confirmed', confirmed: settled });
    // It is the stage's output, and only git can hold it, or its file is cut.
    if (await ledger.restore(record, own.text))
      emit({ type: 'record-restored', path: record });
    return;
  }
  const spending = { collection: loaded.collection.name, split, queries };
  refuseSpent(whole, spending);
  const refusal =
    unconfirmable(records, heldOut, { decision, split }) ??
    (await sharingCut(cut, heldOut, spending, loadCollection));
  if (refusal !== undefined) throw refusal;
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
  const path = await ledger.add({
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
        whole,
      }),
      lost: confirm.lost,
    },
  });
  emit({ type: 'record-written', path });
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

// A split is spent by the queries it holds, whatever its name: each is the
// digest of its id and its value.
function queryDigests(queries: ReadonlyMap<string, QueryType>): string[] {
  return [...queries].map((query) => shortDigest(query)).toSorted();
}

// The record of a confirmed split, read in full only to be shown: a record
// that this version cannot read names its commit and path, and stays final.
export function confirmedRecord({
  place,
  text,
}: Confirmed): ConfirmationRecord {
  return parseConfirmation(text, fileAt(place));
}

function fileAt(place: Place): string {
  return place.kind === 'commit' ? `${place.commit}:${place.path}` : place.path;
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

// A held-out split of a decision whose change is set, and the whole records of
// its own declaration, the oldest first: that of its key, which confirmed it,
// and those of other data. A record outlives a change of the data (a new grade,
// a new document), and another root over other data can have the same
// declaration, so one of other data confirmed the split only when they share a
// query.
type Declaring = DecisionSplit & {
  readonly ofItsKey: WholeRecord | undefined;
  readonly ofOtherData: readonly WholeRecord[];
};

// One search of git and disk, made only when a decision's change is set, finds
// every record.
export async function findConfirmations(
  folders: { readonly root: string; readonly outDir: string },
  decisions: readonly LoadedDecision[],
  heldOut: HeldOut,
): Promise<DeclaredConfirmations> {
  const declared = decisions.flatMap((decision) => {
    const { change, splits } = decision.decision.confirm;
    if (change === undefined) return [];
    return splits.map((split) => ({
      decision,
      split,
      declaration: declarationHash(decision, change, split),
      key: heldOut.recordKey(decision.evaluation.evaluation.collection, split),
    }));
  });
  const records: Records =
    declared.length === 0
      ? { whole: [], cut: [], shallow: false, hidden: [], misplaced: [] }
      : await new ConfirmationLedger(folders).read();
  return new DeclaredConfirmations(
    declared.map(({ decision, split, declaration, key }) => {
      const own = records.whole.filter(
        (each) => each.confirmation.declaration === declaration,
      );
      return {
        decision,
        split,
        ofItsKey: own.find((each) => each.key === key),
        ofOtherData: own.filter((each) => each.key !== key),
      };
    }),
    records,
    heldOut,
  );
}

// What the records tell of each held-out split (ADR 0007).
export class DeclaredConfirmations {
  readonly #declaring: readonly Declaring[];
  readonly #records: Records;
  readonly #heldOut: HeldOut;

  constructor(
    declaring: readonly Declaring[],
    records: Records,
    heldOut: HeldOut,
  ) {
    this.#declaring = declaring;
    this.#records = records;
    this.#heldOut = heldOut;
  }

  // Loads no split, for plan --check (ADR 0010).
  byKeys(): Confirmations {
    const isUnread = (each: Declaring) =>
      each.ofItsKey === undefined && each.ofOtherData.length > 0;
    return this.#confirmations(
      this.#declaring
        .filter((each) => !isUnread(each))
        .map((split) => ({ split, found: split.ofItsKey })),
      this.#declaring.filter(isUnread),
    );
  }

  // Loads a split only when each record of its declaration is of other data.
  async byQueries(): Promise<Confirmations> {
    const loadCollection = loadEachCollectionOnce();
    const told: Told[] = [];
    for (const split of this.#declaring)
      told.push({
        split,
        found: split.ofItsKey ?? (await sharingData(split, loadCollection)),
      });
    return this.#confirmations(told, []);
  }

  #confirmations(
    told: readonly Told[],
    unread: readonly DecisionSplit[],
  ): Confirmations {
    const confirmed: Confirmed[] = [];
    const blocked: Unconfirmable[] = [];
    for (const { split: each, found } of told) {
      const { decision, split } = each;
      if (found !== undefined && !(found instanceof FileContentError)) {
        confirmed.push(confirmedBy(decision, split, found));
        continue;
      }
      const reason = found ?? unconfirmable(this.#records, this.#heldOut, each);
      if (reason !== undefined) blocked.push({ decision, split, reason });
    }
    return new Confirmations(confirmed, blocked, unread);
  }
}

// A split with the record that confirmed it, or why that cannot be told.
type Told = {
  readonly split: Declaring;
  readonly found: WholeRecord | FileContentError | undefined;
};

async function sharingData(
  { decision, split, ofOtherData }: Declaring,
  loadCollection: LoadCollection,
): Promise<WholeRecord | FileContentError | undefined> {
  const [first] = ofOtherData;
  if (first === undefined) return undefined;
  const { collection, evaluation } = decision.evaluation;
  try {
    const { topics } = await systemTopics(
      evaluation.collection,
      split,
      loadCollection,
    );
    return sharing(ofOtherData, queryDigests(topics.queries));
  } catch (error) {
    if (!(error instanceof TestCollectionError)) throw error;
    return new FileContentError(fileAt(first.place), {
      cause: new Error(
        `confirmed other data for this declaration, and whether that data shares a query with split '${split}' of ${collection.name} is unknown, as the split does not load: ${error.problems.join('; ')}`,
        { cause: error },
      ),
    });
  }
}

// The first record that confirmed one of the queries.
function sharing(
  records: readonly WholeRecord[],
  queries: readonly string[],
): WholeRecord | undefined {
  const confirming = new Set(queries);
  return records.find(({ confirmation }) =>
    confirmation.queries.some((query) => confirming.has(query)),
  );
}

// Why a split that no whole record of its declaration confirmed cannot be
// confirmed: a record that is out of sight, or a cut one, can have spent it, or
// its own record has no place, which a write would tell only after the systems
// ran.
function unconfirmable(
  { cut, shallow, hidden, misplaced }: Records,
  heldOut: HeldOut,
  split: DecisionSplit,
): Unconfirmable['reason'] | undefined {
  if (shallow) return new ShallowRepositoryError();
  const [first, ...others] = hidden;
  if (first !== undefined) return hiddenError(first, others);
  return (
    blockingCut(cut, heldOut, split) ??
    misplacedError(misplaced, split.decision.name)
  );
}

function misplacedError(
  misplaced: readonly Misplaced[],
  name: string,
): FileContentError | undefined {
  const own = misplaced.find(
    ({ decision }) => decision === undefined || decision === name,
  );
  if (own === undefined) return undefined;
  return new FileContentError(own.path, {
    cause: new Error('is no folder, so it can hold no record: move it away'),
  });
}

// One line for all the folders: it begins with the path of the first.
function hiddenError(
  first: Records['hidden'][number],
  others: Records['hidden'],
): FileContentError {
  const byWhy = Map.groupBy(
    [{ ...first, path: 'this folder' }, ...others],
    ({ why }) => why,
  );
  const hidings = [...byWhy].map(([why, folders]) =>
    hiding(why, folders.map(({ path }) => path).join(' and ')),
  );
  const states = hidings.map(({ state }) => state).join(', and ');
  const ways = hidings.map(({ way }) => way).join('; and ');
  const them = others.length === 0 ? 'this folder' : 'these folders';
  return new FileContentError(first.path, {
    cause: new Error(
      `${states}, which can hold the record of a spent split: ${ways}, or commit every record and confirm in a git worktree outside ${them}`,
    ),
  });
}

// What hides the records of folders, and what brings them into sight.
function hiding(
  why: Records['hidden'][number]['why'],
  folders: string,
): { readonly state: string; readonly way: string } {
  switch (why) {
    case 'no-permission':
      return {
        state: `you have no permission to read ${folders}`,
        way: 'give yourself the permission',
      };
    case 'link-loop':
      return {
        state: `a link that leads to itself, or through too many links, is in place of ${folders}`,
        way: 'correct the link',
      };
    case 'link-to-nothing':
      return {
        state: `a link that leads to nothing is in place of ${folders}`,
        way: 'bring back what the link leads to, or delete the link when no record was behind it',
      };
    case 'too-long':
      return {
        state: `a name or a path that is too long for the system leads to ${folders}`,
        way: 'make it shorter',
      };
    case 'no-answer':
      return {
        state: `the disk does not answer for ${folders}`,
        way: 'connect or repair the disk',
      };
    case 'replaced':
      return {
        state: `during the read, something else took the place of ${folders}`,
        way: 'run the command again',
      };
    default:
      return {
        state: `the system gives ${why} for ${folders}`,
        way: 'put its cause right',
      };
  }
}

// Why a cut key blocks a split. The key is the split's: the split is spent,
// and `lost` changes nothing, as its queries are known. No declared split has
// the key: which queries it spent is unknown, so it blocks each split until the
// decision names it in `lost`.
function blockingCut(
  cut: readonly CutKey[],
  heldOut: HeldOut,
  { decision, split }: DecisionSplit,
): FileContentError | undefined {
  const { collection, evaluation } = decision.evaluation;
  const key = heldOut.recordKey(evaluation.collection, split);
  const own = cut.find((each) => each.key === key);
  if (own !== undefined)
    return cutError(
      own,
      `its key is that of split '${split}' of ${collection.name}, so the split is spent: restore the file from git or a backup, or add a new held-out split`,
    );
  const { lost } = decision.decision.confirm;
  const unknown = cut.find(
    (each) =>
      lost?.includes(each.key) !== true &&
      heldOut.withRecordKey(each.key) === undefined,
  );
  if (unknown === undefined) return undefined;
  return cutError(
    unknown,
    `no declared split has its key, so which queries it spent is unknown: restore the file from git or a backup; or declare the data that it confirmed again; or, when both are gone, accept the loss in the decision, confirm: { lost: ['${unknown.key}'] }`,
  );
}

// Why a cut key of another declared split refuses a split: the two share a
// query, which reading both splits tells.
async function sharingCut(
  cut: readonly CutKey[],
  heldOut: HeldOut,
  { collection, split, queries }: Spending,
  loadCollection: LoadCollection,
): Promise<FileContentError | undefined> {
  const confirming = new Set(queries);
  for (const each of cut) {
    const declared = heldOut.withRecordKey(each.key);
    if (declared === undefined) continue;
    const { topics } = await systemTopics(
      declared.collection,
      declared.split,
      loadCollection,
    );
    if (queryDigests(topics.queries).some((query) => confirming.has(query)))
      return cutError(
        each,
        `its key is that of the declared split '${declared.split}', which shares queries with split '${split}' of ${collection}, so both are spent: restore the file from git or a backup, or add a new held-out split`,
      );
  }
  return undefined;
}

function cutError({ place }: CutKey, consequence: string): FileContentError {
  return new FileContentError(fileAt(place), {
    cause: new SyntaxError(
      `does not read as a decision record, and ${consequence}`,
    ),
  });
}

function confirmedBy(
  decision: LoadedDecision,
  split: string,
  { key, place, text }: WholeRecord,
): Confirmed {
  return {
    decision,
    split,
    stage: stageNames.confirm(decision.name, split),
    key,
    place,
    text,
  };
}

// The queries that a confirmation would spend, and the split that holds them.
type Spending = {
  readonly collection: string;
  readonly split: string;
  readonly queries: readonly string[];
};

// A held-out query is confirmed once (ADR 0007): refuses a split that a record
// confirmed a query of. The oldest commit names the refusal, else the file.
function refuseSpent(
  whole: readonly WholeRecord[],
  { collection, split, queries }: Spending,
): void {
  const spending = sharing(whole, queries);
  if (spending === undefined) return;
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
    whole,
  }: {
    readonly snapshot: string;
    readonly splits: readonly string[];
    readonly queries: readonly string[];
    readonly whole: readonly WholeRecord[];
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
  for (const { confirmation } of whole)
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
  return digest({
    baseline: confirm.baseline,
    change,
    collection: evaluation.collection.name,
    evaluation: evaluation.name,
    rule: confirm.rule,
    selection,
    split,
    test,
  });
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
