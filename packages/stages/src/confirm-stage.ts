import { existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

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

import type { PairSlice } from '@capricious/collections';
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
} from './confirmation-ledger.ts';
import { type SliceScores, declaredSlices } from './declared-slice.ts';
import {
  Confirmations,
  type Confirmed,
  type Confirming,
  type Obstructed,
  type Unconfirmable,
} from './declared.ts';
import {
  ChangeNotSetError,
  CorruptJudgingError,
  FileContentError,
  PendingRequestsError,
  ShallowRepositoryError,
  SpentSplitError,
} from './errors.ts';
import { EvaluatedRuns, meanScore } from './evaluated-runs.ts';
import type { Emit, StagesEvent } from './events.ts';
import {
  type ConfirmationRecord,
  OutputPlace,
  firstRefusal,
  parseConfirmation,
  readRuns,
  readScores,
  shown,
} from './files.ts';
import { git } from './git.ts';
import type { DecisionSplit, HeldOut } from './held-out.ts';
import { type HeldQueries, heldQueries, shareQuery } from './held-queries.ts';
import {
  type JudgeStage,
  grading,
  judgeStageName,
  pendingRequests,
  refuseUncollected,
  settleEarlier,
} from './judge-stage.ts';
import {
  CollectionJudgePaths,
  DecisionPaths,
  Paths,
  posixPath,
} from './paths.ts';
import { filledCollection, unjudgedWarnings } from './score-stage.ts';
import type { ConfirmedSlice } from './slice-schemas.ts';
import { stageNames } from './stage-names.ts';

// The places that a confirm stage itself acts on: it writes its record, reads
// the runs of its baseline and change, the scores of its evaluation that
// foreknowledge looks for, and the grades of its judge, those in the journal
// and in a recorded batch too, and settles a stopped judge. A run stage asks
// for the folders that it writes in, as one that is up to date writes nothing.
// Each command that opens the root asks for these places, so none of their
// files is read here.
function* confirmPlaces(
  outDir: string,
  { name, evaluation: loaded, decision }: LoadedDecision,
  { split, change }: { readonly split: string; readonly change: string },
): Generator<OutputPlace> {
  yield new OutputPlace({
    path: join(DecisionPaths.folder(outDir), name),
    kind: 'folder',
    use: 'write',
    holds: 'record',
  });
  const { collection, systems } = loaded.evaluation;
  const runs = Paths.from(outDir, loaded, split);
  for (const system of [decision.confirm.baseline, change])
    for (const path of [runs.run(system), runs.speed(system)])
      yield new OutputPlace({ path, kind: 'file', use: 'renew', holds: 'run' });
  for (const each of collection.splits) {
    const paths = Paths.from(outDir, loaded, each);
    for (const system of Object.keys(systems))
      yield scoresPlace(paths.scores(system));
  }
  if (loaded.judge === undefined) return;
  const paths = CollectionJudgePaths.from(outDir, {
    collection: loaded.collection,
    split,
    judge: loaded.judge,
  });
  yield* gradePlaces(paths);
  if (
    existsSync(paths.judgmentsJournal) &&
    !existsSync(paths.pendingBatch) &&
    !existsSync(paths.formerPendingBatch)
  )
    yield* settledFolders(paths);
}

// Where the paid grades of a judge are: its judgments files, its journal, and
// the record of its batch, in its place of now or in that of an earlier
// version.
function gradePlaces({
  judgments,
  judgmentsJournal,
  pendingBatch,
  formerPendingBatch,
}: CollectionJudgePaths): readonly OutputPlace[] {
  return [
    new OutputPlace({
      path: judgments,
      kind: 'folder',
      use: 'read',
      holds: 'judgments',
    }),
    ...[judgmentsJournal, pendingBatch, formerPendingBatch].map(
      (path) =>
        new OutputPlace({ path, kind: 'file', use: 'read', holds: 'journal' }),
    ),
  ];
}

// The folders that a settle writes in: the replies go to judgments files, and
// then their journal is deleted.
function settledFolders({
  judgments,
  judgmentsJournal,
}: CollectionJudgePaths): readonly OutputPlace[] {
  return [
    new OutputPlace({
      path: judgments,
      kind: 'folder',
      use: 'write',
      holds: 'judgments',
    }),
    new OutputPlace({
      path: dirname(judgmentsJournal),
      kind: 'folder',
      use: 'write',
      holds: 'journal',
    }),
  ];
}

// Asks for the grades again, as the systems ran since the command began: a
// folder or a journal behind a dead link reads as none, so the final record
// would lack its paid grades, and the read of a pipe waits for a writer.
async function settleStopped(
  stage: JudgeStage,
  paths: CollectionJudgePaths,
  emit: Emit<StagesEvent>,
): Promise<void> {
  const refusal = await firstRefusal(gradePlaces(paths), shown);
  if (refusal !== undefined) throw refusal;
  try {
    await settleEarlier(stage, stage.files(paths), emit);
  } catch (error) {
    if (error instanceof CorruptJudgingError) throw error;
    throw (await firstRefusal(settledFolders(paths), shown)) ?? error;
  }
}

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
  const queries = heldQueries(
    loaded.evaluation.collection,
    split,
    topics.queries,
  );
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
  // The record of the same data names the refusal before one of a shared query;
  // of either, the oldest commit, else the file.
  const spent =
    whole.find((each) => each.key === key) ?? sharing(whole, queries);
  if (spent !== undefined) throw spentBy(spent, spending);
  const refusal =
    unconfirmable(records, heldOut, { decision, split }) ??
    (await sharingCut(cut, heldOut, spending, loadCollection)) ??
    misplacedError(records.misplaced, decision.name);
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
      if (requests !== 0) {
        refuseUncollected(stage, files);
        throw new PendingRequestsError(
          judgeStageName(stage),
          { kind: 'before-confirm', requests },
          { command: stage.command, name: stage.on.askedBy },
        );
      }
    }
    await settleStopped(stage, judgePaths, emit);
  }
  const collection = await filledCollection(
    loaded,
    split,
    outDir,
    loadCollection,
    emit,
  );
  const runs = await readRuns([confirm.baseline, change], paths);
  const { evaluated, unjudged } = EvaluatedRuns.from(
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
  // Before the record, which is final: a slice that is refused spends nothing.
  const slices: ConfirmedSlice[] = [];
  for (const slice of declaredSlices(loaded, split))
    slices.push(
      describeSlice(slice.slice, await slice.score(collection, runs), result),
    );
  // In the order of the keys of evals' JsonDecision.
  const path = await ledger.add({
    ...new JsonDecision().parse(new JsonDecision().stringify(result)),
    confirmation: {
      collection: loaded.collection.name,
      split,
      snapshot: collectionKey,
      declaration,
      ...queries,
      commit,
      foreknowledge: await foreknowledge(outDir, evaluations, {
        snapshot,
        splits: loaded.evaluation.collection.splits,
        queries,
        whole,
      }),
      lost: confirm.lost,
      // No key with no slice: a record without it was confirmed with none.
      ...(slices.length === 0 ? {} : { slices }),
    },
  });
  emit({ type: 'record-written', path });
}

// A slice on the split that is confirmed, under the rule's measures alone: the
// record says nothing of another measure on the whole split either.
function describeSlice(
  slice: PairSlice,
  scores: SliceScores,
  { baseline, change, measures }: DecisionResult,
): ConfirmedSlice {
  const declared = slice.toJSON();
  if (scores.kind === 'unscored')
    return { ...declared, kind: scores.kind, reason: scores.reason };
  const { evaluated } = scores.runs;
  const mean = (system: string, measure: string): number => {
    const found = evaluated
      .find(({ run }) => run === system)
      ?.meanScores.get(measure);
    if (found === undefined)
      throw new TypeError(
        `The slice ${slice.name} has no ${measure} of ${system}`,
      );
    return found;
  };
  return {
    ...declared,
    kind: scores.kind,
    counts: scores.counts,
    measures: measures.map(({ measure }) => {
      const before = mean(baseline, measure);
      const after = mean(change, measure);
      return {
        measure,
        baseline: before,
        change: after,
        difference: after - before,
      };
    }),
  };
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

// A held-out split of a decision whose change is set, and the whole records,
// the oldest first, by declaration and by data. One of the split's data tells
// by its key alone: of the own declaration it confirmed the split, of another it
// spent it. A record outlives a change of the data (a new grade, a new
// document), and another root can hold other data, so one of other data tells
// only when the two share a query.
type Declaring = DecisionSplit & {
  readonly obstruction: Obstructed['obstruction'] | undefined;
  readonly own: RecordsByData;
  readonly others: RecordsByData;
};

type RecordsByData = {
  readonly sameData: WholeRecord | undefined;
  readonly otherData: readonly WholeRecord[];
};

function byData(records: readonly WholeRecord[], key: string): RecordsByData {
  return {
    sameData: records.find((each) => each.key === key),
    otherData: records.filter((each) => each.key !== key),
  };
}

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
      change,
      declaration: declarationHash(decision, change, split),
      key: heldOut.recordKey(decision.evaluation.evaluation.collection, split),
    }));
  });
  const records: Records =
    declared.length === 0
      ? { whole: [], cut: [], shallow: false, hidden: [], misplaced: [] }
      : await new ConfirmationLedger(folders).read();
  const declaring: Declaring[] = [];
  for (const { decision, split, change, declaration, key } of declared) {
    const isOwn = (each: WholeRecord) =>
      each.confirmation.declaration === declaration;
    const own = byData(records.whole.filter(isOwn), key);
    declaring.push({
      decision,
      split,
      own,
      others: byData(
        records.whole.filter((each) => !isOwn(each)),
        key,
      ),
      obstruction:
        own.sameData === undefined
          ? await firstRefusal(
              confirmPlaces(folders.outDir, decision, { split, change }),
              (path) => posixPath(folders.root, path) || '.',
            )
          : undefined,
    });
  }
  return new DeclaredConfirmations(declaring, records, heldOut);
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
    const told = this.#declaring.map((split) => ({
      split,
      found: foundByKey(split),
    }));
    const isUnread = ({ found }: { readonly found: Found | undefined }) =>
      found === undefined;
    return this.#confirmations(
      told.flatMap(({ split, found }) =>
        found === undefined ? [] : [{ split, found }],
      ),
      told.filter(isUnread).map(({ split }) => split),
    );
  }

  // Loads a split only when a record of other data can tell of it.
  async byQueries(): Promise<Confirmations> {
    const loadCollection = loadEachCollectionOnce();
    const told: Told[] = [];
    for (const split of this.#declaring)
      told.push({
        split,
        found:
          foundByKey(split) ?? (await foundByQueries(split, loadCollection)),
      });
    return this.#confirmations(told, []);
  }

  #confirmations(
    told: readonly Told[],
    unread: readonly DecisionSplit[],
  ): Confirmations {
    const confirmed: Confirmed[] = [];
    const blocked: Unconfirmable[] = [];
    const obstructed: Obstructed[] = [];
    for (const { split: each, found } of told) {
      const { decision, split } = each;
      // The records' look at the folder goes first, as it names the path from
      // the top of the repository.
      const obstruction =
        misplacedError(this.#records.misplaced, decision.name) ??
        each.obstruction;
      if (found.kind === 'confirmed') {
        confirmed.push(confirmedBy(decision, split, found.record));
        continue;
      }
      // What can be put right goes before the record that spent the split.
      const reason =
        (found.kind === 'unknown' ? found.reason : undefined) ??
        unconfirmable(this.#records, this.#heldOut, each) ??
        (found.kind === 'spent'
          ? spentBy(found.record, {
              collection: decision.evaluation.collection.name,
              split,
            })
          : undefined);
      if (reason !== undefined) blocked.push({ decision, split, reason });
      else if (obstruction !== undefined)
        obstructed.push({ decision, split, obstruction });
    }
    return new Confirmations(confirmed, blocked, unread, obstructed);
  }
}

type Told = { readonly split: Declaring; readonly found: Found };

// What the whole records tell of a split.
type Found =
  | { readonly kind: 'open' }
  | { readonly kind: 'confirmed'; readonly record: WholeRecord }
  | { readonly kind: 'spent'; readonly record: WholeRecord }
  | { readonly kind: 'unknown'; readonly reason: FileContentError };

// Undefined when only the queries of the split can tell.
function foundByKey({ own, others }: Declaring): Found | undefined {
  if (own.sameData !== undefined)
    return { kind: 'confirmed', record: own.sameData };
  // Of an earlier state of the data, which can have confirmed the split.
  if (own.otherData.length > 0) return undefined;
  if (others.sameData !== undefined)
    return { kind: 'spent', record: others.sameData };
  return others.otherData.length > 0 ? undefined : { kind: 'open' };
}

async function foundByQueries(
  { decision, split, own, others }: Declaring,
  loadCollection: LoadCollection,
): Promise<Found> {
  const { collection, evaluation } = decision.evaluation;
  let queries: HeldQueries;
  try {
    const { topics } = await systemTopics(
      evaluation.collection,
      split,
      loadCollection,
    );
    queries = heldQueries(evaluation.collection, split, topics.queries);
  } catch (error) {
    if (!(error instanceof TestCollectionError)) throw error;
    const [first] = own.otherData;
    // Its run stage fails on the same load, before a system or a judge runs.
    if (first === undefined) return { kind: 'open' };
    return {
      kind: 'unknown',
      reason: new FileContentError(fileAt(first.place), {
        cause: new Error(
          `confirmed other data for this declaration, and whether that data shares a query with split '${split}' of ${collection.name} is unknown, as the split does not load: ${error.problems.join('; ')}`,
          { cause: error },
        ),
      }),
    };
  }
  const confirming = sharing(own.otherData, queries);
  if (confirming !== undefined)
    return { kind: 'confirmed', record: confirming };
  const spending = others.sameData ?? sharing(others.otherData, queries);
  return spending === undefined
    ? { kind: 'open' }
    : { kind: 'spent', record: spending };
}

// The first record that confirmed one of the queries.
function sharing(
  records: readonly WholeRecord[],
  queries: HeldQueries,
): WholeRecord | undefined {
  return records.find(({ confirmation }) => shareQuery(confirmation, queries));
}

// Why a split that no whole record of its declaration confirmed cannot be
// confirmed: a record that is out of sight, or a cut one, spent it or can have
// spent it.
function unconfirmable(
  { cut, shallow, hidden }: Records,
  heldOut: HeldOut,
  split: DecisionSplit,
): Unconfirmable['reason'] | undefined {
  if (shallow) return new ShallowRepositoryError();
  const [first, ...others] = hidden;
  if (first !== undefined) return hiddenError(first, others);
  return blockingCut(cut, heldOut, split);
}

// Why the record has no place: what is there is no folder, and a write would tell
// only after the systems ran.
function misplacedError(
  misplaced: readonly Misplaced[],
  name: string,
): FileContentError | undefined {
  const own = misplaced.find(
    ({ decision }) => decision === undefined || decision === name,
  );
  if (own === undefined) return undefined;
  return new FileContentError(own.path, {
    cause: new Error(recordPlace(own.path).noFolder()),
  });
}

function recordPlace(path: string): OutputPlace {
  return new OutputPlace({
    path,
    kind: 'folder',
    use: 'read',
    holds: 'record',
  });
}

function scoresPlace(path: string): OutputPlace {
  return new OutputPlace({ path, kind: 'file', use: 'read', holds: 'scores' });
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
    recordPlace(first.path).hiding(
      why,
      folders.map(({ path }) => path).join(' and '),
    ),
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
      heldOut.withRecordKey(each.key).length === 0,
  );
  if (unknown === undefined) return undefined;
  return cutError(
    unknown,
    `no declared split has its key, so which queries it spent is unknown: restore the file from git or a backup; or declare the data that it confirmed again; or, when both are gone, accept the loss in the decision, confirm: { lost: ['${unknown.key}'] }`,
  );
}

// Why a cut key of another declared split refuses a split: the two share a
// query, which reading both splits tells. Nothing says which collection file
// the cut record confirmed, so each one over its data is read.
async function sharingCut(
  cut: readonly CutKey[],
  heldOut: HeldOut,
  { collection, split, queries }: Spending,
  loadCollection: LoadCollection,
): Promise<FileContentError | undefined> {
  for (const each of cut)
    for (const declared of heldOut.withRecordKey(each.key)) {
      const { topics } = await systemTopics(
        declared.collection,
        declared.split,
        loadCollection,
      );
      const confirmed = heldQueries(
        declared.collection,
        declared.split,
        topics.queries,
      );
      if (shareQuery(confirmed, queries))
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
  readonly queries: HeldQueries;
};

// A held-out query is confirmed once (ADR 0007), whatever the declaration.
function spentBy(
  { name, confirmation, place }: WholeRecord,
  { collection, split }: Pick<Spending, 'collection' | 'split'>,
): SpentSplitError {
  return new SpentSplitError(collection, split, {
    decision: name,
    collection: confirmation.collection,
    split: confirmation.split,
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
    readonly queries: HeldQueries;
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
  for (const { confirmation } of whole)
    if (
      confirmation.snapshot.snapshot === snapshot &&
      !shareQuery(confirmation, queries)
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
    const unread = await scoresPlace(path).unread(error);
    if (isErrno(unread, 'ENOENT')) return false;
    throw unread;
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
): Promise<ChangeNotSetError | FileContentError> {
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
    const path = paths.scores(system);
    const refusal = await scoresPlace(path).refusal(shown);
    if (refusal !== undefined) return refusal;
    let scores: RunScores;
    try {
      scores = await readScores(path);
    } catch (error) {
      if (isErrno(error, 'ENOENT')) continue;
      throw error;
    }
    const queries = scores.scores.get(measure);
    if (queries === undefined || queries.size === 0) continue;
    means.push({ system, mean: meanScore(queries) });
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
