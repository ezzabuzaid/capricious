import { hash, randomUUID } from 'node:crypto';
import {
  glob,
  mkdir,
  opendir,
  readFile,
  readdir,
  stat,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  type BatchEstimate,
  BatchMismatchError,
  type BatchOptions,
  type BatchProgress,
  type BatchRequest,
  ProviderBatch,
  type RequestCounts,
  type Route,
  UnknownPriceError,
} from '@zukhruf/batch';
import {
  type AdjustedVerdict,
  type ModelCall,
  RunLog,
  type SimultaneousInterval,
  type TestedVerdict,
  byName,
  simultaneousNotation,
} from '@zukhruf/evals';
import {
  type AllPairsDesign,
  ComparisonDesign,
  type ComparisonResult,
  type DecisionResult,
  DepthPool,
  JsonDecision,
  JsonVerdicts,
  type ManyToOneDesign,
  type Measure,
  Pool,
  RelevanceEvaluator,
  Run,
  type RunEvaluation,
  RunScorecards,
  type RunScores,
  TestCollection,
  Topics,
  TrecRes,
  TrecRun,
  Unjudged,
  compareRuns,
  decideRuns,
} from '@zukhruf/evals/ranking';
import { HtmlRenderer } from '@zukhruf/evals/report';
import { atomicWrite, createExclusive, isErrno } from '@zukhruf/fs';
import type {
  Input,
  JsonValue,
  Stage,
  StageIdentity,
} from '@zukhruf/incremental';
import { ExitError } from '@zukhruf/process';
import type { QueryType } from '@zukhruf/retrieval';
import { APICallError, LoadAPIKeyError } from 'ai';
import canonicalize from 'canonicalize';
import { z } from 'zod';

import {
  type FilledTopics,
  type GradeScale,
  GradesOffJudgeError,
  HoleFilling,
  type JudgeModel,
  type Judgments,
  JudgmentsFile,
  JudgmentsFileError,
  type Prompt,
  type Sampling,
  gradeOnScale,
  gradesOffJudge,
} from '@capricious/assessor';
import {
  ReportPage,
  type ResumedSpeed,
  type WholeSpeed,
} from '@capricious/report';
import { type Outcome, Runner } from '@capricious/run';

import {
  type Agreement,
  type CheckedPair,
  type RankedMeans,
  agreementLines,
  humanAgreement,
  measureTaus,
  rankingFloor,
} from './agreement.ts';
import { CallScopedRunner, collectCalls } from './call-scope.ts';
import type { CollectionLoader } from './collection-loader.ts';
import type { LoadedComparison } from './comparison-loader.ts';
import type { ResolvedConfig } from './config.ts';
import type { LoadedDecision } from './decision-loader.ts';
import type { Comparison, Evaluation, Judge, System } from './declarations.ts';
import type { DeclaredFile } from './declared-files.ts';
import {
  ChangeNotSetError,
  DeclarationError,
  MissingSpeedRecordError,
  NoJudgeCheckError,
  OverBudgetError,
  PendingRequestsError,
  RecordFileError,
  RunFileError,
  SpentSplitError,
  UngradedTopicsError,
  type UnresolvedOperand,
  UnresolvedOperandError,
  usd,
} from './errors.ts';
import type {
  JudgedLoadedEvaluation,
  LoadedEvaluation,
} from './evaluation-loader.ts';
import { git } from './git.ts';
import { type FilledSplit, gradedCollection } from './grades.ts';
import { type HeldOut, splitKey } from './held-out.ts';
import { type LoadCollection, systemTopics } from './load-collection.ts';
import { recordModelCalls } from './model-calls.ts';
import {
  CollectionJudgePaths,
  ComparisonPaths,
  DecisionPaths,
  DiffPaths,
  Paths,
} from './paths.ts';
import { RunProgress } from './run-journal.ts';
import {
  type WorkerJob,
  answerOnWorkers,
  servingModule,
} from './run-workers.ts';
import { type Segment, type SpeedRecord, speedRecord } from './speed-record.ts';
import type { Splits } from './splits.ts';
import { operandLabel } from './system-ref.ts';

// A comparison's operand: a system as it runs now, or its run file at a git
// revision, by the hash of the blob that the revision resolved to. The
// revision and the run file's path from the root name the blob in an error.
export type Operand =
  | { readonly kind: 'now'; readonly label: string; readonly system: string }
  | {
      readonly kind: 'past';
      readonly label: string;
      readonly system: string;
      readonly at: string;
      readonly path: string;
      readonly blob: string;
    };

// The operands of a comparison that resolved, whole or in part. When the revision of a past
// operand lacks its run file, the comparison is unresolved: its stages are
// declared and fail with the error when they run, so every other stage of
// the root still plans and runs.
type Operands =
  | { readonly kind: 'resolved'; readonly operands: readonly Operand[] }
  | {
      readonly kind: 'unresolved';
      readonly operands: readonly Operand[];
      readonly error: UnresolvedOperandError;
    };

// Each stage loads the collection itself: the pipeline may skip any other.

// A split follows its collection or its evaluation after "@", as DVC names
// each stage of a foreach <stage>@<item> (ADR 0006).
export const stageNames = {
  // A run file is the split's and the system's, so its stage is too:
  // evaluations of one collection share it, and of two collections or two
  // splits do not.
  run: (collection: string, split: string, system: string) =>
    `run:${collection}@${split}/${system}`,
  // A grade is the split's and the judge's (CollectionJudge), so its stages
  // are too: evaluations that declare both share them.
  judge: (collection: string, split: string, judge: string) =>
    `judge:${collection}@${split}/${judge}`,
  'judge-check': (collection: string, split: string, judge: string) =>
    `judge-check:${collection}@${split}/${judge}`,
  // The agreement of a judge check with the people's grades is the check's.
  agreement: (collection: string, split: string, judge: string) =>
    `agreement:${collection}@${split}/${judge}`,
  score: (evaluation: string, split: string) => `score:${evaluation}@${split}`,
  compare: (comparison: string) => `compare:${comparison}`,
  report: (comparison: string) => `report:${comparison}`,
  // A decision confirms its change once on each held-out split (ADR 0007).
  confirm: (decision: string, split: string) => `confirm:${decision}@${split}`,
};

export type Declared = {
  readonly evaluations: readonly LoadedEvaluation[];
  readonly comparisons: readonly LoadedComparison[];
  readonly decisions: readonly LoadedDecision[];
  readonly heldOut: HeldOut;
  readonly confirmed: Confirmations;
};

// A held-out split of a decision that a record of the split's declaration
// and key confirmed, in git or on disk: final, so no stage runs a system on
// it or scores it again, and the record stays as it was first written (ADR
// 0007). The record's text is read in full only to be printed.
export type Confirmed = {
  readonly decision: LoadedDecision;
  readonly split: string;
  readonly stage: string;
  readonly place: Place;
  readonly text: string;
};

// The confirmed splits that a command knows: those found when it declared its
// stages, and each that a confirm stage found of its own declaration when it
// ran.
export class Confirmations {
  readonly #each: Confirmed[];

  constructor(each: readonly Confirmed[]) {
    this.#each = [...each];
  }

  add(confirmed: Confirmed): void {
    this.#each.push(confirmed);
  }

  // In the order of the decisions, then of their held-out splits.
  all(): readonly Confirmed[] {
    return this.#each;
  }

  by(decision: LoadedDecision): readonly Confirmed[] {
    return this.#each.filter((each) => each.decision === decision);
  }

  of(decision: LoadedDecision, split: string): Confirmed | undefined {
    return this.by(decision).find((each) => each.split === split);
  }

  // The confirmed split whose confirm stage the name would be.
  named(stage: string): Confirmed | undefined {
    return this.#each.find((each) => each.stage === stage);
  }
}

// A split that stages run systems on: a split of an evaluation's collection
// that no decision holds out, or a held-out split of a decision whose change
// is set, with the decision's evaluation narrowed to its baseline and its
// change, so its run, judge and confirm stages read those two systems only.
export type SplitRun =
  | {
      readonly kind: 'evaluation';
      readonly loaded: LoadedEvaluation;
      readonly split: string;
    }
  | Confirming;

type Confirming = {
  readonly kind: 'confirmation';
  readonly loaded: LoadedEvaluation;
  readonly split: string;
  readonly decision: LoadedDecision;
  readonly change: string;
};

export function splitRuns({
  evaluations,
  decisions,
  heldOut,
  confirmed,
}: Pick<
  Declared,
  'evaluations' | 'decisions' | 'heldOut' | 'confirmed'
>): SplitRun[] {
  return [
    ...evaluations.flatMap((loaded) =>
      evaluationSplits(loaded, heldOut).map((split): SplitRun => ({
        kind: 'evaluation',
        loaded,
        split,
      })),
    ),
    ...decisions.flatMap((decision) => {
      const { baseline, change, splits } = decision.decision.confirm;
      if (change === undefined) return [];
      const loaded = narrowed(decision.evaluation, [baseline, change]);
      return splits
        .filter((split) => confirmed.of(decision, split) === undefined)
        .map((split): SplitRun => ({
          kind: 'confirmation',
          loaded,
          split,
          decision,
          change,
        }));
    }),
  ];
}

// The splits of an evaluation's collection that its own stages run: every
// split that no decision holds out.
export function evaluationSplits(
  { evaluation }: LoadedEvaluation,
  heldOut: HeldOut,
): string[] {
  return evaluation.collection.splits.filter(
    (split) => heldOut.by(evaluation.collection, split).length === 0,
  );
}

function narrowed(
  loaded: LoadedEvaluation,
  systems: readonly string[],
): LoadedEvaluation {
  const kept = (all: Evaluation<QueryType>['systems']) =>
    Object.fromEntries(
      Object.entries(all).filter(([system]) => systems.includes(system)),
    );
  // Apart, so each keeps its judge with its evaluation.
  return loaded.judge === undefined
    ? {
        ...loaded,
        evaluation: {
          ...loaded.evaluation,
          systems: kept(loaded.evaluation.systems),
        },
      }
    : {
        ...loaded,
        evaluation: {
          ...loaded.evaluation,
          systems: kept(loaded.evaluation.systems),
        },
      };
}

// The evaluations that grade one split of a collection with one judge. Its
// judge and judge-check stages pool the runs of all of them on the split, at
// the deepest of their pools: a grade belongs to a (query, document) pair,
// not to an evaluation, and a pool of depth k keeps every measure at a cutoff
// of k or less exact (TREC DL 2019). No pair is paid twice, and no evaluation
// holds a copy.
export class CollectionJudge {
  readonly collection: DeclaredFile;
  readonly split: string;
  readonly judge: DeclaredFile;
  readonly evaluations: readonly [
    JudgedLoadedEvaluation,
    ...JudgedLoadedEvaluation[],
  ];

  // groupCollectionJudges builds each, so its evaluations share a
  // collection, whose splits are one declaration's, and a judge.
  constructor(
    split: string,
    evaluations: readonly [JudgedLoadedEvaluation, ...JudgedLoadedEvaluation[]],
  ) {
    const [first] = evaluations;
    this.collection = first.collection;
    this.split = split;
    this.judge = first.judge;
    this.evaluations = evaluations;
  }

  // Each system once: evaluations that declare one system of a collection
  // share its run (Stages.from).
  get pooledSystems(): string[] {
    return [
      ...new Set(
        this.evaluations.flatMap(({ evaluation }) =>
          Object.keys(evaluation.systems),
        ),
      ),
    ];
  }

  get poolDepth(): number {
    return Math.max(
      ...this.evaluations.map(({ evaluation }) => evaluation.pool.depth),
    );
  }

  // Its evaluations declare the judge of one file of judges/ and the
  // collection of one file of collections/.
  get declared(): {
    readonly judge: Judge;
    readonly collection: Evaluation<QueryType>['collection'];
  } {
    const [{ evaluation }] = this.evaluations;
    return { judge: evaluation.judge, collection: evaluation.collection };
  }

  // The lowest budget that one of its evaluations declares, and its file: the
  // batch grades the pairs of each evaluation, so it keeps the budget of each.
  get budget(): { readonly usd: number; readonly file: string } | undefined {
    return this.evaluations
      .flatMap(({ file, evaluation }) =>
        evaluation.budget === undefined
          ? []
          : [{ usd: evaluation.budget, file }],
      )
      .toSorted((one, other) => one.usd - other.usd)[0];
  }
}

// One for each split of each collection and judge; an evaluation with no
// judge has none.
export function groupCollectionJudges(
  bySplit: readonly SplitRun[],
): CollectionJudge[] {
  const judged = bySplit.flatMap(({ split, loaded }) =>
    loaded.judge === undefined ? [] : [{ split, loaded }],
  );
  return Map.groupBy(judged, ({ split, loaded: { collection, judge } }) =>
    stageNames.judge(collection.name, split, judge.name),
  )
    .values()
    .flatMap(([first, ...rest]) =>
      first === undefined
        ? []
        : [
            new CollectionJudge(first.split, [
              first.loaded,
              ...rest.map(({ loaded }) => loaded),
            ]),
          ],
    )
    .toArray();
}

// Every stage of a root, and the error of each stage that fails when it
// runs, which the engine plans as stale.
export type Stages = {
  readonly stages: readonly Stage[];
  readonly blocked: ReadonlyMap<string, Error>;
};

// Whether a judge or judge-check stage that runs may send its requests: only
// the commands judge and judge-check send; every other command runs one only
// when it would send none, and refuses it before the send otherwise (#8387).
export type Judging = 'send' | 'no-send';

// Each definition holds the collection's snapshot and the declared layout of
// its split, as Bazel and Nx key by declared inputs: the key parses no file of
// the collection, so declaring the stages parses none. concurrency and workers
// change no output, so no definition holds them.
export const Stages = {
  async from(
    { root, srcDir, outDir }: ResolvedConfig,
    declared: Declared,
    {
      concurrency,
      workers,
      loadCollection,
      judging,
    }: {
      readonly concurrency: number;
      readonly workers: number;
      readonly loadCollection: LoadCollection;
      readonly judging: Judging;
    },
  ): Promise<Stages> {
    const under = (path: string) => posixPath(root, path);
    const url = (file: string) => pathToFileURL(file);
    const keys = new Map<
      Evaluation<QueryType>['collection'],
      Map<string, Promise<JsonValue>>
    >();
    const snapshotKey = (
      collection: Evaluation<QueryType>['collection'],
      split: string,
    ) =>
      keys
        .getOrInsertComputed(collection, () => new Map())
        .getOrInsertComputed(split, async () =>
          splitKey(await collection.snapshot(), collection, split),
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
    const blocked = new Map<string, Error>();
    const ran = splitRuns(declared);
    const collectionJudges = groupCollectionJudges(ran);
    for (const splitRun of ran) {
      const { loaded, split } = splitRun;
      const { name, evaluation, collection } = loaded;
      const paths = Paths.from(outDir, loaded, split);
      const collectionKey = await snapshotKey(evaluation.collection, split);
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
          inputs: [],
          // The speed record changes with each run, and no stage but report
          // reads it, so a new time stales no score (ADR 0003).
          outputs: [under(paths.run(system)), under(paths.speed(system))],
          definition: { depth: evaluation.depth, collection: collectionKey },
          code: [
            stagesModule,
            servingModule,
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
            }),
        });
      }

      // The judge stages of a split and a judge follow the runs of their first
      // evaluation on the split.
      const [collectionJudge] = collectionJudges.filter(
        (each) => each.evaluations[0] === loaded && each.split === split,
      );
      if (collectionJudge !== undefined) {
        const judgePaths = CollectionJudgePaths.from(outDir, collectionJudge);
        stages.push(
          ...judgeStages(collectionJudge, {
            paths: judgePaths,
            collectionKey,
            under,
            loadCollection,
            judging,
          }),
        );
        // The agreement of a judge that no check ran for fails when it
        // runs; plan shows it blocked, with the command that checks.
        if (
          evaluation.collection.peopleGraded().length > 0 &&
          !(await judgeChecked(judgePaths.judgeChecks))
        )
          blocked.set(
            stageNames.agreement(
              collection.name,
              split,
              collectionJudge.judge.name,
            ),
            new NoJudgeCheckError(shown(judgePaths.judgeChecks), name),
          );
      }

      const scoring = {
        judgments: judgmentsInputs(outDir, loaded, split, under),
        definition: {
          measures: evaluation.measures.map(({ name }) => name),
          ...coverageEntry(evaluation),
          ...evaluation.collection.grades.toJSON(),
          ignoreIdenticalIds: evaluation.collection.ignoreIdenticalIds,
          collection: collectionKey,
        },
      };
      if (splitRun.kind === 'confirmation') {
        stages.push(
          confirmStage(splitRun, {
            root,
            outDir,
            declared,
            under,
            paths,
            runFiles,
            scoring,
            collectionKey,
            declaration: declarationHash(
              splitRun.decision,
              splitRun.change,
              split,
            ),
            loadCollection,
          }),
        );
        continue;
      }
      scorings.set(stageNames.score(name, split), scoring);
      stages.push({
        name: stageNames.score(name, split),
        trigger: 'automatic',
        inputs: [...runFiles, ...scoring.judgments],
        outputs: systems.flatMap((system) => [
          under(paths.scores(system)),
          under(paths.coverage(system)),
        ]),
        definition: scoring.definition,
        // The evaluation's file declares the measures, and imports the rest.
        code: [stagesModule, url(loaded.file)],
        run: () => score(loaded, split, { outDir, paths }, loadCollection),
      });
    }

    // Before its change is set, a decision has a confirm stage for each held-out
    // split and no other: no system runs on a held-out split before the change
    // is picked on the selection split.
    for (const decision of declared.decisions) {
      if (decision.decision.confirm.change !== undefined) continue;
      const error = await changeNotSet(outDir, decision);
      const records = DecisionPaths.from(outDir, decision);
      for (const split of decision.decision.confirm.splits) {
        const name = stageNames.confirm(decision.name, split);
        blocked.set(name, error);
        stages.push({
          name,
          trigger: 'manual',
          inputs: [],
          outputs: [under(records.record(split))],
          definition: { change: null },
          code: [stagesModule],
          run: () => Promise.reject(error),
        });
      }
    }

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
      const resolution = await resolveOperands(root, loaded, (system) =>
        under(paths.run(system)),
      );
      const { operands } = resolution;
      // Two comparisons that name one past run share its stage, as two
      // evaluations share a run.
      for (const operand of operands) {
        if (operand.kind === 'now') continue;
        const stage = `${scoreStage}:${operand.system}@${operand.blob.slice(0, 12)}`;
        if (pastScores.has(stage)) continue;
        pastScores.add(stage);
        stages.push({
          name: stage,
          trigger: 'automatic',
          inputs: [...scoring.judgments],
          outputs: [
            under(paths.pastScores(operand.system, operand.blob)),
            under(paths.pastCoverage(operand.system, operand.blob)),
          ],
          definition: { blob: operand.blob, ...scoring.definition },
          code: [stagesModule, url(evaluation.file)],
          run: () =>
            scorePast(
              root,
              evaluation,
              split,
              { outDir, paths },
              operand,
              loadCollection,
            ),
        });
      }
      const scoresFiles = operands.map((operand) =>
        under(operandScoresPath(paths, operand)),
      );
      const coverageFiles = operands.map((operand) =>
        under(operandCoveragePath(paths, operand)),
      );
      // The label of each past operand with its blob, or with the revision and
      // the path that did not resolve: a revision that moves with no change of
      // the run file changes nothing, and one that gains the file makes the
      // stages stale.
      const past: { readonly [label: string]: JsonValue } = Object.fromEntries([
        ...operands.flatMap((operand) =>
          operand.kind === 'past'
            ? [[operand.label, operand.blob] as const]
            : [],
        ),
        ...(resolution.kind === 'unresolved'
          ? resolution.error.operands.map(
              ({ label, at, path }) =>
                [label, { unresolved: `${at}:${path}` }] as const,
            )
          : []),
      ]);
      // A stage of an unresolved comparison fails with its error when it runs.
      if (resolution.kind === 'unresolved')
        for (const stage of [stageNames.compare(name), stageNames.report(name)])
          blocked.set(stage, resolution.error);
      const speeds = await resolvePastSpeeds(root, operands, (system) =>
        under(paths.speed(system)),
      );
      const [missingSpeed, ...moreMissingSpeeds] = speeds.missing;
      const speedError =
        missingSpeed === undefined
          ? undefined
          : new MissingSpeedRecordError(
              [unrecorded(missingSpeed), ...moreMissingSpeeds.map(unrecorded)],
              evaluation.name,
            );
      if (resolution.kind === 'resolved' && speedError !== undefined)
        blocked.set(stageNames.report(name), speedError);
      const failsIfUnresolved =
        (work: (operands: readonly Operand[]) => Promise<void>) => async () => {
          if (resolution.kind === 'unresolved') throw resolution.error;
          await work(operands);
        };
      const verdicts = under(paths.verdicts);
      // Both stages compare each measure in its own direction, which the
      // evaluation's file declares and neither stage's code holds.
      const higherIsBetter = directions(evaluation.evaluation.measures);
      // The comparison's file is data, all of it in the definition: its code
      // would make the verdicts stale with each edit of a system.
      stages.push(
        {
          name: stageNames.compare(name),
          trigger: 'automatic',
          inputs: [...scoresFiles, ...coverageFiles],
          outputs: [verdicts],
          definition: {
            design: comparison.design,
            test: comparison.test,
            past,
            higherIsBetter,
            ...coverageEntry(evaluation.evaluation),
          },
          code: [stagesModule],
          run: failsIfUnresolved((each) => compare(loaded, paths, each)),
        },
        {
          name: stageNames.report(name),
          trigger: 'automatic',
          inputs: [
            ...scoresFiles,
            ...operands.flatMap((operand) =>
              operand.kind === 'now'
                ? [
                    under(paths.run(operand.system)),
                    under(paths.speed(operand.system)),
                  ]
                : [],
            ),
            verdicts,
          ],
          outputs: [under(paths.report)],
          // The verdicts file holds the design and the coverage that the page
          // renders; a past run and its speed record are read from their blobs.
          definition: {
            past,
            speeds: Object.fromEntries([
              ...speeds.blobs
                .entries()
                .map(([label, { blob }]) => [label, blob] as const),
              ...speeds.missing.map(
                ({ label, at, path }) =>
                  [label, { unrecorded: `${at}:${path}` }] as const,
              ),
            ]),
            higherIsBetter,
          },
          code: [stagesModule],
          run: failsIfUnresolved(async (each) => {
            if (speedError !== undefined) throw speedError;
            await report(root, loaded, paths, each, speeds.blobs);
          }),
        },
      );
    }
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

// One judge stage and one judge-check stage of a split and a judge: each
// pools the runs on the split of every evaluation that declares both. A
// collection that people graded adds the agreement stage of the check.
function judgeStages(
  collectionJudge: CollectionJudge,
  {
    paths,
    collectionKey,
    under,
    loadCollection,
    judging,
  }: {
    readonly paths: CollectionJudgePaths;
    readonly collectionKey: JsonValue;
    readonly under: (path: string) => string;
    readonly loadCollection: LoadCollection;
    readonly judging: Judging;
  },
): Stage[] {
  const { collection, split, judge: judgeFile } = collectionJudge;
  const declared = collectionJudge.declared.judge;
  const runFiles = collectionJudge.pooledSystems.map((system) =>
    under(paths.run(system)),
  );
  // What makes the judge send a pair as another request.
  // Each route sends it as a request of its own model and settings.
  const request = {
    // JSON already (the loader checks them); the parse gives them JSON's type.
    routes: judgeModels(declared).map(({ model, settings }) => ({
      model,
      settings: z.json().parse(settings),
    })),
    sampling: z.json().parse(declared.sampling),
    prompt: declared.prompt.prompt,
    collection: collectionKey,
  };
  // No scale: a hole is a pair with no grade, whatever a grade's value, so a
  // change of scale stales score, not the paid judge. No budget: it changes
  // no grade.
  const definition = { pool: collectionJudge.poolDepth, ...request };
  const code = [
    stagesModule,
    pathToFileURL(judgeFile.file),
    pathToFileURL(collection.file),
  ] as const;
  return [
    {
      name: stageNames.judge(collection.name, split, judgeFile.name),
      trigger: 'manual',
      // Its earlier judgments are its output, not an input: an edit of one
      // makes it stale through its output fingerprints.
      inputs: runFiles,
      outputs: [under(paths.judgments)],
      definition,
      code,
      run: ({ signal }) =>
        judge(collectionJudge, paths, 'judge', {
          loadCollection,
          judging,
          signal,
        }),
    },
    {
      name: stageNames['judge-check'](collection.name, split, judgeFile.name),
      trigger: 'manual',
      inputs: runFiles,
      outputs: [under(paths.judgeChecks)],
      definition,
      code,
      run: ({ signal }) =>
        judge(collectionJudge, paths, 'judge-check', {
          loadCollection,
          judging,
          signal,
        }),
    },
    ...collectionJudge.declared.collection.peopleGraded().map((graded) =>
      agreementStage(collectionJudge, graded, {
        paths,
        request,
        code,
        under,
        loadCollection,
      }),
    ),
  ];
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
  }: {
    readonly paths: CollectionJudgePaths;
    readonly request: { readonly [key: string]: JsonValue };
    readonly code: readonly [URL, ...URL[]];
    readonly under: (path: string) => string;
    readonly loadCollection: LoadCollection;
  },
): Stage {
  const {
    collection,
    split,
    judge: judgeFile,
    pooledSystems,
  } = collectionJudge;
  const checks = under(paths.judgeChecks);
  const ranked = pooledSystems.length >= rankingFloor;
  const measures = rankedMeasures(collectionJudge);
  return {
    name: stageNames.agreement(collection.name, split, judgeFile.name),
    trigger: 'automatic',
    inputs: [
      { glob: `${checks}/*.json`, exclude: [`${checks}/*.batch.json`] },
      ...(ranked
        ? pooledSystems.map((system) => under(paths.run(system)))
        : []),
    ],
    outputs: [under(paths.agreement)],
    definition: {
      ...request,
      ...loader.grades.toJSON(),
      systems: pooledSystems,
      measures: ranked ? measures.map(({ name }) => name) : null,
    },
    code: ranked
      ? [
          ...code,
          ...collectionJudge.evaluations.map(({ file }) => pathToFileURL(file)),
        ]
      : code,
    run: () =>
      agree(collectionJudge, loader, paths, { measures, loadCollection }),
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

export async function agree(
  collectionJudge: CollectionJudge,
  loader: CollectionLoader<QueryType, Splits, 'HumanGrades'>,
  paths: CollectionJudgePaths,
  {
    measures,
    loadCollection,
  }: {
    readonly measures: readonly Measure[];
    readonly loadCollection: LoadCollection;
  },
): Promise<void> {
  const { split, pooledSystems, evaluations } = collectionJudge;
  if (!(await judgeChecked(paths.judgeChecks)))
    throw new NoJudgeCheckError(shown(paths.judgeChecks), evaluations[0].name);
  const declared = collectionJudge.declared.judge;
  const { grades } = declared.prompt;
  const { scale, collection } = await loadCollection(loader, split);
  if (scale.relevance === 'graded') {
    const offJudge = gradesOffJudge(collection.qrels, grades);
    if (offJudge.length > 0) throw new GradesOffJudgeError(grades, offJudge);
  }
  const { sources, judgments } = await readJudgments(paths.judgeChecks);
  const checked = checkedGrades(judgments, grades);
  const { qrels, corpus } = collection;
  // The checked pairs that people graded: a check pools no other.
  const peopleGraded = [...checked].flatMap(([query, documents]) =>
    qrels.queries.has(query)
      ? [...documents.keys()]
          .filter(
            (document) =>
              qrels.case(query).expected.has(document) && corpus.has(document),
          )
          .map((document) => ({ query, document }))
      : [],
  );
  const prompts = await declared.prompt.prompts(
    collection,
    peopleGraded,
    judgeModels(declared),
  );
  const pairs = prompts.flatMap(({ query, document, requests }) => {
    const human = qrels.case(query).expected.get(document);
    const byRequest = checked.get(query)?.get(document);
    // Routes that send the same model and settings render the same request
    // (SciFact's three providers of one model), so a check is looked up once
    // for each distinct request, not once for each route.
    const [first, second] = [...new Set(requests)].flatMap(
      (request) => byRequest?.get(request) ?? [],
    );
    if (human === undefined || first === undefined) return [];
    // One grade for each pair, as one judge for each hole (HoleFilling).
    if (second !== undefined)
      throw new TypeError(
        `The pair of query ${query} and document ${document} is checked with the request the judge sends now by both checks ${first.check} and ${second.check} of ${shown(paths.judgeChecks)}; each pair takes the grade of one check`,
      );
    return [{ query, document, human, judge: first.grade }];
  });
  const [firstPair, ...morePairs] = pairs;
  const agreement: Agreement =
    firstPair === undefined
      ? { kind: 'no-pairs' }
      : {
          ...humanAgreement([firstPair, ...morePairs], scale, grades),
          ranking:
            pooledSystems.length < rankingFloor
              ? { systems: pooledSystems, tooFew: true }
              : {
                  systems: pooledSystems,
                  measures: measureTaus(
                    pooledSystems,
                    measures.map(({ name }) => name),
                    rankedMeans(collection, pairs, {
                      scale,
                      measures,
                      runs: await readRuns(pooledSystems, paths),
                    }),
                  ),
                },
        };
  await mkdir(dirname(paths.agreement), { recursive: true });
  await writeFile(paths.agreement, `${JSON.stringify(agreement, null, 2)}\n`);
  console.log(
    `${sources.length} checks: ${pairs.length} of their grades are of pairs that people graded, with the request the judge sends now`,
  );
  for (const line of agreementLines(agreement)) console.log(line);
  console.log(shown(paths.agreement));
}

// Whether a judge-check ran: it makes its folder before it grades, so a
// check that pooled no pair that people graded leaves the folder empty.
async function judgeChecked(folder: string): Promise<boolean> {
  try {
    await readdir(folder);
    return true;
  } catch (error) {
    if (isErrno(error, 'ENOENT')) return false;
    throw error;
  }
}

// Each system's mean score under the people's grades of the checked pairs and
// under the judge's grades of the same pairs, put on the collection's scale
// as the filled qrels put them.
function rankedMeans(
  collection: TestCollection<QueryType>,
  pairs: readonly CheckedPair[],
  {
    scale,
    measures,
    runs,
  }: {
    readonly scale: GradeScale;
    readonly measures: readonly Measure[];
    readonly runs: readonly Run[];
  },
): RankedMeans {
  const qrels = (grade: (pair: CheckedPair) => number): Grades => {
    const grades = new Map<string, Map<string, number>>();
    for (const pair of pairs)
      grades
        .getOrInsertComputed(pair.query, () => new Map())
        .set(pair.document, grade(pair));
    return grades;
  };
  const means = (grades: Grades) => {
    const evaluator = new RelevanceEvaluator(
      gradedCollection(collection, grades),
      measures,
    );
    return new Map(
      runs.map((run) => [run.name, evaluator.evaluate(run).meanScores]),
    );
  };
  return {
    human: means(qrels((pair) => pair.human)),
    judge: means(qrels((pair) => gradeOnScale(pair.judge, scale))),
  };
}

// Each past operand resolves to the blob of its run file at its revision,
// so a stage reads what its definition holds. A revision without the file
// leaves the comparison unresolved, not the root: only its own stages fail.
async function resolveOperands(
  root: string,
  { file, comparison }: LoadedComparison,
  runFile: (system: string) => string,
): Promise<Operands> {
  const unresolved: UnresolvedOperand[] = [];
  const operands: Operand[] = [];
  for (const ref of ComparisonDesign.from(comparison.design).systems) {
    if (typeof ref === 'string') {
      operands.push({ kind: 'now', label: ref, system: ref });
      continue;
    }
    const path = runFile(ref.system);
    const resolved = await git(root, [
      'rev-parse',
      '--verify',
      '--quiet',
      '--end-of-options',
      `${ref.at}:./${path}`,
    ]);
    if (resolved.exitCode === 1) {
      unresolved.push({ label: operandLabel(ref), at: ref.at, path });
      continue;
    }
    if (resolved.exitCode !== 0) throw new ExitError('git rev-parse', resolved);
    operands.push({
      kind: 'past',
      label: operandLabel(ref),
      system: ref.system,
      at: ref.at,
      path,
      blob: resolved.stdout.trim(),
    });
  }
  const [first, ...more] = unresolved;
  return first === undefined
    ? { kind: 'resolved', operands }
    : {
        kind: 'unresolved',
        operands,
        error: new UnresolvedOperandError(file, [first, ...more]),
      };
}

function unrecorded({ at, path }: UnresolvedOperand): string {
  return `the revision ${at} has no ${path}`;
}

// A past operand's speed record: the hash of its blob, and the revision and
// the path that name it in an error.
type PastSpeed = { readonly blob: string; readonly file: string };

// The blob of each past operand's speed record at its revision, by label.
// Only report reads it, so a revision that lacks it blocks the report and
// not the comparison.
async function resolvePastSpeeds(
  root: string,
  operands: readonly Operand[],
  speedFile: (system: string) => string,
): Promise<{
  readonly blobs: ReadonlyMap<string, PastSpeed>;
  readonly missing: readonly UnresolvedOperand[];
}> {
  const blobs = new Map<string, PastSpeed>();
  const missing: UnresolvedOperand[] = [];
  for (const operand of operands) {
    if (operand.kind === 'now') continue;
    const path = speedFile(operand.system);
    const resolved = await git(root, [
      'rev-parse',
      '--verify',
      '--quiet',
      '--end-of-options',
      `${operand.at}:./${path}`,
    ]);
    if (resolved.exitCode === 1) {
      missing.push({ label: operand.label, at: operand.at, path });
      continue;
    }
    if (resolved.exitCode !== 0) throw new ExitError('git rev-parse', resolved);
    blobs.set(operand.label, {
      blob: resolved.stdout.trim(),
      file: `${operand.at}:${path}`,
    });
  }
  return { blobs, missing };
}

// A path from a folder with / on every platform, as the lock and git name a
// file.
function posixPath(from: string, path: string): string {
  return relative(from, path).split(sep).join('/');
}

async function pastRun(
  root: string,
  { at, path, blob, system }: Extract<Operand, { readonly kind: 'past' }>,
): Promise<Run> {
  const read = await git(root, ['cat-file', 'blob', blob]);
  if (read.exitCode !== 0) throw new ExitError('git cat-file', read);
  return parseRun(`${at}:${path}`, read.stdout, system);
}

function operandScoresPath(paths: Paths, operand: Operand): string {
  return operand.kind === 'now'
    ? paths.scores(operand.system)
    : paths.pastScores(operand.system, operand.blob);
}

function operandCoveragePath(paths: Paths, operand: Operand): string {
  return operand.kind === 'now'
    ? paths.coverage(operand.system)
    : paths.pastCoverage(operand.system, operand.blob);
}

// The runner's own coverage of a run, Unjudged@k (trec_eval's unj): the
// share of its top that no one graded. No evaluation declares it, and it is
// written to no scores file: the declared measures are the user's.
function unjudgedCoverage(depth: number): Measure {
  return new Unjudged({ k: depth });
}

// The top that a run's coverage reads: of a judged evaluation, its pool's
// depth, the top that the judge grades; of one with no judge, the run's whole
// depth, which the collection's qrels alone grade (ADR 0011).
function coverageDepth(evaluation: Evaluation<QueryType>): number {
  return evaluation.judge === undefined
    ? evaluation.depth
    : evaluation.pool.depth;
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
  const judgments = under(judgmentsFolder(outDir, loaded, split));
  return [
    { glob: `${judgments}/*.json`, exclude: [`${judgments}/*.batch.json`] },
  ];
}

function judgmentsFolder(
  outDir: string,
  { collection, judge }: JudgedLoadedEvaluation,
  split: string,
): string {
  return CollectionJudgePaths.from(outDir, { collection, split, judge })
    .judgments;
}

const stagesModule = new URL(import.meta.url);

export async function runSystem(
  loaded: LoadedEvaluation,
  split: string,
  paths: Paths,
  [name, system]: readonly [string, System<QueryType>],
  {
    srcDir,
    concurrency,
    workers,
    loadCollection,
    signal,
    identity,
  }: {
    readonly srcDir: string;
    readonly concurrency: number;
    readonly workers: number;
    readonly loadCollection: LoadCollection;
    readonly signal: AbortSignal;
    readonly identity: StageIdentity;
  },
): Promise<void> {
  const { evaluation } = loaded;
  const { topics, snapshot } = await systemTopics(
    evaluation.collection,
    split,
    loadCollection,
  );
  const progress = await RunProgress.of(identity, paths.journals, name);
  const earlier = await progress.earlier();
  const queries = [...topics.queries.keys()];
  // Only the queries that no earlier process of the run answered (ADR 0009).
  const asked = queries.filter((query) => !earlier.answers.has(query));
  if (earlier.answers.size > 0)
    console.log(
      `${name}: resumed with ${earlier.answers.size} of ${queries.length} queries answered`,
    );
  const runner = new Runner({
    depth: evaluation.depth,
    concurrency,
    clock: globalThis,
  });
  // A process builds the system only to ask a query, or for a run with no
  // journal: a rerun whose journal holds every answer builds nothing. An
  // abort rejects before any run file is written.
  let now: Answering | undefined;
  if (asked.length === 0 && earlier.segments.length > 0) {
    now = undefined;
  } else if (workers === 1) {
    now = await answerInThread(
      { depth: evaluation.depth, concurrency },
      [name, system],
      { topics, asked, snapshot, signal, progress },
    );
  } else {
    now = await answerWithWorkers(
      { srcDir, evaluation: loaded.name, split, system: name },
      { asked, workers, concurrency, signal, progress },
    );
  }
  // Each query's outcome and calls, of the process that answered it, in the
  // order of the topics' queries, so the run file is the one of a run that
  // never stopped.
  const answers = queries.map(
    (
      query,
    ): {
      readonly outcome: Outcome;
      readonly calls: readonly ModelCall[];
    } => {
      const answered = earlier.answers.get(query);
      if (answered !== undefined) return answered;
      const outcome = now?.outcomes.get(query);
      const calls = now?.calls.get(query);
      if (outcome === undefined || calls === undefined)
        throw new Error(
          `no outcome or model calls were kept of query ${query}`,
        );
      return { outcome, calls };
    },
  );
  const [first, second, ...more] = [
    ...earlier.segments,
    ...(now === undefined ? [] : [now.segment]),
  ];
  if (first === undefined) throw new Error(`no process ran system ${name}`);
  const { run, latencyMs } = runner.assemble(
    name,
    answers.map(({ outcome }) => outcome),
    first.wallMs,
  );
  const path = paths.run(name);
  await mkdir(dirname(path), { recursive: true });
  // A second Ctrl-C takes Node's default exit during this write, so one
  // rename puts the whole run file at the path, or nothing.
  await atomicWrite(path, new TrecRun().stringify(run), {
    clock: globalThis,
  });
  console.log(`${shown(path)}: ${run.queries.size} queries`);
  const perQuery = {
    latencyMs: Object.fromEntries(latencyMs),
    // From the journal for a query an earlier process answered.
    retries: Object.fromEntries(
      answers.map(({ outcome }) => [outcome.query, outcome.retries]),
    ),
    calls: Object.fromEntries(
      answers.map(({ outcome, calls }) => [outcome.query, calls]),
    ),
  };
  const speed: SpeedRecord =
    second === undefined
      ? {
          kind: 'whole',
          build: first.build,
          workers: first.workers,
          concurrency: first.concurrency,
          wallMs: first.wallMs,
          ...perQuery,
        }
      : { kind: 'resumed', segments: [first, second, ...more], ...perQuery };
  const speedPath = paths.speed(name);
  await atomicWrite(speedPath, `${JSON.stringify(speed, null, 2)}\n`, {
    clock: globalThis,
  });
  console.log(`${shown(speedPath)}: ${latencyMs.size} query times`);
  await progress.ended();
}

// What one process of a run answered: its segment, and the outcome and the
// model calls of each query it asked, by query id.
type Answering = {
  readonly segment: Segment;
  readonly outcomes: ReadonlyMap<string, Outcome>;
  readonly calls: ReadonlyMap<string, readonly ModelCall[]>;
};

// The factory is a system's index time (MTEB's index(corpus)), and the
// retriever's retrieve is its query time (search(queries)), so timing the
// factory times the indexing (#7989). The factory runs in a scope of its own,
// so the model calls of the AI SDK that it makes are the build's.
async function answerInThread(
  {
    depth,
    concurrency,
  }: { readonly depth: number; readonly concurrency: number },
  [name, system]: readonly [string, System<QueryType>],
  {
    topics,
    asked,
    snapshot,
    signal,
    progress,
  }: {
    readonly topics: Topics<QueryType>;
    readonly asked: readonly string[];
    readonly snapshot: string;
    readonly signal: AbortSignal;
    readonly progress: RunProgress;
  },
): Promise<Answering> {
  recordModelCalls();
  await using scope = new AsyncDisposableStack();
  const built = performance.now();
  const { value: retriever, calls: buildCalls } = await collectCalls(() =>
    system(topics, scope, snapshot),
  );
  const build = {
    replayed: false as const,
    latencyMs: performance.now() - built,
    calls: buildCalls,
  };
  console.log(`${name}: indexed in ${Math.round(build.latencyMs)} ms`);
  await progress.began({ build, workers: 1, concurrency });
  const outcomes = new Map<string, Outcome>();
  const calls = new Map<string, readonly ModelCall[]>();
  const started = performance.now();
  const runner = new CallScopedRunner({
    depth,
    concurrency,
    clock: globalThis,
    answered: async (outcome, made) => {
      outcomes.set(outcome.query, outcome);
      calls.set(outcome.query, made);
      await progress.answered(outcome, made, performance.now() - started);
    },
  });
  const left = new Set(asked);
  const [timed] = await runner.run(
    new Topics({
      corpus: topics.corpus,
      queries: new Map(
        [...topics.queries].filter(([query]) => left.has(query)),
      ),
      ignoreIdenticalIds: topics.ignoreIdenticalIds,
    }),
    new Map([[name, retriever]]),
    { signal },
  );
  if (timed === undefined) throw new Error(`system ${name} gave no run`);
  return {
    segment: {
      build,
      workers: 1,
      concurrency,
      wallMs: timed.wallMs,
      queries: asked.length,
    },
    outcomes,
    calls,
  };
}

// Each worker builds its own system and answers a share of the queries
// (ADR 0004); the build is the slowest worker's factory.
async function answerWithWorkers(
  job: WorkerJob,
  {
    asked,
    workers,
    concurrency,
    signal,
    progress,
  }: {
    readonly asked: readonly string[];
    readonly workers: number;
    readonly concurrency: number;
    readonly signal: AbortSignal;
    readonly progress: RunProgress;
  },
): Promise<Answering> {
  const { buildMs, buildCalls, wallMs, outcomes, calls } =
    await answerOnWorkers(job, {
      queries: asked,
      workers,
      concurrency,
      signal,
      built: ({ buildMs, buildCalls }) => {
        console.log(
          `${job.system}: indexed in ${Math.round(buildMs)} ms, the slowest of ${workers} workers`,
        );
        return progress.began({
          build: { replayed: false, latencyMs: buildMs, calls: buildCalls },
          workers,
          concurrency,
        });
      },
      answered: (outcome, made, wallMs) =>
        progress.answered(outcome, made, wallMs),
    });
  return {
    segment: {
      build: { replayed: false, latencyMs: buildMs, calls: buildCalls },
      workers,
      concurrency,
      wallMs,
      queries: asked.length,
    },
    outcomes,
    calls,
  };
}

export type JudgeStage = 'judge' | 'judge-check';

// What a judge stage sends: the prompts of its pairs, each rendered once with
// its request, the pool they are drawn from, the folder of its judgments
// files and the file of its running batch.
type Sending = Pooled & {
  readonly prompts: readonly Prompt[];
  readonly folder: string;
  readonly pendingBatch: string;
};

async function readSending(
  collectionJudge: CollectionJudge,
  paths: CollectionJudgePaths,
  stage: JudgeStage,
  loadCollection: LoadCollection,
): Promise<Sending> {
  const declared = collectionJudge.declared.judge;
  const models = judgeModels(declared);
  if (stage === 'judge') {
    const pooled = await poolFilled(collectionJudge, paths, loadCollection);
    return {
      ...pooled,
      prompts: await declared.prompt.prompts(
        pooled.topics,
        pooled.pool.select('to-grade'),
        models,
      ),
      folder: paths.judgments,
      pendingBatch: paths.pendingBatch,
    };
  }
  const topics = await humanGraded(
    collectionJudge.declared.collection,
    collectionJudge.split,
    loadCollection,
  );
  const pool = await poolRuns(collectionJudge, paths, topics);
  const checked = checkedGrades(
    (await readJudgments(paths.judgeChecks)).judgments,
    declared.prompt.grades,
  );
  return {
    topics,
    pool,
    prompts: (
      await declared.prompt.prompts(topics, pool.select('graded'), models)
    ).filter(({ query, document, requests }) => {
      const byRequest = checked.get(query)?.get(document);
      return !requests.some((request) => byRequest?.has(request));
    }),
    folder: paths.judgeChecks,
    pendingBatch: paths.pendingCheckBatch,
  };
}

// The grades that the checks hold, by query, document and request, each with
// the id of its check. A grade is checked while the judge would send its pair
// as the same request and can give the grade still, as HoleFilling keeps a
// judge's grade: the request holds the rendered prompt and not the grades. A
// failed pair is no grade, so it is sent again.
function checkedGrades(
  checks: readonly Judgments<number>[],
  grades: readonly number[],
): ReadonlyMap<
  string,
  ReadonlyMap<
    string,
    ReadonlyMap<string, readonly { grade: number; check: string }[]>
  >
> {
  const checked = new Map<
    string,
    Map<string, Map<string, { grade: number; check: string }[]>>
  >();
  for (const check of checks)
    for (const [query, documents] of check.qrels)
      for (const [document, { grade, request }] of documents)
        if (grades.includes(grade))
          checked
            .getOrInsertComputed(query, () => new Map())
            .getOrInsertComputed(document, () => new Map())
            .getOrInsertComputed(request, () => [])
            .push({ grade, check: check.id });
  return checked;
}

// The pool of a judge stage and the topics that hold the texts of its pairs.
type Pooled = { readonly topics: Topics<QueryType>; readonly pool: Pool };

// The topics that the judge check pools, with their human grades: DepthPool
// keeps each grade of a TestCollection, and a collection that no one graded
// has none, so its pool holds no pair to check.
async function humanGraded(
  collection: CollectionLoader<QueryType>,
  split: string,
  loadCollection: LoadCollection,
): Promise<Topics<QueryType>> {
  return collection.grades.topics(await loadCollection(collection, split));
}

// Against the filled qrels, so a pair a judge already graded is no hole
// again. Any of its evaluations names the judge command in an error.
async function poolFilled(
  collectionJudge: CollectionJudge,
  paths: CollectionJudgePaths,
  loadCollection: LoadCollection,
): Promise<Pooled> {
  const { pooled } = await filling(
    collectionJudge.evaluations[0],
    collectionJudge.split,
    paths.judgments,
    loadCollection,
  );
  return {
    topics: pooled,
    pool: await poolRuns(collectionJudge, paths, pooled),
  };
}

async function poolRuns(
  collectionJudge: CollectionJudge,
  paths: CollectionJudgePaths,
  topics: Topics<unknown>,
): Promise<Pool> {
  const runs = await readRuns(collectionJudge.pooledSystems, paths);
  return new DepthPool({ depth: collectionJudge.poolDepth }).pool(topics, runs);
}

export async function judge(
  collectionJudge: CollectionJudge,
  paths: CollectionJudgePaths,
  stage: JudgeStage,
  {
    loadCollection,
    judging,
    signal,
  }: {
    readonly loadCollection: LoadCollection;
    readonly judging: Judging;
    readonly signal: AbortSignal;
  },
): Promise<void> {
  const sending = await readSending(
    collectionJudge,
    paths,
    stage,
    loadCollection,
  );
  const { pool, prompts } = sending;
  if (judging === 'no-send' && prompts.length > 0)
    throw new PendingRequestsError(
      stageNames[stage](
        collectionJudge.collection.name,
        collectionJudge.split,
        collectionJudge.judge.name,
      ),
      prompts.length,
      { command: stage, evaluation: collectionJudge.evaluations[0].name },
    );
  await mkdir(sending.folder, { recursive: true });
  console.log(
    stage === 'judge'
      ? `${pool.pairs} pairs: ${pool.judged} judged, ${pool.toGrade} to grade`
      : `${pool.judged} graded pairs: ${pool.judged - prompts.length} checked with the same request, ${prompts.length} to check`,
  );
  await grade(collectionJudge, sending, signal);
}

// A rerun after a crash or an abort attaches to the batch at reference and
// pays nothing twice. The batch refuses a model it has no price for before
// it starts, so the refusal costs nothing.
function newBatch(judge: Judge, pendingBatch: string): ProviderBatch {
  return new ProviderBatch({
    sending: judge.sending,
    progress: progressLines(judge.sending.routes),
    reference: pendingBatch,
    interval: pollInterval,
    clock: globalThis,
  });
}

const pollInterval = 30_000;

// One status line in this many polls of a batch: every 10 minutes, so a wait
// of an hour for a stall prints six, not 120.
const pollsPerStatusLine = 20;

// A line for each batch that starts, stalls or ends, a line for each route
// that refuses to start its batch, with the route that takes its pairs, and a
// line of a running batch's counts once in pollsPerStatusLine of its polls.
// Each route by its place in the judge's sending, from 1, and its model.
function progressLines(
  routes: readonly Route[],
): (progress: BatchProgress) => void {
  const polls = new Map<string, number>();
  const route = (of: Route) => `route ${routes.indexOf(of) + 1} (${of.model})`;
  return (progress) => {
    if (progress.kind === 'refused') {
      const { route: refused, error } = progress;
      const place = routes.indexOf(refused) + 1;
      const next =
        place === routes.length
          ? 'no route is left'
          : `its pairs go to route ${place + 1}`;
      console.log(
        `batch on route ${place} (${refused.model}, ${refused.api.provider}) refused: ${statusLine(error)}; ${next}`,
      );
      return;
    }
    const on = `batch ${progress.batch} on ${route(progress.route)}`;
    switch (progress.kind) {
      case 'started':
        console.log(`${on} started: ${progress.requests} requests`);
        return;
      case 'status': {
        const polled = polls.getOrInsert(progress.batch, 0) + 1;
        polls.set(progress.batch, polled);
        if (polled % pollsPerStatusLine === 0)
          console.log(
            `${on}: ${countsLine(progress.counts)}, no new answer for ${Math.round(progress.sinceProgress / 60_000)} min`,
          );
        return;
      }
      case 'stalled':
        console.log(
          `${on} stalled at ${countsLine(progress.counts)}: batch ${progress.successor} sends the pairs with no answer yet, and the stalled batch runs on beside it`,
        );
        return;
      case 'ended':
        console.log(`${on} ended ${progress.status.status}`);
        return;
    }
  };
}

// A refusal with no response, such as a failed fetch, has no status: the AI
// SDK's APICallError declares statusCode optional.
function statusLine(error: APICallError): string {
  if (error.statusCode === undefined) return error.message;
  return `${error.statusCode} ${error.message}`;
}

// A provider that gives no counts while a batch runs is a state of its own.
function countsLine(counts: RequestCounts | undefined): string {
  if (counts === undefined) return 'no counts from the provider';
  const { completed, failed, total } = counts;
  return `${completed} of ${total} completed, ${failed} failed`;
}

// The model, its sampling and the settings that each route of the judge's
// sending sends the batch with, in the order of the routes, as each grade's
// request and the judgments file hold them.
function judgeModels(judge: Judge): readonly [JudgeModel, ...JudgeModel[]] {
  const [first, ...more] = judge.sending.routes;
  return [
    routeModel(judge, first),
    ...more.map((route) => routeModel(judge, route)),
  ];
}

// The judge's requests name no model or provider options of their own, so
// each route sends its own: a grade's request holds what its route sent.
function routeModel(judge: Judge, route: Route): JudgeModel {
  const { providerOptions } = route;
  const { maxOutputTokens } = judge;
  return {
    model: route.model,
    sampling: judge.sampling,
    settings: {
      ...(providerOptions === undefined ? {} : { providerOptions }),
      ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    },
  };
}

function batchOptions(
  judge: Judge,
  prompts: readonly Prompt[],
  signal: AbortSignal | undefined,
): BatchOptions {
  return {
    requests: prompts.map(({ id, prompt }) => ({
      id,
      type: 'text',
      prompt,
      maxOutputTokens: judge.maxOutputTokens,
      ...callSampling(judge.sampling),
    })),
    output: judge.prompt.output,
    signal,
  };
}

// A fixed sampling sends no temperature: a model that refuses one, such as
// claude-haiku-5-5, would drop it with a warning while every request claimed
// it.
function callSampling(
  sampling: Sampling,
): Pick<BatchRequest, 'temperature' | 'seed'> {
  switch (sampling.kind) {
    case 'temperature': {
      const { temperature, seed } = sampling;
      return seed === undefined ? { temperature } : { temperature, seed };
    }
    case 'fixed':
      return {};
  }
}

async function grade(
  collectionJudge: CollectionJudge,
  sending: Sending,
  signal: AbortSignal,
): Promise<void> {
  const { prompts, folder, pendingBatch } = sending;
  if (prompts.length === 0) {
    console.log('0 pairs to grade');
    return;
  }

  const declared = collectionJudge.declared.judge;
  const batch = newBatch(declared, pendingBatch);
  // One rendering: the batch is sent these prompts, and each grade keeps the
  // request of the route that answered it.
  const models = judgeModels(declared);
  const options = batchOptions(declared, prompts, signal);
  // The count is free and the batch is not: a budget is kept before the send.
  // A resumed batch is paid already.
  const budget = collectionJudge.budget;
  if (budget !== undefined) {
    const estimate = await batch.estimate(options);
    if (
      estimate.status === 'counted' &&
      estimate.cost.high.total_price > budget.usd
    )
      throw new OverBudgetError(shown(budget.file), budget.usd, {
        pairs: estimate.requests,
        inputTokens: estimate.inputTokens,
        maxOutputTokens: estimate.maxOutputTokens,
        low: estimate.cost.low.total_price,
        high: estimate.cost.high.total_price,
      });
    console.log(estimateLine(estimated(estimate, budget.usd)));
  }
  const { routes } = declared.sending;
  const results = batch.send(options);
  const graded = await declared.prompt.read(prompts, routes, results);

  // The batch's reference is gone once its results are read: nothing that
  // can fail comes between the grades and their files. A file holds the
  // grades of one route, as it names the model and the settings they were
  // sent with.
  const written = [];
  for (const [route, grades] of graded) {
    const model = models[routes.indexOf(route)];
    if (model === undefined)
      throw new TypeError(
        `The judge's grades name a route of ${route.model} that its sending does not have`,
      );
    const judgments = {
      id: randomUUID(),
      judge: { ...model, prompt: declared.prompt.prompt },
      ...grades,
    };
    const path = join(folder, `${judgments.id}.json`);
    await new JudgmentsFile(path).write(judgments);
    written.push({ path, judgments });
  }
  for (const { path, judgments } of written)
    judgmentsLines(declared, path, judgments);
}

function judgmentsLines(
  declared: Judge,
  path: string,
  judgments: Judgments<number>,
): void {
  const givenGrades = [...judgments.qrels.values()].flatMap((documents) =>
    [...documents.values()].map(({ grade }) => grade),
  );
  // The judge's grades, least first.
  const [, ...above] = declared.prompt.grades;
  const total = givenGrades.length + judgments.failed.length;
  console.log(shown(path));
  console.log(`judging: ${judgments.id}`);
  console.log(
    `grades: ${declared.prompt.grades.map((grade) => `${grade} ${givenGrades.filter((given) => given === grade).length}`).join(', ')}, failed ${judgments.failed.length}`,
  );
  console.log(
    above
      .map(
        (grade) =>
          `graded ${grade} or more: ${givenGrades.filter((given) => given >= grade).length}/${total}`,
      )
      .join('; '),
  );
  console.log(
    `${judgments.usage.calls} calls: ${judgments.usage.inputTokens} input tokens, ${judgments.usage.outputTokens} output tokens, $${judgments.usage.cost}`,
  );
}

// How many requests a judge stage would send, from the pool of its runs as
// they are: read from the disk alone, with no call of the provider, not even
// its free count.
export async function pendingRequests(
  collectionJudge: CollectionJudge,
  paths: CollectionJudgePaths,
  stage: JudgeStage,
  loadCollection: LoadCollection,
): Promise<number> {
  return (await readSending(collectionJudge, paths, stage, loadCollection))
    .prompts.length;
}

// What a held judge stage would send and pay, for plan: its runs must be up
// to date to pool them. Each count is a free call of the provider's count
// endpoint; nothing is sent.
export type JudgeEstimate =
  | { readonly status: 'runs-stale' }
  // A judgments file of the stage that the judge would refuse to read, such
  // as one written before judges declared their sampling: the pairs to grade
  // are known once it is gone.
  | { readonly status: 'unreadable'; readonly reason: string }
  | {
      readonly status: 'counted';
      readonly pairs: number;
      readonly inputTokens: number;
      readonly maxOutputTokens: number;
      readonly cost: { readonly low: number; readonly high: number };
      readonly attempts: number;
      readonly budget?: number;
    }
  | { readonly status: 'resumed'; readonly pairs: number }
  | {
      readonly status: 'uncounted';
      readonly pairs: number;
      readonly attempts: number;
    }
  | {
      readonly status: 'not-counted';
      readonly pairs: number;
      readonly reason: string;
    };

export async function estimateJudging(
  collectionJudge: CollectionJudge,
  paths: CollectionJudgePaths,
  stage: JudgeStage,
  loadCollection: LoadCollection,
): Promise<JudgeEstimate> {
  let sending: Sending;
  try {
    sending = await readSending(collectionJudge, paths, stage, loadCollection);
  } catch (error) {
    if (error instanceof JudgmentsFileError)
      return { status: 'unreadable', reason: error.message };
    throw error;
  }
  const declared = collectionJudge.declared.judge;
  try {
    const estimate = await newBatch(declared, sending.pendingBatch).estimate(
      batchOptions(declared, sending.prompts, undefined),
    );
    return estimated(estimate, collectionJudge.budget?.usd);
  } catch (error) {
    // What judge would refuse with, a count the provider refused, or no key
    // to count with (the counter reads ANTHROPIC_API_KEY itself and fails with
    // the AI SDK's LoadAPIKeyError): the plan names it and goes on.
    if (
      error instanceof UnknownPriceError ||
      error instanceof BatchMismatchError ||
      APICallError.isInstance(error) ||
      LoadAPIKeyError.isInstance(error)
    )
      return {
        status: 'not-counted',
        pairs: sending.prompts.length,
        reason: error.message,
      };
    throw error;
  }
}

function estimated(
  estimate: BatchEstimate,
  budget: number | undefined,
): Exclude<JudgeEstimate, { readonly status: 'runs-stale' | 'unreadable' }> {
  switch (estimate.status) {
    case 'counted':
      return {
        status: 'counted',
        pairs: estimate.requests,
        inputTokens: estimate.inputTokens,
        maxOutputTokens: estimate.maxOutputTokens,
        cost: {
          low: estimate.cost.low.total_price,
          high: estimate.cost.high.total_price,
        },
        attempts: estimate.attempts,
        ...(budget === undefined ? {} : { budget }),
      };
    case 'resumed':
      return { status: estimate.status, pairs: estimate.requests };
    case 'uncounted':
      return {
        status: estimate.status,
        pairs: estimate.requests,
        attempts: estimate.attempts,
      };
  }
}

export function estimateLine(estimate: JudgeEstimate): string {
  switch (estimate.status) {
    case 'runs-stale':
      return 'pairs unknown until the runs run';
    case 'unreadable':
      return `pairs unknown: ${estimate.reason}`;
    case 'counted': {
      const { pairs, inputTokens, cost, attempts, budget } = estimate;
      const line = `${pairs} pairs, ${inputTokens} input tokens, ${usd(cost.low)} to ${usd(cost.high)} ${attemptsLine(attempts)}`;
      if (budget === undefined) return line;
      return cost.high > budget
        ? `${line}, above the budget of ${usd(budget)}`
        : `${line}, budget ${usd(budget)}`;
    }
    case 'resumed':
      return `${estimate.pairs} pairs in a batch that runs already, nothing new to pay`;
    case 'uncounted':
      return `${estimate.pairs} pairs ${attemptsLine(estimate.attempts)}, cost unknown: a route of the judge has no counter`;
    case 'not-counted':
      return `${estimate.pairs} pairs, not counted: ${estimate.reason}`;
  }
}

// low is the first attempt alone, high every route's attempt at every pair.
function attemptsLine(attempts: number): string {
  return attempts === 1 ? 'in 1 attempt' : `in up to ${attempts} attempts`;
}

export async function score(
  loaded: LoadedEvaluation,
  split: string,
  { outDir, paths }: { readonly outDir: string; readonly paths: Paths },
  loadCollection: LoadCollection,
): Promise<void> {
  const collection = await filledCollection(
    loaded,
    split,
    outDir,
    loadCollection,
  );
  const runs = await readRuns(Object.keys(loaded.evaluation.systems), paths);
  const names = runs.map((run) => run.name);
  const repeated = names.filter((run, index) => names.indexOf(run) !== index);
  if (repeated.length > 0)
    throw new TypeError(
      `Each run of a scoring has its own name, which names its scores file; repeated: ${[...new Set(repeated)].join(', ')}`,
    );
  const { evaluated, coverage, unjudged } = evaluateRuns(
    loaded.evaluation,
    collection,
    runs,
  );
  printMeans(evaluated);
  for (const scores of evaluated) {
    const path = paths.scores(scores.run);
    await writeScores(path, scores);
    console.log(`${shown(path)}: ${scores.scores.size} measures`);
  }
  // Each run's coverage, in its own file, which compare puts beside the
  // verdicts.
  for (const scores of unjudged) {
    const path = paths.coverage(scores.run);
    await writeScores(path, scores);
    console.log(`${shown(path)}: ${coverage.name}`);
  }
  warnScoredUnjudged(loaded, unjudged);
}

// What score scores, and what a smoke run prints and writes nowhere: each
// run under the evaluation's measures, and its coverage.
export function evaluateRuns(
  evaluation: Evaluation<QueryType>,
  collection: TestCollection<QueryType>,
  runs: readonly Run[],
): {
  readonly evaluated: readonly RunEvaluation[];
  readonly coverage: Measure;
  readonly unjudged: readonly RunEvaluation[];
} {
  const evaluator = new RelevanceEvaluator(collection, evaluation.measures);
  const coverage = unjudgedCoverage(coverageDepth(evaluation));
  const coverageEvaluator = new RelevanceEvaluator(collection, [coverage]);
  return {
    evaluated: runs.map((run) => evaluator.evaluate(run)),
    coverage,
    unjudged: runs.map((run) => coverageEvaluator.evaluate(run)),
  };
}

// The means of each run, a row each, under the measures of every evaluation
// of it.
export function printMeans(
  ...evaluations: readonly (readonly RunEvaluation[])[]
): void {
  const rows = new Map<string, Record<string, number>>();
  for (const evaluated of evaluations)
    for (const { run, meanScores } of evaluated)
      rows.set(run, {
        ...rows.get(run),
        ...Object.fromEntries(
          [...meanScores].map(([measure, mean]) => [
            measure,
            Number(mean.toFixed(4)),
          ]),
        ),
      });
  console.table(Object.fromEntries(rows));
}

export function warnScoredUnjudged(
  { name, judge }: LoadedEvaluation,
  unjudged: readonly RunEvaluation[],
): void {
  warnUnjudged(
    unjudged,
    judge === undefined
      ? `they count as not relevant, as ${name} declares no judge`
      : `run capricious judge ${name}`,
  );
}

// A warning, not a refusal: the judge can fail a pair for good, and a hole
// of an evaluation with no judge counts as not relevant.
function warnUnjudged(
  unjudged: readonly RunEvaluation[],
  advice: string,
): void {
  for (const { run, meanScores } of unjudged)
    for (const [measure, mean] of meanScores)
      if (mean > 0)
        console.warn(
          `${run}: ${measure} ${Number(mean.toFixed(4))} > 0: the top holds pairs no one graded; ${advice}`,
        );
}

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
    under,
    paths,
    runFiles,
    scoring,
    collectionKey,
    declaration,
    loadCollection,
  }: {
    readonly root: string;
    readonly outDir: string;
    readonly declared: Declared;
    readonly under: (path: string) => string;
    readonly paths: Paths;
    readonly runFiles: readonly string[];
    readonly scoring: {
      readonly judgments: readonly Input[];
      readonly definition: { readonly [key: string]: JsonValue };
    };
    readonly collectionKey: JsonValue;
    readonly declaration: string;
    readonly loadCollection: LoadCollection;
  },
): Stage {
  const { decision, loaded, split, change } = confirming;
  const { selection, confirm, test } = decision.decision;
  const record = DecisionPaths.from(outDir, decision).record(split);
  return {
    name: stageNames.confirm(decision.name, split),
    trigger: 'manual',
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
        confirmed: declared.confirmed,
        collectionKey,
        declaration,
        loadCollection,
      }),
  };
}

// What a decision's record holds beside evals' JsonDecision (ADR 0007): the
// collection and the split as declared, the split's key, the declaration and
// the queries it confirmed, the commit that HEAD was at, and the splits of
// the data that had scores before it.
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
});

export type ConfirmationRecord = DecisionResult & {
  readonly confirmation: z.infer<typeof confirmation>;
};

// Scores the baseline's and the change's runs of the split, decides with
// evals' decideRuns, and writes the record. A refusal writes nothing, so a
// failed run spends nothing.
export async function confirmSplit(
  root: string,
  { decision, loaded, split, change }: Confirming,
  {
    paths,
    record,
    outDir,
    evaluations,
    confirmed,
    collectionKey,
    declaration,
    loadCollection,
  }: {
    readonly paths: Paths;
    readonly record: string;
    readonly outDir: string;
    readonly evaluations: readonly LoadedEvaluation[];
    readonly confirmed: Confirmations;
    readonly collectionKey: JsonValue;
    readonly declaration: string;
    readonly loadCollection: LoadCollection;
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
  const found = await everyRecord(root);
  const own = spentBy(found, {
    collection: loaded.collection.name,
    split,
    declaration,
    queries,
  });
  if (own !== undefined) {
    const settled = confirmedBy(decision, split, own);
    confirmed.add(settled);
    console.log(confirmedLine(settled));
    await restore(record, own.text);
    return;
  }
  const collection = await filledCollection(
    loaded,
    split,
    outDir,
    loadCollection,
  );
  const runs = await readRuns([confirm.baseline, change], paths);
  const evaluator = new RelevanceEvaluator(collection, measures);
  const scores = runs.map((run) => evaluator.evaluate(run));
  const coverage = unjudgedCoverage(coverageDepth(loaded.evaluation));
  const coverageEvaluator = new RelevanceEvaluator(collection, [coverage]);
  // The record is final, so a later grade changes nothing in it.
  warnUnjudged(
    runs.map((run) => coverageEvaluator.evaluate(run)),
    loaded.judge === undefined
      ? `they count as not relevant, as ${loaded.name} declares no judge`
      : `they count as not relevant in this confirmation; capricious judge ${loaded.name} grades them before confirm`,
  );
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
      scores,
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
  await mkdir(dirname(record), { recursive: true });
  await atomicWrite(record, `${JSON.stringify(written, null, 2)}\n`, {
    clock: globalThis,
  });
  console.log(shown(record));
}

// The stage's own record, when the confirmation it found is not at its path
// (only git holds it, or another root or outDir does): the same bytes, so no
// new confirmation, and the stage's output is there again. A file at the path
// stays as it is.
async function restore(record: string, text: string): Promise<void> {
  await mkdir(dirname(record), { recursive: true });
  if (await createExclusive(record, text, { clock: globalThis }))
    console.log(`${shown(record)}: restored`);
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
    return wellFormed(value.toJSON());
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

export async function readConfirmation(
  path: string,
): Promise<ConfirmationRecord> {
  return parseConfirmation(await readFile(path, 'utf8'), shown(path));
}

// The record of a confirmed split, read in full only to be printed: a record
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

// evals' JsonDecision reads its own keys and leaves capricious's out.
function parseConfirmation(text: string, source: string): ConfirmationRecord {
  try {
    const result = new JsonDecision().parse(text);
    const { confirmation: fields } = z
      .looseObject({ confirmation })
      .parse(JSON.parse(text));
    return { ...result, confirmation: fields };
  } catch (error) {
    if (error instanceof SyntaxError)
      throw new RecordFileError(source, error.message, { cause: error });
    if (error instanceof z.ZodError)
      throw new RecordFileError(source, z.prettifyError(error), {
        cause: error,
      });
    throw error;
  }
}

export function confirmedLine({ stage, place }: Confirmed): string {
  return `${stage}: confirmed ${
    place.kind === 'commit'
      ? `at ${place.commit.slice(0, 12)} (${place.path})`
      : `in ${place.path}`
  }`;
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
  if (declaring.length === 0) return new Confirmations([]);
  const found = await everyRecord(root);
  return new Confirmations(
    declaring.flatMap(({ decision, split, declaration, key }) => {
      const first = found.find(
        ({ confirmation }) =>
          confirmation.declaration === declaration &&
          key !== undefined &&
          canonicalJson(confirmation.snapshot) === canonicalJson(key),
      );
      return first === undefined ? [] : [confirmedBy(decision, split, first)];
    }),
  );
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

// Where a record is: a commit and its path from the repository's top, or a
// file on disk, by its path from the top (from the root outside git).
export type Place =
  | { readonly kind: 'commit'; readonly commit: string; readonly path: string }
  | { readonly kind: 'file'; readonly path: string };

// A record that confirmed queries, where it is, and its text.
type FoundRecord = z.infer<typeof recorded> & {
  readonly place: Place;
  readonly text: string;
};

// Every record of every decision of the repository, whatever its root or its
// outDir: in each commit that git reaches or that a reflog still holds (a
// reset, an amend or an orphan branch keeps it there until gc), so a renamed,
// deleted or reset record counts too, oldest commit first; then each file on
// disk under the repository's top. A repository with no commit gives no log.
// A root outside git has its files on disk only.
async function everyRecord(root: string): Promise<FoundRecord[]> {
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
    if (each !== undefined)
      committed.push({
        ...each,
        place: { kind: 'commit', commit: current, path },
        text: read.stdout,
      });
  }
  return [...committed.toReversed(), ...(await recordsOnDisk(top))];
}

// Each record under the folder, dot folders included, which fs.glob skips:
// a walk that leaves out node_modules and .git and follows no symlink.
async function recordsOnDisk(folder: string): Promise<FoundRecord[]> {
  const found: FoundRecord[] = [];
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
      if (each !== undefined)
        found.push({
          ...each,
          place: {
            kind: 'file',
            path: posixPath(folder, path),
          },
          text,
        });
    }
  };
  await walk(folder);
  return found;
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
// record with a field this version does not know still counts. A file that
// does not read as a record confirmed nothing.
const recorded = z.looseObject({
  name: z.string(),
  confirmation: z.looseObject({
    collection: z.string(),
    split: z.string(),
    snapshot: z.looseObject({ snapshot: z.string() }),
    declaration: z.string(),
    queries: z.array(z.string()),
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
function declarationHash(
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
async function changeNotSet(
  outDir: string,
  { name, evaluation: loaded, decision }: LoadedDecision,
): Promise<ChangeNotSetError> {
  const { selection, confirm } = decision;
  const measure =
    confirm.rule.success[0] ?? confirm.rule.guardrails[0]?.measure;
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

// A past run file scored with today's judgments and measures, as score
// scores the runs of now.
export async function scorePast(
  root: string,
  loaded: LoadedEvaluation,
  split: string,
  { outDir, paths }: { readonly outDir: string; readonly paths: Paths },
  operand: Extract<Operand, { readonly kind: 'past' }>,
  loadCollection: LoadCollection,
): Promise<void> {
  const collection = await filledCollection(
    loaded,
    split,
    outDir,
    loadCollection,
  );
  const run = await pastRun(root, operand);
  const scores = new RelevanceEvaluator(
    collection,
    loaded.evaluation.measures,
  ).evaluate(run);
  const path = paths.pastScores(operand.system, operand.blob);
  await writeScores(path, scores);
  console.log(`${shown(path)}: ${scores.scores.size} measures`);
  const coverage = unjudgedCoverage(coverageDepth(loaded.evaluation));
  const unjudged = new RelevanceEvaluator(collection, [coverage]).evaluate(run);
  const coveragePath = paths.pastCoverage(operand.system, operand.blob);
  await writeScores(coveragePath, unjudged);
  console.log(`${shown(coveragePath)}: ${coverage.name}`);
}

// The verdicts file holds no time and no hash: the same scores give the same
// bytes. Each operand's scores and coverage go by its label, so a system and
// its past version are two runs.
export async function compare(
  { name, comparison, evaluation }: LoadedComparison,
  paths: ComparisonPaths,
  operands: readonly Operand[],
): Promise<void> {
  const scores = await Promise.all(
    operands.map(async (operand) => ({
      ...(await readScores(operandScoresPath(paths, operand))),
      run: operand.label,
    })),
  );
  const k = coverageDepth(evaluation.evaluation);
  const { name: measure } = unjudgedCoverage(k);
  const coverage = {
    k,
    unjudged: Object.fromEntries(
      await Promise.all(
        operands.map(async (operand) => {
          const path = operandCoveragePath(paths, operand);
          const queries = (await readScores(path)).scores.get(measure);
          if (queries === undefined)
            throw new TypeError(`${shown(path)} holds no ${measure}`);
          // The mean over the queries, as the score stage's table gives it.
          const sum = queries
            .values()
            .reduce((total, value) => total + value, 0);
          return [operand.label, sum / queries.size] as const;
        }),
      ),
    ),
  };
  const result = compareRuns(
    {
      comparison: name,
      evaluation: evaluation.name,
      design: labelled(comparison.design),
      test: comparison.test,
    },
    scores,
    evaluation.evaluation.measures,
    coverage,
  );
  await mkdir(dirname(paths.verdicts), { recursive: true });
  await writeFile(paths.verdicts, new JsonVerdicts().stringify(result));
  printVerdicts(result);
  console.log(shown(paths.verdicts));
}

// The verdicts of a compare stage that is up to date, as its run printed them,
// read from its file: a cached result is shown, not recomputed.
export async function printComparedVerdicts(
  paths: ComparisonPaths,
): Promise<void> {
  printVerdicts(await readVerdicts(paths.verdicts));
  console.log(shown(paths.verdicts));
}

// The page holds no date: only Trend renders createdAt, and the page has no
// Trend.
export async function report(
  root: string,
  { evaluation }: LoadedComparison,
  paths: ComparisonPaths,
  operands: readonly Operand[],
  pastSpeeds: ReadonlyMap<string, PastSpeed>,
): Promise<void> {
  const result = await readVerdicts(paths.verdicts);
  const logs = await Promise.all(
    operands.map(async (operand) => {
      const scores = operandScoresPath(paths, operand);
      const { file, record } =
        operand.kind === 'now'
          ? await readSpeed(paths.speed(operand.system), evaluation.name)
          : await pastSpeed(root, operand, pastSpeeds);
      const samples = new RunScorecards({
        ...(await readScores(scores)),
        run: operand.label,
      }).samples(
        operand.kind === 'now'
          ? await readRun(paths.run(operand.system), operand.system)
          : renamed(await pastRun(root, operand), operand.label),
      );
      return new RunLog(
        {
          id: operand.label,
          label: operand.label,
          createdAt: (await stat(scores)).mtime,
          ...reportedSpeed(record),
        },
        samples.map((sample) => {
          const latencyMs = record.latencyMs[sample.test];
          if (latencyMs === undefined)
            throw new RangeError(
              `${file} holds no time of query ${sample.test}, which the scores of its run hold: the record is of another run`,
            );
          const calls = record.calls[sample.test];
          if (calls === undefined)
            throw new RangeError(
              `${file} holds no model calls of query ${sample.test}, which the scores of its run hold: the record is of another run`,
            );
          return {
            ...sample,
            call: { replayed: false, latencyMs } as const,
            calls,
          };
        }),
      );
    }),
  );
  const html = new HtmlRenderer().render(
    new ReportPage().page(logs, result, evaluation.evaluation.measures),
  );
  await mkdir(dirname(paths.report), { recursive: true });
  await writeFile(paths.report, html);
  console.log(shown(paths.report));
}

// One system of a comparison as it runs now against its run file at a
// revision that may move, such as HEAD, under the comparison's measures, test
// and split: on demand, as DVC's metrics diff compares the workspace with HEAD
// outside dvc.lock. It scores the past run, compares and renders as the
// stages do, into files that no stage declares (DiffPaths), so the lock
// records none of it (#8777). The scores of now are the score stage's.
export async function diffSystem(
  { root, outDir }: ResolvedConfig,
  loaded: LoadedComparison,
  { system, at }: { readonly system: string; readonly at: string },
  loadCollection: LoadCollection,
): Promise<void> {
  const diffed: LoadedComparison = {
    ...loaded,
    name: `${loaded.name}/${system}`,
    comparison: {
      ...loaded.comparison,
      design: atRevision(loaded.comparison.design, { system, at }),
    },
  };
  const paths = DiffPaths.from(outDir, loaded, system);
  const under = (path: string) => posixPath(root, path);
  const resolution = await resolveOperands(root, diffed, (each) =>
    under(paths.run(each)),
  );
  if (resolution.kind === 'unresolved') throw resolution.error;
  const { operands } = resolution;
  for (const operand of operands)
    if (operand.kind === 'past')
      await scorePast(
        root,
        loaded.evaluation,
        loaded.split,
        { outDir, paths },
        operand,
        loadCollection,
      );
  await compare(diffed, paths, operands);
  const speeds = await resolvePastSpeeds(root, operands, (each) =>
    under(paths.speed(each)),
  );
  const [missing, ...more] = speeds.missing;
  if (missing !== undefined)
    throw new MissingSpeedRecordError(
      [unrecorded(missing), ...more.map(unrecorded)],
      loaded.evaluation.name,
    );
  await report(root, diffed, paths, operands, speeds.blobs);
}

// The comparison's design with the system at the revision as its baseline,
// or as the first of its pair, and the system as it runs now as the other.
function atRevision(
  design: Comparison['design'],
  past: { readonly system: string; readonly at: string },
): Comparison['design'] {
  return design.kind === 'many-to-one'
    ? { ...design, baseline: past, changes: [past.system] }
    : { ...design, systems: [past, past.system] };
}

// The speed of a run as the report shows it: the calls in flight at once are
// @zukhruf/evals' concurrency.
function reportedSpeed(record: SpeedRecord): WholeSpeed | ResumedSpeed {
  const wall = ({
    wallMs,
    workers,
    concurrency,
  }: {
    readonly wallMs: number;
    readonly workers: number;
    readonly concurrency: number;
  }) => ({ ms: wallMs, concurrency: workers * concurrency });
  if (record.kind === 'whole')
    return { kind: 'whole', build: record.build, wall: wall(record) };
  const toSegment = (segment: Segment) => ({
    build: segment.build,
    wall: wall(segment),
    answers: segment.queries,
  });
  const [first, second, ...more] = record.segments;
  return {
    kind: 'resumed',
    segments: [toSegment(first), toSegment(second), ...more.map(toSegment)],
  };
}

// A run's speed record, and the file it names in an error.
type ReadSpeed = { readonly file: string; readonly record: SpeedRecord };

async function readSpeed(path: string, evaluation: string): Promise<ReadSpeed> {
  const file = shown(path);
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (isErrno(error, 'ENOENT'))
      throw new MissingSpeedRecordError([`${file} does not exist`], evaluation);
    throw error;
  }
  return { file, record: parseSpeedRecord(file, text) };
}

async function pastSpeed(
  root: string,
  { label }: Extract<Operand, { readonly kind: 'past' }>,
  speeds: ReadonlyMap<string, PastSpeed>,
): Promise<ReadSpeed> {
  const speed = speeds.get(label);
  if (speed === undefined)
    throw new TypeError(`No speed record was resolved for ${label}`);
  const read = await git(root, ['cat-file', 'blob', speed.blob]);
  if (read.exitCode !== 0) throw new ExitError('git cat-file', read);
  return {
    file: speed.file,
    record: parseSpeedRecord(speed.file, read.stdout),
  };
}

// The schema refuses another shape with a ZodError; the error names the file.
function parseSpeedRecord(file: string, text: string): SpeedRecord {
  try {
    return speedRecord.parse(JSON.parse(text));
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof z.ZodError)
      throw new SyntaxError(`${file}: ${error.message}`, { cause: error });
    throw error;
  }
}

// compare names each operand by its label.
function labelled(
  design: Comparison['design'],
): ManyToOneDesign | AllPairsDesign {
  if (design.kind === 'many-to-one') {
    const [change, ...changes] = design.changes;
    return {
      ...design,
      baseline: operandLabel(design.baseline),
      changes: [operandLabel(change), ...changes.map(operandLabel)],
    };
  }
  const [one, two, ...more] = design.systems;
  return {
    ...design,
    systems: [operandLabel(one), operandLabel(two), ...more.map(operandLabel)],
  };
}

// RunScorecards gives the samples of the run that its scores are of, by name.
function renamed(run: Run, name: string): Run {
  return new Run(
    new Map([...run.queries].map((query) => [query, run.ranked(query)])),
    { name },
  );
}

// A tested verdict that its graph does not reject, whose permutation test
// could not give a p at or below its local level α_j whatever the data: its
// smallest p is above α_j. α_j is known where the interval is two-sided: the
// interval carries it as alpha (evals ADR 0019). A rejected verdict reached its level, and a level of 0 (a
// secondary measure behind a closed gate) is the graph's, which no resample
// count changes, so neither is named. The line holds whether the test drew
// its sign patterns or enumerated them all, which evals does not say.
function unreachable(
  label: string,
  { smallestP }: TestedVerdict,
  interval: SimultaneousInterval,
): string | undefined {
  if (interval.bounds !== 'both') return undefined;
  const { alpha } = interval;
  if (smallestP <= alpha) return undefined;
  return `${label}: this test cannot give a p below ${smallestP.toFixed(4)}, above this hypothesis's local level ${alpha.toFixed(4)}, so it cannot reject: it needs more queries, or more resamples when its p is drawn`;
}

// Each tested verdict shows its marginal interval beside its raw p and its
// simultaneous interval beside its adjusted p: the adjusted p decides the
// verdict, and the simultaneous interval comes from the same graph (#8188).
function printVerdicts(result: ComparisonResult): void {
  const tested = (
    { verdict, adjusted, simultaneous: interval }: AdjustedVerdict,
    outcome: string,
    label: string,
  ) => {
    const { observed, low, high } = verdict.difference;
    console.log(
      `  ${verdict.name}: ${outcome}, difference ${observed.toFixed(4)}, marginal interval [${low.toFixed(4)}, ${high.toFixed(4)}], p ${verdict.p.toFixed(4)}, adjusted p ${adjusted.toFixed(4)}, simultaneous interval ${simultaneousNotation(interval)}`,
    );
    console.log(
      `    ${verdict.improvements} improved, ${verdict.regressions} regressed, ${verdict.ties} tied of ${verdict.tests} queries`,
    );
    const warning = unreachable(label, verdict, interval);
    if (warning !== undefined) console.log(`    ${warning}`);
  };
  // Each run's coverage, in the order given, named apart from a measure of
  // the design: coverage Unjudged@10: porter 0.0090, …
  const { k, unjudged } = result.coverage;
  const coverage = (runs: readonly string[]) =>
    `coverage ${unjudgedCoverage(k).name}: ${runs.map((run) => `${run} ${(unjudged[run] ?? Number.NaN).toFixed(4)}`).join(', ')}`;
  if ('verdicts' in result)
    for (const change of result.verdicts) {
      // A deterministic system against its own past version: every query
      // tied on every measure is no change at all.
      const { tests } = change.primary.verdict;
      if (
        [change.primary, ...change.secondaries].every(
          ({ verdict }) => verdict.ties === verdict.tests,
        )
      ) {
        console.log(
          `${change.change} against ${change.baseline}: unchanged (${tests} of ${tests} queries tied on every measure)`,
        );
        console.log(`  ${coverage([change.change, change.baseline])}`);
        continue;
      }
      console.log(
        `${change.change} against ${change.baseline}: gate ${change.gate}, family of ${change.family}`,
      );
      for (const [at, each] of [
        change.primary,
        ...change.secondaries,
      ].entries()) {
        const outcome = at === 0 ? `${each.result} (primary)` : each.result;
        if ('adjusted' in each) tested(each, outcome, each.verdict.name);
        else console.log(`  ${each.verdict.name}: ${outcome}`);
      }
      console.log(`  ${coverage([change.change, change.baseline])}`);
    }
  else {
    console.log(coverage(result.design.systems));
    for (const { measure, pairs } of result.families) {
      console.log(`${measure}: ${pairs.length} pairs`);
      for (const pair of pairs) {
        const outcome = `${pair.second} against ${pair.first}: ${pair.result}`;
        if ('adjusted' in pair)
          tested(
            pair,
            outcome,
            `${pair.verdict.name}: ${pair.second} against ${pair.first}`,
          );
        else console.log(`  ${pair.verdict.name}: ${outcome}`);
      }
    }
  }
}

type Grades = FilledTopics<number>['grades'];

// The split that score scores: of a collection that no one graded, only the
// queries that the judge graded; of an evaluation with no judge, the
// collection's qrels as they are, where a hole counts as not relevant (ADR
// 0011).
export async function filledCollection(
  loaded: LoadedEvaluation,
  split: string,
  outDir: string,
  loadCollection: LoadCollection,
): Promise<TestCollection<QueryType>> {
  if (loaded.judge === undefined)
    return (await loadCollection(loaded.evaluation.collection, split))
      .collection;
  const folder = judgmentsFolder(outDir, loaded, split);
  const { scored } = await filling(loaded, split, folder, loadCollection);
  if (scored === undefined)
    throw new UngradedTopicsError(shown(folder), loaded.name);
  return scored;
}

async function filling(
  { name, evaluation }: JudgedLoadedEvaluation,
  split: string,
  folder: string,
  loadCollection: LoadCollection,
): Promise<FilledSplit<QueryType>> {
  const { sources, judgments } = await readJudgments(folder);
  const holeFilling = new HoleFilling(
    evaluation.judge.prompt,
    judgeModels(evaluation.judge),
  );
  const filled = await evaluation.collection.grades.fill(
    holeFilling,
    await loadCollection(evaluation.collection, split),
    judgments,
  );
  const { outside, changed } = filled;
  // Warnings, not refusals: the other grades of the file are still the
  // collection's, and they were paid for.
  for (const [at, { id }] of judgments.entries()) {
    const file = shown(sources[at]!);
    const away = outside.filter((pair) => pair.judgments === id);
    const [firstAway] = away;
    if (firstAway !== undefined)
      console.warn(
        `${file}: ${away.length} judged pairs are not in the collection and are not scored, the first query ${firstAway.query} and document ${firstAway.document}`,
      );
    const holes = changed.filter((pair) => pair.judgments === id);
    const [firstHole] = holes;
    if (firstHole !== undefined)
      console.warn(
        `${file}: ${holes.length} judged pairs are holes again, as their query, their passage, or the judge's model, sampling, settings, prompt or grades changed since they were graded, the first query ${firstHole.query} and document ${firstHole.document}; capricious judge ${name} grades them`,
      );
  }
  return filled;
}

// Each judgments file of a folder, as the working directory names it, but
// the running batch's reference.
async function readJudgments(folder: string): Promise<{
  readonly sources: readonly string[];
  readonly judgments: readonly Judgments<number>[];
}> {
  const sources = (
    await Array.fromAsync(
      glob(join(folder, '*.json'), {
        exclude: [join(folder, '*.batch.json')],
      }),
    )
  )
    .map(shown)
    .toSorted();
  const judgments = await Promise.all(
    sources.map((source) => new JudgmentsFile(source).read()),
  );
  return { sources, judgments };
}

// The runs of the systems named, not every file of
// runs/<collection>/<split>/: the evaluations of a collection share that
// folder.
async function readRuns(
  systems: readonly string[],
  paths: { run(system: string): string },
): Promise<Run[]> {
  return Promise.all(
    systems.map((system) => readRun(paths.run(system), system)),
  );
}

async function readRun(path: string, system: string): Promise<Run> {
  return parseRun(shown(path), await readFile(path, 'utf8'), system);
}

// The run stage tags each line with the system's key, so TrecRun refuses a
// line of another tag, as it refuses a bad line, with a RangeError or a
// SyntaxError that names the line; the error names the file too.
function parseRun(file: string, trec: string, system: string): Run {
  try {
    return new TrecRun().parse(trec, { name: system });
  } catch (error) {
    if (error instanceof RangeError || error instanceof SyntaxError)
      throw new RunFileError(file, { cause: error });
    throw error;
  }
}

// A scores file holds trec_eval -q text, each value a full double.
async function writeScores(path: string, scores: RunScores): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, new TrecRes().stringify(scores));
}

// TrecRes refuses a line with a RangeError that names the line; the error
// names the file too.
async function readScores(path: string): Promise<RunScores> {
  const text = await readFile(path, 'utf8');
  try {
    return new TrecRes().parse(text);
  } catch (error) {
    if (error instanceof RangeError)
      throw new SyntaxError(`${path}: ${error.message}`, { cause: error });
    throw error;
  }
}

// JsonVerdicts refuses another shape with a SyntaxError that names the JSON
// path; the error names the file too.
async function readVerdicts(path: string): Promise<ComparisonResult> {
  const text = await readFile(path, 'utf8');
  try {
    return new JsonVerdicts().parse(text);
  } catch (error) {
    if (error instanceof SyntaxError)
      throw new SyntaxError(`${path}: ${error.message}`, { cause: error });
    throw error;
  }
}

function shown(path: string): string {
  return relative(process.cwd(), path);
}
