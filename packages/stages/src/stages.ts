import { pathToFileURL } from 'node:url';

import { byName } from '@zukhruf/evals';
import type { Measure } from '@zukhruf/evals/ranking';
import type { Input, JsonValue, Stage } from '@zukhruf/incremental';
import type { QueryType } from '@zukhruf/retrieval';
import { z } from 'zod';

import { RoutedJudge, rankingFloor } from '@capricious/assessor';
import type { Layout, PairSlice } from '@capricious/collections';
import {
  DeclarationError,
  type Evaluation,
  type LoadCollection,
  type Splits,
  type System,
} from '@capricious/declarations';
import type { CollectionLoader } from '@capricious/declarations/collection';
import type {
  LoadedCheck,
  LoadedEvaluation,
  ResolvedConfig,
} from '@capricious/declarations/loaders';
import { OnWorkers } from '@capricious/run';

import { agree } from './agreement-stage.ts';
import { check } from './check-stage.ts';
import {
  type CheckedJudge,
  type CollectionJudge,
  type SplitJudge,
  groupCheckedJudges,
  groupCollectionJudges,
} from './collection-judge.ts';
import { compare, report } from './compare-stage.ts';
import {
  changeNotSet,
  confirmSplit,
  declarationHash,
} from './confirm-stage.ts';
import { confirmationKey } from './confirmation-ledger.ts';
import { judgedSlices } from './declared-slice.ts';
import { type Confirming, type Declared, splitRuns } from './declared.ts';
import type { Blocked } from './errors.ts';
import type { Emit, StagesEvent } from './events.ts';
import { DeclaredCollection, type SplitKey, splitKey } from './held-out.ts';
import {
  type JudgeStage,
  type Judging,
  checking,
  grading,
  judge,
  judgeStageName,
} from './judge-stage.ts';
import { resolveOperands } from './operands.ts';
import {
  CollectionJudgePaths,
  ComparisonPaths,
  DecisionPaths,
  Paths,
  type ScorePaths,
  checkFile,
  posixPath,
} from './paths.ts';
import { runSystem } from './run-stage.ts';
import { judgmentsFolder, score } from './score-stage.ts';
import { stageNames } from './stage-names.ts';

// Each stage loads the collection itself: the pipeline may skip any other.

// Every stage of a root that can run in its state, and each one that cannot:
// the engine plans only the first (ADR 0014).
export type Stages = {
  readonly stages: readonly Stage[];
  readonly blocked: readonly Blocked[];
};

// Each definition holds the collection's snapshot, the declared layout of its
// split and the columns that the layout reads, as Bazel and Nx key by declared
// inputs: none of them needs a file of the collection parsed, so declaring the
// stages parses none. concurrency and workers change no output, so no
// definition holds them.
export const Stages = {
  async from(
    { root, srcDir, outDir }: ResolvedConfig,
    declared: Declared,
    {
      concurrency,
      workers,
      loadCollection,
      judging,
      emit,
    }: {
      readonly concurrency: number;
      readonly workers: number;
      readonly loadCollection: LoadCollection;
      readonly judging: Judging;
      readonly emit: Emit<StagesEvent>;
    },
  ): Promise<Stages> {
    const under = (path: string) => posixPath(root, path);
    const url = (file: string) => pathToFileURL(file);
    const keys = new Map<
      Evaluation<QueryType>['collection'],
      Map<string, Promise<SplitKey>>
    >();
    const snapshotKey = (collection: DeclaredCollection, split: string) =>
      keys
        .getOrInsertComputed(collection.loader, () => new Map())
        .getOrInsertComputed(split, async () =>
          splitKey(await collection.snapshot(), collection.loader, split),
        );
    // Two evaluations share a run only with the same collection, system and
    // depth: both would write its one file, so any other pair is refused.
    const runs = new Map<
      string,
      {
        readonly made: readonly [
          Evaluation<QueryType>['collection'],
          System<QueryType>,
          number,
        ];
        readonly evaluation: string;
      }
    >();
    // What a past run's score stage shares with its evaluation's score stage.
    const scorings = new Map<
      string,
      {
        readonly judgments: readonly Input[];
        readonly definition: { readonly [key: string]: JsonValue };
      }
    >();
    const stages: Stage[] = [];
    const blocked: Blocked[] = [];
    const ran = splitRuns(declared);
    const collectionJudges = groupCollectionJudges(ran);
    const checkedJudges = groupCheckedJudges(ran, declared.checks);
    // Two askers of a split and a judge share its stages, so each is declared
    // once.
    const undeclared = new Set(checkedJudges);
    const judgeOptions = { outDir, under, loadCollection, judging, emit };
    for (const splitRun of ran) {
      const { loaded, split } = splitRun;
      const { name, evaluation, collection } = loaded;
      const paths = Paths.from(outDir, loaded, split);
      const collectionKey = await snapshotKey(
        new DeclaredCollection(collection, evaluation.collection),
        split,
      );
      const systems = Object.keys(evaluation.systems);
      const runFiles = systems.map((system) => under(paths.run(system)));

      for (const [system, build] of Object.entries(evaluation.systems)) {
        const made = [evaluation.collection, build, evaluation.depth] as const;
        const stage = stageNames.run(collection.name, split, system);
        const shared = runs.get(stage);
        if (shared !== undefined) {
          if (shared.made.every((part, at) => part === made[at])) continue;
          const [, , sharedDepth] = shared.made;
          const differs =
            sharedDepth === evaluation.depth
              ? 'another system'
              : `depth ${sharedDepth} and ${evaluation.depth}`;
          throw new DeclarationError(loaded.file, [
            `evaluations ${shared.evaluation} and ${name} declare system "${system}" of collection ${collection.name} with ${differs}, and both would write ${paths.run(system)}: give one of them another system key`,
          ]);
        }
        runs.set(stage, { made, evaluation: name });
        stages.push({
          name: stage,
          trigger: 'automatic',
          // A system can call a paid model, so its run may cost money again.
          removalPolicy: 'retain',
          inputs: [],
          // The speed record changes with each run, and no stage but report
          // reads it, so a new time stales no score (ADR 0003).
          outputs: [under(paths.run(system)), under(paths.speed(system))],
          definition: {
            depth: evaluation.depth,
            ignoreIdenticalIds: evaluation.collection.ignoreIdenticalIds,
            collection: splitRead(collectionKey, evaluation.collection, split),
          },
          code: [
            stagesModule,
            ...OnWorkers.modules,
            url(loaded.systemFiles[system] ?? loaded.file),
            url(collection.file),
          ],
          run: ({ signal, identity }) =>
            runSystem(loaded, split, paths, [system, build], {
              srcDir,
              concurrency,
              workers,
              loadCollection,
              signal,
              identity,
              emit,
            }),
        });
      }

      const collectionJudge = collectionJudges.find(
        (each) =>
          each.split === split &&
          each.evaluations.some((judged) => judged === loaded),
      );
      // The judge stages of a split and a judge follow the runs of their first
      // evaluation on the split.
      if (collectionJudge?.evaluations[0] === loaded) {
        stages.push(
          judgeStage(collectionJudge, { collectionKey, ...judgeOptions }),
        );
        const checkedJudge = checkedJudges.find((each) =>
          sameStages(each, collectionJudge),
        );
        if (checkedJudge !== undefined) {
          undeclared.delete(checkedJudge);
          stages.push(
            judgeCheckStage(checkedJudge, { collectionKey, ...judgeOptions }),
            agreementStage(collectionJudge, checkedJudge.graded, {
              paths: CollectionJudgePaths.from(outDir, collectionJudge),
              request: judgeRequest(
                collectionJudge,
                judgedSplit(collectionJudge, collectionKey),
              ),
              code: judgeCode(collectionJudge),
              under,
              loadCollection,
              emit,
            }),
          );
        }
      }

      const scoring = {
        judgments: judgmentsInputs(outDir, loaded, split, under),
        definition: {
          measures: evaluation.measures.map(({ name }) => name),
          ...coverageEntry(evaluation),
          ...slicesEntry(evaluation.slices ?? []),
          ...evaluation.collection.grades.toJSON(),
          ignoreIdenticalIds: evaluation.collection.ignoreIdenticalIds,
          collection: splitRead(collectionKey, evaluation.collection, split),
          // Only a judge's grades are held by the texts of their pairs.
          ...(evaluation.judge === undefined
            ? {}
            : judgeLayoutEntry(evaluation.collection, split)),
        },
      };
      if (splitRun.kind === 'confirmation') {
        const { decision, change } = splitRun;
        const obstruction = declared.confirmed.obstruction(decision, split);
        if (obstruction !== undefined) {
          blocked.push({
            stage: stageNames.confirm(decision.name, split),
            trigger: 'manual',
            reason: obstruction,
          });
          continue;
        }
        stages.push(
          confirmStage(splitRun, {
            root,
            outDir,
            declared,
            collectionJudge,
            under,
            paths,
            runFiles,
            scoring,
            collectionKey,
            declaration: declarationHash(decision, change, split),
            loadCollection,
            emit,
          }),
        );
        continue;
      }
      scorings.set(stageNames.score(name, split), scoring);
      stages.push({
        name: stageNames.score(name, split),
        trigger: 'automatic',
        removalPolicy: 'delete',
        inputs: [...runFiles, ...scoring.judgments],
        outputs: [
          ...scoreFiles(paths, evaluation).flatMap((files) =>
            systems.flatMap((system) => [
              files.scores(system),
              files.coverage(system),
            ]),
          ),
          ...sliceNames(evaluation).map((slice) => paths.slice(slice).counts),
        ].map(under),
        definition: scoring.definition,
        // The evaluation's file declares the measures, and imports the rest.
        code: [stagesModule, url(loaded.file)],
        run: () =>
          score(loaded, split, { outDir, paths }, loadCollection, emit),
      });
    }

    for (const checkedJudge of undeclared)
      stages.push(
        judgeCheckStage(checkedJudge, {
          collectionKey: await snapshotKey(
            new DeclaredCollection(
              checkedJudge.collection,
              checkedJudge.graded,
            ),
            checkedJudge.split,
          ),
          ...judgeOptions,
        }),
      );

    // Before its change is set, a decision's confirm stage of each held-out
    // split is blocked, and the split has no other stage: no system runs on a
    // held-out split before the change is picked on the selection split.
    for (const decision of declared.decisions) {
      if (decision.decision.confirm.change !== undefined) continue;
      const reason = await changeNotSet(outDir, decision);
      for (const split of decision.decision.confirm.splits)
        blocked.push({
          stage: stageNames.confirm(decision.name, split),
          trigger: 'manual',
          reason,
        });
    }
    for (const { decision, split, reason } of declared.confirmed.unconfirmable)
      blocked.push({
        stage: stageNames.confirm(decision.name, split),
        trigger: 'manual',
        reason,
      });

    const pastScores = new Set<string>();
    for (const loaded of declared.comparisons) {
      const { name, comparison, evaluation, split } = loaded;
      const paths = ComparisonPaths.from(outDir, loaded);
      const scoreStage = stageNames.score(evaluation.name, split);
      const scoring = scorings.get(scoreStage);
      if (scoring === undefined)
        throw new TypeError(
          `The comparison ${name} is declared without its evaluation ${evaluation.name}`,
        );
      const resolution = await resolveOperands(root, loaded, paths, under);
      if (resolution.kind === 'unresolved') {
        for (const stage of [stageNames.compare(name), stageNames.report(name)])
          blocked.push({
            stage,
            trigger: 'automatic',
            reason: resolution.error,
          });
        continue;
      }
      const { operands } = resolution;
      // Two comparisons that name one past run share its stage, as two
      // evaluations share a run.
      for (const operand of operands.past) {
        const stage = `${scoreStage}:${operand.system}@${operand.blob.slice(0, 12)}`;
        if (pastScores.has(stage)) continue;
        pastScores.add(stage);
        stages.push({
          name: stage,
          trigger: 'automatic',
          removalPolicy: 'delete',
          inputs: [...scoring.judgments],
          outputs: scoreFiles(paths, evaluation.evaluation).flatMap((files) => [
            under(operand.scoresFile(files)),
            under(operand.coverageFile(files)),
          ]),
          definition: { blob: operand.blob, ...scoring.definition },
          code: [stagesModule, url(evaluation.file)],
          run: () =>
            operand.score(
              evaluation,
              split,
              { outDir, paths },
              loadCollection,
              emit,
            ),
        });
      }
      const scoresFiles = operands.all.map((operand) =>
        under(operand.scoresFile(paths)),
      );
      const coverageFiles = operands.all.map((operand) =>
        under(operand.coverageFile(paths)),
      );
      const slices = sliceNames(evaluation.evaluation);
      const sliceFiles = slices.flatMap((slice) => {
        const files = paths.slice(slice);
        return [
          under(files.counts),
          ...operands.all.map((operand) => under(operand.scoresFile(files))),
        ];
      });
      const verdicts = under(paths.verdicts);
      // Both stages compare each measure in its own direction, which the
      // evaluation's file declares and neither stage's code holds.
      const higherIsBetter = directions(evaluation.evaluation.measures);
      // The comparison's file is data, all of it in the definition: its code
      // would make the verdicts stale with each edit of a system.
      stages.push({
        name: stageNames.compare(name),
        trigger: 'automatic',
        removalPolicy: 'delete',
        inputs: [...scoresFiles, ...coverageFiles, ...sliceFiles],
        outputs: [verdicts],
        definition: {
          design: comparison.design,
          test: comparison.test,
          past: operands.pins,
          higherIsBetter,
          ...coverageEntry(evaluation.evaluation),
          ...(slices.length === 0 ? {} : { slices }),
        },
        code: [stagesModule],
        run: () => compare(loaded, paths, operands.all, emit),
      });
      const { recording } = operands;
      if (recording.kind === 'unrecorded') {
        blocked.push({
          stage: stageNames.report(name),
          trigger: 'automatic',
          reason: recording.error,
        });
        continue;
      }
      stages.push({
        name: stageNames.report(name),
        trigger: 'automatic',
        removalPolicy: 'delete',
        inputs: [
          ...scoresFiles,
          ...operands.now.flatMap(({ system }) => [
            under(paths.run(system)),
            under(paths.speed(system)),
          ]),
          verdicts,
        ],
        outputs: [under(paths.report)],
        // The verdicts file holds the design and the coverage that the page
        // renders; a past run and its speed record are read from their blobs.
        definition: {
          past: operands.pins,
          speeds: recording.pins,
          higherIsBetter,
        },
        code: [stagesModule],
        run: () => report(loaded, paths, recording.all, emit),
      });
    }

    // Last, as no other stage reads the verdict of a check.
    for (const loaded of declared.checks)
      stages.push(
        await checkStage(loaded, {
          outDir,
          snapshotKey,
          under,
          loadCollection,
          emit,
        }),
      );
    return { stages, blocked };
  },
};

// The direction of each measure by its name, as JSON for a stage's
// definition, which goes stale when one changes.
function directions(
  measures: readonly Measure[],
): Readonly<Record<string, boolean>> {
  return Object.fromEntries(
    byName(measures)
      .entries()
      .map(([name, { higherIsBetter }]) => [name, higherIsBetter]),
  );
}

function sameStages(one: SplitJudge, other: SplitJudge): boolean {
  return (
    one.collection.name === other.collection.name &&
    one.split === other.split &&
    one.judge.name === other.judge.name
  );
}

type JudgeStageOptions = {
  readonly outDir: string;
  readonly collectionKey: SplitKey;
  readonly under: (path: string) => string;
  readonly loadCollection: LoadCollection;
  readonly judging: Judging;
  readonly emit: Emit<StagesEvent>;
};

// The judge stage of a split and a judge, which pools the runs on the split of
// every evaluation that declares both.
function judgeStage(
  collectionJudge: CollectionJudge,
  { outDir, collectionKey, under, ...options }: JudgeStageOptions,
): Stage {
  const paths = CollectionJudgePaths.from(outDir, collectionJudge);
  return {
    ...paidStage(grading(collectionJudge), paths, options),
    // Its earlier judgments are its output, not an input: an edit of one
    // makes it stale through its output fingerprints.
    inputs: collectionJudge.pooledSystems.map((system) =>
      under(paths.run(system)),
    ),
    outputs: [under(paths.judgments)],
    definition: {
      pool: collectionJudge.poolDepth,
      ...judgeRequest(
        collectionJudge,
        judgedSplit(collectionJudge, collectionKey),
      ),
    },
  };
}

// The judge-check stage of a split that people graded and a judge. Its pairs
// are the collection's, so no run is its input.
function judgeCheckStage(
  checkedJudge: CheckedJudge,
  { outDir, collectionKey, under, ...options }: JudgeStageOptions,
): Stage {
  const paths = CollectionJudgePaths.from(outDir, checkedJudge);
  return {
    ...paidStage(checking(checkedJudge), paths, options),
    inputs: [],
    outputs: [under(paths.judgeChecks)],
    definition: judgeRequest(
      checkedJudge,
      judgedSplit(checkedJudge, collectionKey),
    ),
  };
}

// What both stages of a judge share: a person starts them, and their grades
// were paid for.
function paidStage(
  stage: JudgeStage,
  paths: CollectionJudgePaths,
  options: Pick<JudgeStageOptions, 'loadCollection' | 'judging' | 'emit'>,
): Pick<Stage, 'name' | 'trigger' | 'removalPolicy' | 'code' | 'run'> {
  return {
    name: judgeStageName(stage),
    trigger: 'manual',
    removalPolicy: 'retain',
    code: judgeCode(stage.on),
    run: ({ signal }) => judge(stage, paths, { ...options, signal }),
  };
}

// What makes the judge send a pair as another request.
// Each route sends it as a request of its own model and settings.
// No scale: a hole is a pair with no grade, whatever a grade's value, so a
// change of scale stales score, not the paid judge. No budget: it changes
// no grade.
function judgeRequest(
  { routed, declared }: Pick<SplitJudge, 'routed' | 'declared'>,
  texts: { readonly [key: string]: JsonValue },
): { readonly [key: string]: JsonValue } {
  return {
    // JSON already (the loader checks them); the parse gives them JSON's type.
    routes: routed.models.map(({ model, settings }) => ({
      model,
      settings: z.json().parse(settings),
    })),
    sampling: z.json().parse(declared.sampling),
    prompt: declared.prompt.prompt,
    ...texts,
  };
}

// The split whose texts a judge's prompts hold.
function judgedSplit(
  { loader, split }: SplitJudge,
  collectionKey: SplitKey,
): { readonly [key: string]: JsonValue } {
  return {
    collection: splitRead(collectionKey, loader, split),
    ...judgeLayoutEntry(loader, split),
  };
}

// The split as a stage reads it: its key, and the columns that its layout
// reads. Only a definition holds the columns, never the key of a held-out split
// or of a confirmation record, which are the data's (ADR 0007).
function splitRead(
  collectionKey: SplitKey,
  loader: Evaluation<QueryType>['collection'],
  split: string,
): { readonly [key: string]: JsonValue } {
  return { ...collectionKey, ...columnsEntry('columns', loader.layout(split)) };
}

// No key rather than an empty value when each column is the default one, so
// such a collection keeps the definitions that its lock holds.
function columnsEntry(
  key: string,
  layout: Pick<Layout, 'columns'>,
): { readonly [key: string]: JsonValue } {
  const columns = layout.columns();
  return Object.keys(columns).length === 0 ? {} : { [key]: columns };
}

// In the definition of each stage that renders a judge's prompts, and of no
// run or confirmation record, whose systems never read it. No key rather than
// a null: a collection that declares no judgeLayout keeps the definitions that
// its lock holds.
function judgeLayoutEntry(
  loader: Evaluation<QueryType>['collection'],
  split: string,
): { readonly [key: string]: JsonValue } {
  const layout = loader.judgeLayout(split);
  return layout === undefined
    ? {}
    : {
        judgeLayout: layout.toJSON(),
        ...columnsEntry('judgeColumns', layout),
      };
}

function judgeCode({
  judge,
  collection,
}: SplitJudge): readonly [URL, ...URL[]] {
  return [
    stagesModule,
    pathToFileURL(judge.file),
    pathToFileURL(collection.file),
  ];
}

// The verdict of a check on its judge. Its file is data, all of it in the
// definition, and its marks are in no judge-check stage's: a new mark decides
// again and sends nothing.
async function checkStage(
  loaded: LoadedCheck,
  {
    outDir,
    snapshotKey,
    under,
    loadCollection,
    emit,
  }: {
    readonly outDir: string;
    readonly snapshotKey: (
      collection: DeclaredCollection,
      split: string,
    ) => Promise<SplitKey>;
    readonly under: (path: string) => string;
    readonly loadCollection: LoadCollection;
    readonly emit: Emit<StagesEvent>;
  },
): Promise<Stage> {
  const { name, judge: judgeFile, parts } = loaded;
  const { judge: declared } = loaded.check;
  const files = new Set([
    judgeFile.file,
    ...parts.map(({ collection }) => collection.file),
  ]);
  return {
    name: stageNames.check(name),
    trigger: 'automatic',
    removalPolicy: 'delete',
    inputs: parts.map(({ collection, split }) =>
      judgmentsGlob(
        under(
          CollectionJudgePaths.from(outDir, {
            collection,
            split,
            judge: judgeFile,
          }).judgeChecks,
        ),
      ),
    ),
    outputs: [under(checkFile(outDir, loaded))],
    definition: {
      ...judgeRequest(
        { routed: new RoutedJudge(declared), declared },
        {
          collection: await Promise.all(
            parts.map(async ({ collection, graded, split }) => {
              const declaredCollection = new DeclaredCollection(
                collection,
                graded,
              );
              const key = await snapshotKey(declaredCollection, split);
              return splitRead(key, graded, split);
            }),
          ),
        },
      ),
      parts: parts.map(({ collection, split, graded, pass }) => ({
        collection: collection.name,
        split,
        ...graded.grades.toJSON(),
        ...judgeLayoutEntry(graded, split),
        pass: pass ?? null,
      })),
    },
    code: [stagesModule, ...[...files].map((file) => pathToFileURL(file))],
    run: () => check(loaded, outDir, loadCollection, emit),
  };
}

// The agreement of the check's grades with the people's. Only the grades
// that the judge would give now count, so the stage reads the judge's
// request. The ranking reads the runs and the measures of the evaluations
// only when they pool enough systems for a tau.
function agreementStage(
  collectionJudge: CollectionJudge,
  loader: CollectionLoader<QueryType, Splits, 'HumanGrades'>,
  {
    paths,
    request,
    code,
    under,
    loadCollection,
    emit,
  }: {
    readonly paths: CollectionJudgePaths;
    readonly request: { readonly [key: string]: JsonValue };
    readonly code: readonly [URL, ...URL[]];
    readonly under: (path: string) => string;
    readonly loadCollection: LoadCollection;
    readonly emit: Emit<StagesEvent>;
  },
): Stage {
  const {
    collection,
    split,
    judge: judgeFile,
    pooledSystems,
  } = collectionJudge;
  const ranked = pooledSystems.length >= rankingFloor;
  const measures = rankedMeasures(collectionJudge);
  return {
    name: stageNames.agreement(collection.name, split, judgeFile.name),
    trigger: 'automatic',
    removalPolicy: 'delete',
    inputs: [
      judgmentsGlob(under(paths.judgeChecks)),
      ...(ranked
        ? pooledSystems.map((system) => under(paths.run(system)))
        : []),
    ],
    outputs: [under(paths.agreement)],
    definition: {
      ...request,
      ...loader.grades.toJSON(),
      systems: pooledSystems,
      ...slicesEntry(judgedSlices(collectionJudge)),
      measures: ranked ? measures.map(({ name }) => name) : null,
    },
    code: ranked
      ? [
          ...code,
          ...collectionJudge.evaluations.map(({ file }) => pathToFileURL(file)),
        ]
      : code,
    run: () =>
      agree(collectionJudge, loader, paths, {
        measures,
        loadCollection,
        emit,
      }),
  };
}

// The measures of the evaluations that pool the split and the judge, one of
// each name: of two that declare one name, the first's.
function rankedMeasures(collectionJudge: CollectionJudge): readonly Measure[] {
  const firsts = new Map<string, Measure>();
  for (const { evaluation } of collectionJudge.evaluations)
    for (const measure of evaluation.measures)
      if (!firsts.has(measure.name)) firsts.set(measure.name, measure);
  return [...firsts.values()];
}

// The slices in the definition of a stage that computes them: a score, a past
// run's score, a confirmation and a judge's agreement (ADR 0022). A run, a judge
// and a judge check read none, so a slice asks no grade again. No key with no
// slice, so such an evaluation keeps the definitions that its lock holds.
function slicesEntry(slices: readonly Pick<PairSlice, 'toJSON'>[]): {
  readonly [key: string]: JsonValue;
} {
  return slices.length === 0
    ? {}
    : { slices: slices.map((slice) => slice.toJSON()) };
}

function sliceNames({ slices }: Evaluation<QueryType>): readonly string[] {
  return (slices ?? []).map(({ name }) => name);
}

// Where the scores of the split go, and those of each slice of it.
function scoreFiles(
  paths: Paths,
  evaluation: Evaluation<QueryType>,
): readonly ScorePaths[] {
  return [paths, ...sliceNames(evaluation).map((slice) => paths.slice(slice))];
}

// The coverage's depth in the definition of a stage that writes or reads a
// coverage file, by what sets it.
function coverageEntry(evaluation: Evaluation<QueryType>): {
  readonly [key: string]: JsonValue;
} {
  return evaluation.judge === undefined
    ? { depth: evaluation.depth }
    : { pool: evaluation.pool.depth };
}

// The judgments files that a score of the split reads: its judge's, and none
// of an evaluation with no judge.
function judgmentsInputs(
  outDir: string,
  loaded: LoadedEvaluation,
  split: string,
  under: (path: string) => string,
): Input[] {
  if (loaded.judge === undefined) return [];
  return [judgmentsGlob(under(judgmentsFolder(outDir, loaded, split)))];
}

function judgmentsGlob(folder: string): Input {
  return { glob: `${folder}/*.json`, exclude: [`${folder}/*.batch.json`] };
}

const stagesModule = new URL(import.meta.url);

// The confirm stage of a held-out split: it reads the runs of the baseline
// and the change on the split and the split's judgments, and writes the
// split's record. Manual, so only `capricious confirm` runs it. Its
// definition holds the declaration's hash, so another declaration of the
// decision makes the stage stale, and its run refuses a spent split.
function confirmStage(
  confirming: Confirming,
  {
    root,
    outDir,
    declared,
    collectionJudge,
    under,
    paths,
    runFiles,
    scoring,
    collectionKey,
    declaration,
    loadCollection,
    emit,
  }: {
    readonly root: string;
    readonly outDir: string;
    readonly declared: Declared;
    readonly collectionJudge: CollectionJudge | undefined;
    readonly under: (path: string) => string;
    readonly paths: Paths;
    readonly runFiles: readonly string[];
    readonly scoring: {
      readonly judgments: readonly Input[];
      readonly definition: { readonly [key: string]: JsonValue };
    };
    readonly collectionKey: SplitKey;
    readonly declaration: string;
    readonly loadCollection: LoadCollection;
    readonly emit: Emit<StagesEvent>;
  },
): Stage {
  const { decision, loaded, split, change } = confirming;
  const { selection, confirm, test } = decision.decision;
  const record = DecisionPaths.from(outDir, decision).record(
    split,
    confirmationKey(collectionKey),
  );
  return {
    name: stageNames.confirm(decision.name, split),
    trigger: 'manual',
    // The record spends its held-out split: without it, an uncommitted
    // confirmation could be made a second time (ADR 0007).
    removalPolicy: 'retain',
    inputs: [...runFiles, ...scoring.judgments],
    outputs: [under(record)],
    definition: {
      ...scoring.definition,
      declaration,
      // JSON already (the loader checks it); the parse gives it JSON's type.
      decision: z.json().parse({
        evaluation: loaded.name,
        selection,
        baseline: confirm.baseline,
        change,
        rule: confirm.rule,
        test,
      }),
      higherIsBetter: directions(loaded.evaluation.measures),
    },
    // The evaluation's file declares the measures, and imports the rest.
    code: [stagesModule, pathToFileURL(loaded.file)],
    run: () =>
      confirmSplit(root, confirming, {
        paths,
        record,
        outDir,
        evaluations: declared.evaluations,
        collectionJudge,
        heldOut: declared.heldOut,
        confirmed: declared.confirmed,
        collectionKey,
        declaration,
        loadCollection,
        emit,
      }),
  };
}
