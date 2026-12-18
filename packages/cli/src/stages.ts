import { hash } from 'node:crypto';
import {
  glob,
  mkdir,
  opendir,
  readFile,
  stat,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  type BatchEstimate,
  BatchMismatchError,
  ProviderBatch,
  UnknownPriceError,
} from '@zukhruf/batch';
import { type ModelCall, byName } from '@zukhruf/evals';
import {
  type AllPairsDesign,
  ComparisonDesign,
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
  type RunScores,
  TestCollection,
  Topics,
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
  type Agreement,
  HoleFilling,
  type Judge,
  JudgeCheck,
  type Judgments,
  JudgmentsFile,
  JudgmentsFileError,
  type Prompt,
  RoutedJudge,
  rankingFloor,
} from '@capricious/assessor';
import {
  type Comparison,
  DeclarationError,
  type DeclaredFile,
  type Evaluation,
  type LoadCollection,
  type Splits,
  type System,
  operandLabel,
  systemTopics,
} from '@capricious/declarations';
import type {
  CollectionLoader,
  FilledSplit,
} from '@capricious/declarations/collection';
import type {
  JudgedLoadedEvaluation,
  LoadedComparison,
  LoadedDecision,
  LoadedEvaluation,
  ResolvedConfig,
} from '@capricious/declarations/loaders';
import { ReportPage } from '@capricious/report';
import {
  type Answering,
  InThread,
  OnWorkers,
  type Outcome,
  type Process,
  type Progress,
  type RunJournal,
  RunJournals,
  type RunSpeed,
  Runner,
  type Segment,
  SpeedRecord,
} from '@capricious/run';

import {
  type Blocked,
  ChangeNotSetError,
  MissingSpeedRecordError,
  OverBudgetError,
  PendingRequestsError,
  SpentSplitError,
  UngradedTopicsError,
  type UnresolvedOperand,
  UnresolvedOperandError,
} from './errors.ts';
import type { Emit, Remedy, StagesEvent, Warning } from './events.ts';
import {
  type ConfirmationRecord,
  SpeedFile,
  parseConfirmation,
  parseRun,
  readRun,
  readScores,
  readSpeed,
  readVerdicts,
  shown,
  writeScores,
} from './files.ts';
import { git } from './git.ts';
import { type HeldOut, splitKey } from './held-out.ts';
import {
  CollectionJudgePaths,
  ComparisonPaths,
  DecisionPaths,
  DiffPaths,
  type JournalPaths,
  Paths,
} from './paths.ts';
import { declaredSystemModule } from './system-module.ts';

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
// 0007). The record's text is read in full only to be shown.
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
  // Its evaluations declare the judge of one file of judges/.
  readonly routed: RoutedJudge<number>;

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
    this.routed = new RoutedJudge(first.evaluation.judge);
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

// Every stage of a root that can run in its state, and each one that cannot:
// the engine plans only the first (ADR 0014).
export type Stages = {
  readonly stages: readonly Stage[];
  readonly blocked: readonly Blocked[];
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
    const blocked: Blocked[] = [];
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
            emit,
          }),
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
            emit,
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
        run: () =>
          score(loaded, split, { outDir, paths }, loadCollection, emit),
      });
    }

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
          inputs: [...scoring.judgments],
          outputs: [
            under(operand.scoresFile(paths)),
            under(operand.coverageFile(paths)),
          ],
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
      const verdicts = under(paths.verdicts);
      // Both stages compare each measure in its own direction, which the
      // evaluation's file declares and neither stage's code holds.
      const higherIsBetter = directions(evaluation.evaluation.measures);
      // The comparison's file is data, all of it in the definition: its code
      // would make the verdicts stale with each edit of a system.
      stages.push({
        name: stageNames.compare(name),
        trigger: 'automatic',
        inputs: [...scoresFiles, ...coverageFiles],
        outputs: [verdicts],
        definition: {
          design: comparison.design,
          test: comparison.test,
          past: operands.pins,
          higherIsBetter,
          ...coverageEntry(evaluation.evaluation),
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
    emit,
  }: {
    readonly paths: CollectionJudgePaths;
    readonly collectionKey: JsonValue;
    readonly under: (path: string) => string;
    readonly loadCollection: LoadCollection;
    readonly judging: Judging;
    readonly emit: Emit<StagesEvent>;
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
    routes: collectionJudge.routed.models.map(({ model, settings }) => ({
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
        judge(collectionJudge, paths, grading, {
          loadCollection,
          judging,
          signal,
          emit,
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
        judge(collectionJudge, paths, checking, {
          loadCollection,
          judging,
          signal,
          emit,
        }),
    },
    ...collectionJudge.declared.collection.peopleGraded().map((graded) =>
      agreementStage(collectionJudge, graded, {
        paths,
        request,
        code,
        under,
        loadCollection,
        emit,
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

export async function agree(
  collectionJudge: CollectionJudge,
  loader: CollectionLoader<QueryType, Splits, 'HumanGrades'>,
  paths: CollectionJudgePaths,
  {
    measures,
    loadCollection,
    emit,
  }: {
    readonly measures: readonly Measure[];
    readonly loadCollection: LoadCollection;
    readonly emit: Emit<StagesEvent>;
  },
): Promise<void> {
  const { split, pooledSystems, evaluations } = collectionJudge;
  const { sources, judgments } = await readJudgments(paths.judgeChecks);
  // Before the first judge-check no check holds a grade, as when none holds
  // a current one, so the agreement has no pair and reads no collection.
  const agreement: Agreement =
    sources.length === 0
      ? { kind: 'no-pairs' }
      : await new JudgeCheck(collectionJudge.routed).agreement(
          await loadCollection(loader, split),
          judgments,
          pooledSystems.length < rankingFloor
            ? { kind: 'too-few', systems: pooledSystems }
            : {
                kind: 'ranked',
                runs: await readRuns(pooledSystems, paths),
                measures,
              },
        );
  await mkdir(dirname(paths.agreement), { recursive: true });
  await writeFile(paths.agreement, `${JSON.stringify(agreement, null, 2)}\n`);
  emit(
    sources.length === 0
      ? {
          type: 'no-judge-check',
          evaluation: evaluations[0].name,
          path: paths.agreement,
        }
      : {
          type: 'agreement',
          checks: sources.length,
          agreement,
          path: paths.agreement,
        },
  );
}

// A comparison's operand: the scores and the coverage of one system that
// compare reads, by the label that the comparison gives it.
interface Operand {
  readonly label: string;
  readonly system: string;
  scoresFile(paths: Paths): string;
  coverageFile(paths: Paths): string;
}

// An operand whose run file and speed record a report reads beside its scores.
interface RecordedOperand extends Operand {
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

  scoresFile(paths: Paths): string {
    return paths.scores(this.system);
  }

  coverageFile(paths: Paths): string {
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

  scoresFile(paths: Paths): string {
    return paths.pastScores(this.system, this.blob);
  }

  coverageFile(paths: Paths): string {
    return paths.pastCoverage(this.system, this.blob);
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
    const scores = new RelevanceEvaluator(
      collection,
      loaded.evaluation.measures,
    ).evaluate(run);
    const path = this.scoresFile(paths);
    await writeScores(path, scores);
    emit({ type: 'scores-written', path, measures: scores.scores.size });
    const coverage = unjudgedCoverage(coverageDepth(loaded.evaluation));
    const unjudged = new RelevanceEvaluator(collection, [coverage]).evaluate(
      run,
    );
    const coveragePath = this.coverageFile(paths);
    await writeScores(coveragePath, unjudged);
    emit({
      type: 'coverage-written',
      path: coveragePath,
      measure: coverage.name,
    });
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
async function resolveOperands(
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

// A path from a folder with / on every platform, as the lock and git name a
// file.
function posixPath(from: string, path: string): string {
  return relative(from, path).split(sep).join('/');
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
    emit,
  }: {
    readonly srcDir: string;
    readonly concurrency: number;
    readonly workers: number;
    readonly loadCollection: LoadCollection;
    readonly signal: AbortSignal;
    readonly identity: StageIdentity;
    readonly emit: Emit<StagesEvent>;
  },
): Promise<void> {
  const { evaluation } = loaded;
  const { topics, snapshot } = await systemTopics(
    evaluation.collection,
    split,
    loadCollection,
  );
  const journal = await runJournal(identity, paths.journals, name);
  const earlier = (await journal?.earlier()) ?? {
    answers: new Map(),
    segments: [],
  };
  const queries = [...topics.queries.keys()];
  // Only the queries that no earlier process of the run answered (ADR 0009).
  const asked = queries.filter((query) => !earlier.answers.has(query));
  if (earlier.answers.size > 0)
    emit({
      type: 'resumed',
      system: name,
      answered: earlier.answers.size,
      queries: queries.length,
    });
  const runner = new Runner({
    depth: evaluation.depth,
    concurrency,
    clock: globalThis,
  });
  // A process builds the system only to ask a query: a rerun whose journal
  // holds every answer builds nothing and adds no segment. An abort rejects
  // before any run file is written.
  const now =
    asked.length === 0
      ? undefined
      : await answerAsked(
          workers === 1
            ? // The factory is a system's index time (MTEB's index(corpus)),
              // and the retriever's retrieve is its query time
              // (search(queries)), so timing the factory times the indexing
              // (#7989).
              new InThread((scope) => system(topics, scope, snapshot), runner)
            : new OnWorkers(
                declaredSystemModule({
                  srcDir,
                  evaluation: loaded.name,
                  split,
                  system: name,
                }),
                { workers, runner },
              ),
          new Topics({
            corpus: topics.corpus,
            queries: new Map(
              [...topics.queries].filter(
                ([query]) => !earlier.answers.has(query),
              ),
            ),
            ignoreIdenticalIds: topics.ignoreIdenticalIds,
          }),
          { name, signal, journal, emit },
        );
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
  if (first === undefined)
    throw new Error(
      `no process answered a query of system ${name}: split ${split} holds none`,
    );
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
  emit({ type: 'run-written', path, queries: run.queries.size });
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
  const speed: RunSpeed =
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
  await atomicWrite(speedPath, new SpeedRecord().stringify(speed), {
    clock: globalThis,
  });
  emit({ type: 'speed-written', path: speedPath, times: latencyMs.size });
  await journal?.ended();
}

// The journal of system's run, keyed by the stage's identity (ADR 0009). An
// untracked stage keeps none and deletes each of the system's, so no later
// run of the same code resumes from an answer older than the runs between.
async function runJournal(
  identity: StageIdentity,
  paths: JournalPaths,
  system: string,
): Promise<RunJournal | undefined> {
  const journals = new RunJournals({ folder: paths.folder, system });
  if (identity.kind === 'untracked') {
    await journals.prune();
    return undefined;
  }
  const journal = await journals.open(identity.fingerprint);
  // The root of the journals ignores itself in git, as pytest's cache folder
  // does, so no root needs a line of its own for it.
  await mkdir(dirname(paths.ignore), { recursive: true });
  await createExclusive(paths.ignore, '*\n', { clock: globalThis });
  return journal;
}

// What one process of a run answered: its segment, and the outcome and the
// model calls of each query it asked, by query id.
async function answerAsked(
  answering: Answering<QueryType>,
  asked: Topics<QueryType>,
  {
    name,
    signal,
    journal,
    emit,
  }: {
    readonly name: string;
    readonly signal: AbortSignal;
    readonly journal: RunJournal | undefined;
    readonly emit: Emit<StagesEvent>;
  },
): Promise<{
  readonly segment: Segment;
  readonly outcomes: ReadonlyMap<string, Outcome>;
  readonly calls: ReadonlyMap<string, readonly ModelCall[]>;
}> {
  const calls = new Map<string, readonly ModelCall[]>();
  let began: Process | undefined;
  // A segment starts with the process's first answer, so a segment of no
  // query, whose wall time is 0, is never written (ADR 0009).
  let segment: Segment | undefined;
  const progress: Progress = {
    began: async (process) => {
      began = process;
      // Each worker builds its own system; the build is the slowest worker's
      // factory (ADR 0004).
      emit({
        type: 'indexed',
        system: name,
        buildMs: process.build.latencyMs,
        workers: process.workers,
      });
      await journal?.began(process);
    },
    answered: async (outcome, made, at) => {
      if (began === undefined)
        throw new Error(`system ${name} answered before it began`);
      calls.set(outcome.query, made);
      segment =
        segment === undefined
          ? { ...began, wallMs: at, queries: 1 }
          : {
              ...segment,
              wallMs: Math.max(segment.wallMs, at),
              queries: segment.queries + 1,
            };
      await journal?.answered(outcome, made, at);
    },
  };
  const outcomes = await answering.answer(asked, { signal, progress });
  if (segment === undefined)
    throw new Error(`system ${name} answered none of its asked queries`);
  return {
    segment,
    outcomes: new Map(outcomes.map((outcome) => [outcome.query, outcome])),
    calls,
  };
}

// What a judge stage sends: the prompts of its pairs, each rendered once with
// its request, the pool they are drawn from, the folder of its judgments
// files and the file of its running batch.
type Sending = {
  readonly pool: Pool;
  readonly prompts: readonly Prompt[];
  readonly folder: string;
  readonly pendingBatch: string;
};

// A judge stage: the command that runs it, what it sends and the event it
// gives before it sends.
export type JudgeStage = {
  readonly command: 'judge' | 'judge-check';
  sending(
    collectionJudge: CollectionJudge,
    paths: CollectionJudgePaths,
    loadCollection: LoadCollection,
    emit: Emit<Warning>,
  ): Promise<Sending>;
  event(sending: Sending): StagesEvent;
};

// The holes of the pool against the filled qrels, so a pair a judge already
// graded is no hole again. Any of its evaluations names the judge command in
// an error.
export const grading: JudgeStage = {
  command: 'judge',
  async sending(collectionJudge, paths, loadCollection, emit) {
    const { pooled } = await filling(
      collectionJudge.evaluations[0],
      collectionJudge.split,
      paths.judgments,
      loadCollection,
      emit,
    );
    const pool = await poolRuns(collectionJudge, paths, pooled);
    return {
      pool,
      prompts: await collectionJudge.routed.prompts(
        pooled,
        pool.select('to-grade'),
      ),
      folder: paths.judgments,
      pendingBatch: paths.pendingBatch,
    };
  },
  event: ({ pool }) => ({ type: 'sending', stage: 'judge', pool }),
};

// The pairs of the pool that people graded, less each that a check holds a
// grade of with the request the judge sends now.
export const checking: JudgeStage = {
  command: 'judge-check',
  async sending(collectionJudge, paths, loadCollection) {
    const topics = await humanGraded(
      collectionJudge.declared.collection,
      collectionJudge.split,
      loadCollection,
    );
    const pool = await poolRuns(collectionJudge, paths, topics);
    const { judgments: checks } = await readJudgments(paths.judgeChecks);
    return {
      pool,
      prompts: await new JudgeCheck(collectionJudge.routed).unchecked(
        topics,
        pool.select('graded'),
        checks,
      ),
      folder: paths.judgeChecks,
      pendingBatch: paths.pendingCheckBatch,
    };
  },
  event: ({ pool, prompts }) => ({
    type: 'sending',
    stage: 'judge-check',
    pool,
    toCheck: prompts.length,
  }),
};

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
    emit,
  }: {
    readonly loadCollection: LoadCollection;
    readonly judging: Judging;
    readonly signal: AbortSignal;
    readonly emit: Emit<StagesEvent>;
  },
): Promise<void> {
  const sending = await stage.sending(
    collectionJudge,
    paths,
    loadCollection,
    emit,
  );
  const { prompts } = sending;
  if (judging === 'no-send' && prompts.length > 0)
    throw new PendingRequestsError(
      stageNames[stage.command](
        collectionJudge.collection.name,
        collectionJudge.split,
        collectionJudge.judge.name,
      ),
      prompts.length,
      {
        command: stage.command,
        evaluation: collectionJudge.evaluations[0].name,
      },
    );
  await mkdir(sending.folder, { recursive: true });
  emit(stage.event(sending));
  await grade(collectionJudge, sending, { signal, emit });
}

// A rerun after a crash or an abort attaches to the batch at reference and
// pays nothing twice. The batch refuses a model it has no price for before
// it starts, so the refusal costs nothing.
function newBatch(
  judge: Judge,
  pendingBatch: string,
  emit: Emit<StagesEvent>,
): ProviderBatch {
  const { routes } = judge.sending;
  return new ProviderBatch({
    sending: judge.sending,
    progress: (progress) => emit({ type: 'batch', progress, routes }),
    reference: pendingBatch,
    interval: pollInterval,
    clock: globalThis,
  });
}

const pollInterval = 30_000;

async function grade(
  collectionJudge: CollectionJudge,
  sending: Sending,
  {
    signal,
    emit,
  }: { readonly signal: AbortSignal; readonly emit: Emit<StagesEvent> },
): Promise<void> {
  const { prompts, folder, pendingBatch } = sending;
  if (prompts.length === 0) {
    emit({ type: 'nothing-to-grade' });
    return;
  }

  const { routed } = collectionJudge;
  const declared = collectionJudge.declared.judge;
  const batch = newBatch(declared, pendingBatch, emit);
  // One rendering: the batch is sent these prompts, and each grade keeps the
  // request of the route that answered it.
  const options = routed.options(prompts, signal);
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
    emit({ type: 'estimated', estimate: estimated(estimate, budget.usd) });
  }
  const graded = await routed.judgments(prompts, batch.send(options));

  // The batch's reference is gone once its results are read: nothing that
  // can fail comes between the grades and their files.
  const written = [];
  for (const judgments of graded) {
    const path = join(folder, `${judgments.id}.json`);
    await new JudgmentsFile(path).write(judgments);
    written.push({ path, judgments });
  }
  for (const { path, judgments } of written)
    emit({
      type: 'judgments-written',
      path,
      judgments,
      grades: declared.prompt.grades,
    });
}

// How many requests a judge stage would send, from the pool of its runs as
// they are: read from the disk alone, with no call of the provider, not even
// its free count.
export async function pendingRequests(
  collectionJudge: CollectionJudge,
  paths: CollectionJudgePaths,
  stage: JudgeStage,
  loadCollection: LoadCollection,
  emit: Emit<Warning>,
): Promise<number> {
  return (await stage.sending(collectionJudge, paths, loadCollection, emit))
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
  emit: Emit<Warning>,
): Promise<JudgeEstimate> {
  let sending: Sending;
  try {
    sending = await stage.sending(collectionJudge, paths, loadCollection, emit);
  } catch (error) {
    if (error instanceof JudgmentsFileError)
      return { status: 'unreadable', reason: error.message };
    throw error;
  }
  try {
    const estimate = await newBatch(
      collectionJudge.declared.judge,
      sending.pendingBatch,
      // An estimate starts no batch, so it gives no progress.
      () => undefined,
    ).estimate(collectionJudge.routed.options(sending.prompts, undefined));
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

export async function score(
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
  emit({ type: 'means', evaluations: [evaluated] });
  for (const scores of evaluated) {
    const path = paths.scores(scores.run);
    await writeScores(path, scores);
    emit({ type: 'scores-written', path, measures: scores.scores.size });
  }
  // Each run's coverage, in its own file, which compare puts beside the
  // verdicts.
  for (const scores of unjudged) {
    const path = paths.coverage(scores.run);
    await writeScores(path, scores);
    emit({ type: 'coverage-written', path, measure: coverage.name });
  }
  unjudgedWarnings(unjudged, scoredRemedy(loaded)).forEach(emit);
}

// What score scores, and what a smoke run shows and writes nowhere: each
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

// A warning of each measure of a run's coverage above 0, not a refusal: the
// judge can fail a pair for good, and a hole of an evaluation with no judge
// counts as not relevant.
export function unjudgedWarnings(
  unjudged: readonly RunEvaluation[],
  remedy: Remedy,
): Warning[] {
  return unjudged.flatMap(({ run, meanScores }) =>
    [...meanScores]
      .filter(([, mean]) => mean > 0)
      .map(
        ([measure, mean]) =>
          ({ type: 'unjudged', run, measure, mean, remedy }) as const,
      ),
  );
}

// What score and a smoke run advise of a run's unjudged pairs.
export function scoredRemedy({ name, judge }: LoadedEvaluation): Remedy {
  return { kind: judge === undefined ? 'no-judge' : 'judge', evaluation: name };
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
    emit,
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
    readonly emit: Emit<StagesEvent>;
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
        emit,
      }),
  };
}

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
    emit,
  }: {
    readonly paths: Paths;
    readonly record: string;
    readonly outDir: string;
    readonly evaluations: readonly LoadedEvaluation[];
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
    emit({ type: 'confirmed', confirmed: settled });
    await restore(record, own.text, emit);
    return;
  }
  const collection = await filledCollection(
    loaded,
    split,
    outDir,
    loadCollection,
    emit,
  );
  const runs = await readRuns([confirm.baseline, change], paths);
  const evaluator = new RelevanceEvaluator(collection, measures);
  const scores = runs.map((run) => evaluator.evaluate(run));
  const coverage = unjudgedCoverage(coverageDepth(loaded.evaluation));
  const coverageEvaluator = new RelevanceEvaluator(collection, [coverage]);
  // The record is final, so a later grade changes nothing in it.
  unjudgedWarnings(
    runs.map((run) => coverageEvaluator.evaluate(run)),
    {
      kind: loaded.judge === undefined ? 'no-judge' : 'judge-before-confirm',
      evaluation: loaded.name,
    },
  ).forEach(emit);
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
  emit({ type: 'record-written', path: record });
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

// The verdicts file holds no time and no hash: the same scores give the same
// bytes. Each operand's scores and coverage go by its label, so a system and
// its past version are two runs.
export async function compare(
  { name, comparison, evaluation }: LoadedComparison,
  paths: ComparisonPaths,
  operands: readonly Operand[],
  emit: Emit<StagesEvent>,
): Promise<void> {
  const scores = await Promise.all(
    operands.map(async (operand) => ({
      ...(await readScores(operand.scoresFile(paths))),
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
          const path = operand.coverageFile(paths);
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
  emit({ type: 'verdicts', result, path: paths.verdicts });
}

// The verdicts of a compare stage that is up to date, as its run gave them,
// read from its file: a cached result is shown, not recomputed.
export async function comparedVerdicts(
  paths: ComparisonPaths,
): Promise<StagesEvent> {
  return {
    type: 'verdicts',
    result: await readVerdicts(paths.verdicts),
    path: paths.verdicts,
  };
}

// The page holds no date: only Trend renders createdAt, and the page has no
// Trend.
export async function report(
  { evaluation }: LoadedComparison,
  paths: ComparisonPaths,
  operands: readonly RecordedOperand[],
  emit: Emit<StagesEvent>,
): Promise<void> {
  const result = await readVerdicts(paths.verdicts);
  const logs = await Promise.all(
    operands.map(async (operand) => {
      const scoresPath = operand.scoresFile(paths);
      const speed = await operand.speed(paths, evaluation.name);
      const run = await operand.run(paths);
      const scores = { ...(await readScores(scoresPath)), run: operand.label };
      const createdAt = (await stat(scoresPath)).mtime;
      return speed.log(scores, run, createdAt);
    }),
  );
  const html = new HtmlRenderer().render(
    new ReportPage().page(logs, result, evaluation.evaluation.measures),
  );
  await mkdir(dirname(paths.report), { recursive: true });
  await writeFile(paths.report, html);
  emit({ type: 'report-written', path: paths.report });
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
  emit: Emit<StagesEvent>,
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
  const resolution = await resolveOperands(root, diffed, paths, under);
  if (resolution.kind === 'unresolved') throw resolution.error;
  const { operands } = resolution;
  for (const operand of operands.past)
    await operand.score(
      loaded.evaluation,
      loaded.split,
      { outDir, paths },
      loadCollection,
      emit,
    );
  await compare(diffed, paths, operands.all, emit);
  const { recording } = operands;
  if (recording.kind === 'unrecorded') throw recording.error;
  await report(diffed, paths, recording.all, emit);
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

// timedLog takes the samples of the run that its scores are of, by name.
function renamed(run: Run, name: string): Run {
  return new Run(
    new Map([...run.queries].map((query) => [query, run.ranked(query)])),
    { name },
  );
}

// The split that score scores: of a collection that no one graded, only the
// queries that the judge graded; of an evaluation with no judge, the
// collection's qrels as they are, where a hole counts as not relevant (ADR
// 0011).
export async function filledCollection(
  loaded: LoadedEvaluation,
  split: string,
  outDir: string,
  loadCollection: LoadCollection,
  emit: Emit<Warning>,
): Promise<TestCollection<QueryType>> {
  if (loaded.judge === undefined)
    return (await loadCollection(loaded.evaluation.collection, split))
      .collection;
  const folder = judgmentsFolder(outDir, loaded, split);
  const { scored } = await filling(loaded, split, folder, loadCollection, emit);
  if (scored === undefined)
    throw new UngradedTopicsError(shown(folder), loaded.name);
  return scored;
}

async function filling(
  { name, evaluation }: JudgedLoadedEvaluation,
  split: string,
  folder: string,
  loadCollection: LoadCollection,
  emit: Emit<Warning>,
): Promise<FilledSplit<QueryType>> {
  const { sources, judgments } = await readJudgments(folder);
  const holeFilling = new HoleFilling(new RoutedJudge(evaluation.judge));
  const filled = await evaluation.collection.grades.fill(
    holeFilling,
    await loadCollection(evaluation.collection, split),
    judgments,
  );
  const { outside, changed } = filled;
  // Warnings, not refusals: the other grades of the file are still the
  // collection's, and they were paid for.
  for (const [at, { id }] of judgments.entries()) {
    const file = sources[at]!;
    const away = outside.filter((pair) => pair.judgments === id);
    const [firstAway] = away;
    if (firstAway !== undefined)
      emit({
        type: 'pairs-outside',
        file,
        pairs: away.length,
        first: { query: firstAway.query, document: firstAway.document },
      });
    const holes = changed.filter((pair) => pair.judgments === id);
    const [firstHole] = holes;
    if (firstHole !== undefined)
      emit({
        type: 'holes-again',
        file,
        pairs: holes.length,
        first: { query: firstHole.query, document: firstHole.document },
        evaluation: name,
      });
  }
  return filled;
}

// Each judgments file of a folder, but the running batch's reference, in the
// order of the names that the working directory gives them, which a refusal
// to read one names.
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
  ).toSorted((one, other) => (shown(one) < shown(other) ? -1 : 1));
  const judgments = await Promise.all(
    sources.map((source) => new JudgmentsFile(shown(source)).read()),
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
