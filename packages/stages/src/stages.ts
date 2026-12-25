import { pathToFileURL } from 'node:url';

import { byName } from '@zukhruf/evals';
import type { Measure } from '@zukhruf/evals/ranking';
import type { Input, JsonValue, Stage } from '@zukhruf/incremental';
import type { QueryType } from '@zukhruf/retrieval';
import { z } from 'zod';

import { rankingFloor } from '@capricious/assessor';
import {
  DeclarationError,
  type Evaluation,
  type LoadCollection,
  type Splits,
  type System,
} from '@capricious/declarations';
import type { CollectionLoader } from '@capricious/declarations/collection';
import type {
  LoadedEvaluation,
  ResolvedConfig,
} from '@capricious/declarations/loaders';
import { OnWorkers } from '@capricious/run';

import { agree } from './agreement-stage.ts';
import { CollectionJudge, groupCollectionJudges } from './collection-judge.ts';
import { compare, report } from './compare-stage.ts';
import {
  changeNotSet,
  confirmSplit,
  declarationHash,
} from './confirm-stage.ts';
import { type Confirming, type Declared, splitRuns } from './declared.ts';
import type { Blocked } from './errors.ts';
import type { Emit, StagesEvent } from './events.ts';
import { splitKey } from './held-out.ts';
import { type Judging, checking, grading, judge } from './judge-stage.ts';
import { resolveOperands } from './operands.ts';
import {
  CollectionJudgePaths,
  ComparisonPaths,
  DecisionPaths,
  Paths,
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
          // A system can call a paid model, so its run may cost money again.
          removalPolicy: 'retain',
          inputs: [],
          // The speed record changes with each run, and no stage but report
          // reads it, so a new time stales no score (ADR 0003).
          outputs: [under(paths.run(system)), under(paths.speed(system))],
          definition: {
            depth: evaluation.depth,
            ignoreIdenticalIds: evaluation.collection.ignoreIdenticalIds,
            collection: collectionKey,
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
        removalPolicy: 'delete',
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
          removalPolicy: 'delete',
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
        removalPolicy: 'delete',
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

// The judge stage of a split and a judge, which pools the runs on the split of
// every evaluation that declares both. A collection that people graded adds
// the judge-check stage, whose pairs are the collection's, so no run is its
// input, and the agreement stage of the check.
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
  // No scale: a hole is a pair with no grade, whatever a grade's value, so a
  // change of scale stales score, not the paid judge. No budget: it changes
  // no grade.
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
  const code = [
    stagesModule,
    pathToFileURL(judgeFile.file),
    pathToFileURL(collection.file),
  ] as const;
  return [
    {
      name: stageNames.judge(collection.name, split, judgeFile.name),
      trigger: 'manual',
      removalPolicy: 'retain',
      // Its earlier judgments are its output, not an input: an edit of one
      // makes it stale through its output fingerprints.
      inputs: runFiles,
      outputs: [under(paths.judgments)],
      definition: { pool: collectionJudge.poolDepth, ...request },
      code,
      run: ({ signal }) =>
        judge(collectionJudge, paths, grading, {
          loadCollection,
          judging,
          signal,
          emit,
        }),
    },
    ...collectionJudge.declared.collection
      .peopleGraded()
      .flatMap((graded): Stage[] => [
        {
          name: stageNames['judge-check'](
            collection.name,
            split,
            judgeFile.name,
          ),
          trigger: 'manual',
          removalPolicy: 'retain',
          inputs: [],
          outputs: [under(paths.judgeChecks)],
          definition: request,
          code,
          run: ({ signal }) =>
            judge(collectionJudge, paths, checking(graded), {
              loadCollection,
              judging,
              signal,
              emit,
            }),
        },
        agreementStage(collectionJudge, graded, {
          paths,
          request,
          code,
          under,
          loadCollection,
          emit,
        }),
      ]),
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
    removalPolicy: 'delete',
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
        confirmed: declared.confirmed,
        collectionKey,
        declaration,
        loadCollection,
        emit,
      }),
  };
}
