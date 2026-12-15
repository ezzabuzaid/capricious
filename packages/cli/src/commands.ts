import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { ComparisonDesign, JsonQrels } from '@zukhruf/evals/ranking';
import {
  Pipeline,
  Plan,
  type PlanStep,
  type RunEvent,
  UnknownTargetError,
} from '@zukhruf/incremental';

import {
  ComparisonLoader,
  type LoadedComparison,
} from './comparison-loader.ts';
import { type ResolvedConfig, loadConfig } from './config.ts';
import {
  DeclarationError,
  PaidStageError,
  UnknownComparisonError,
  UnknownEvaluationError,
  UnknownNameError,
  UnknownStageError,
} from './errors.ts';
import {
  EvaluationLoader,
  type LoadedEvaluation,
} from './evaluation-loader.ts';
import {
  type LoadCollection,
  loadEachCollectionOnce,
} from './load-collection.ts';
import { CollectionJudgePaths, Paths } from './paths.ts';
import { pickSplit } from './splits.ts';
import {
  type Declared,
  type JudgeEstimate,
  type JudgeStage,
  Stages,
  estimateJudging,
  estimateLine,
  filledCollection,
  groupCollectionJudges,
  stageNames,
} from './stages.ts';
import { operandLabel } from './system-ref.ts';

const lock = 'capricious.lock.json';

export async function list({
  root,
  json,
}: {
  readonly root: string;
  readonly json: boolean;
}): Promise<void> {
  const { evaluations, comparisons, failed } = await loadAll(
    await loadConfig(root),
  );
  const evaluationRows = evaluations.map(
    ({ name, collection, judge, evaluation }: LoadedEvaluation) => ({
      name,
      collection: collection.name,
      splits: evaluation.collection.splits,
      judge: judge.name,
      systems: Object.keys(evaluation.systems),
    }),
  );
  const comparisonRows = comparisons.map(
    ({ name, evaluation, split, comparison }: LoadedComparison) => ({
      name,
      evaluation: evaluation.name,
      split,
      design: comparison.design.kind,
      systems: ComparisonDesign.from(comparison.design).systems.map(
        operandLabel,
      ),
    }),
  );
  if (json)
    console.log(
      JSON.stringify(
        { evaluations: evaluationRows, comparisons: comparisonRows },
        null,
        2,
      ),
    );
  else {
    for (const row of evaluationRows)
      console.log(
        `${row.name}  collection ${row.collection}  splits ${row.splits.join(', ')}  judge ${row.judge}  systems ${row.systems.join(', ')}`,
      );
    for (const row of comparisonRows)
      console.log(
        `${row.name}  evaluation ${row.evaluation}  split ${row.split}  ${row.design}  systems ${row.systems.join(', ')}`,
      );
  }
  if (failed !== undefined) throw failed;
}

export async function plan({
  root,
  name,
  json,
}: {
  readonly root: string;
  readonly name: string | undefined;
  readonly json: boolean;
}): Promise<void> {
  const config = await loadConfig(root);
  const declared = await loadEvery(config);
  const selection =
    name === undefined
      ? {}
      : { targets: lastStages(named(config, declared, name)) };
  // The stage keys parse no collection; the estimates of held judges parse
  // each of theirs once.
  const loadCollection = loadEachCollectionOnce();
  const { pipeline, blocked } = await buildPipeline(config, declared, {
    concurrency: 1,
    workers: 1,
    loadCollection,
  });
  const planned = await pipeline.plan(selection);
  // The engine plans a stage that fails when it runs as stale; the plan
  // shows it blocked, with the error it fails with.
  const estimates = await estimateHeldJudges(config, declared, {
    steps: planned.steps,
    pipeline,
    loadCollection,
  });
  const steps = planned.steps.map((step) => {
    const error = blocked.get(step.stage);
    if (error !== undefined)
      return {
        action: 'blocked',
        stage: step.stage,
        trigger: step.trigger,
        reason: error.message,
      } as const;
    const estimate = estimates.get(step.stage);
    return estimate === undefined ? step : { ...step, estimate };
  });
  console.log(
    json
      ? JSON.stringify({ steps }, null, 2)
      : steps
          .map((step) => {
            if (step.action === 'blocked')
              return `${step.stage}: blocked (${step.trigger}): ${step.reason}`;
            const line = `${new Plan([step])}`;
            return 'estimate' in step
              ? `${line}; ${estimateLine(step.estimate)}`
              : line;
          })
          .join('\n'),
  );
}

// The estimate of each stale judge stage that plan holds: what the judge
// would send, from its pool of runs that are up to date, counted for free.
async function estimateHeldJudges(
  { outDir }: ResolvedConfig,
  { evaluations }: Declared,
  {
    steps,
    pipeline,
    loadCollection,
  }: {
    readonly steps: readonly PlanStep[];
    readonly pipeline: Pipeline;
    readonly loadCollection: LoadCollection;
  },
): Promise<Map<string, JudgeEstimate>> {
  const estimates = new Map<string, JudgeEstimate>();
  for (const collectionJudge of groupCollectionJudges(evaluations)) {
    const { collection, split, judge } = collectionJudge;
    const held = (
      ['judge', 'judge-check'] as const satisfies readonly JudgeStage[]
    ).filter((stage) => {
      const name = stageNames[stage](collection.name, split, judge.name);
      const step = steps.find((each) => each.stage === name);
      return step?.action === 'hold' && step.status.state === 'stale';
    });
    if (held.length === 0) continue;
    const runsUpToDate = await upToDate(
      pipeline,
      collectionJudge.pooledSystems.map((system) =>
        stageNames.run(collection.name, split, system),
      ),
    );
    for (const stage of held)
      estimates.set(
        stageNames[stage](collection.name, split, judge.name),
        runsUpToDate
          ? await estimateJudging(
              collectionJudge,
              CollectionJudgePaths.from(outDir, collectionJudge),
              stage,
              loadCollection,
            )
          : { status: 'runs-stale' },
      );
  }
  return estimates;
}

// Planned apart: the plan of one name holds only the runs that its own
// stages read, and a judge stage pools the runs of other evaluations too.
async function upToDate(
  pipeline: Pipeline,
  [first, ...rest]: readonly string[],
): Promise<boolean> {
  if (first === undefined) return true;
  const { steps } = await pipeline.plan({ targets: [first, ...rest] });
  return steps.every((step) => step.action === 'skip');
}

export async function dag({
  root,
  name,
}: {
  readonly root: string;
  readonly name: string | undefined;
}): Promise<void> {
  const config = await loadConfig(root);
  const declared = await loadEvery(config);
  // The graph needs no lock, so the name's stages alone draw it; a plan or a
  // run needs every stage (buildPipeline).
  const { pipeline } = await buildPipeline(
    config,
    name === undefined
      ? declared
      : declaredBy(declared, named(config, declared, name)),
    { concurrency: 1, workers: 1, loadCollection: loadEachCollectionOnce() },
  );
  console.log(pipeline.graph().toMermaid());
}

// Not a stage: it prints the qrels that score computes on the split, and
// writes nothing. The split is needed when the collection has more than one,
// as a comparison's is.
export async function qrels({
  root,
  evaluation,
  split,
}: {
  readonly root: string;
  readonly evaluation: string;
  readonly split: string | undefined;
}): Promise<void> {
  const { srcDir, outDir } = await loadConfig(root);
  const loaded = await new EvaluationLoader({ srcDir }).load(evaluation);
  const picked = pickSplit(loaded.evaluation.collection.splits, split);
  if (picked.kind === 'refused') throw picked.error;
  const collection = await filledCollection(
    loaded,
    picked.split,
    Paths.from(outDir, loaded, picked.split),
    loadEachCollectionOnce(),
  );
  process.stdout.write(new JsonQrels().stringify(collection.qrels));
}

export type Command =
  | {
      readonly command: 'run' | 'judge' | 'judge-check' | 'score';
      readonly evaluation: string;
    }
  | { readonly command: 'compare' | 'report'; readonly comparison: string };

export async function run(
  given: Command & {
    readonly root: string;
    readonly concurrency: number;
    readonly workers: number;
    readonly signal: AbortSignal;
  },
): Promise<void> {
  const { root, concurrency, workers, signal } = given;
  const config = await loadConfig(root);
  const declared = await loadEvery(config);
  const [first, ...rest] = commandTargets(config, declared, given);
  // An evaluation with no system has no run to target.
  if (first === undefined) return;
  const { pipeline } = await buildPipeline(config, declared, {
    concurrency,
    workers,
    loadCollection: loadEachCollectionOnce(),
  });
  for await (const event of pipeline.run({ targets: [first, ...rest], signal }))
    console.log(eventLine(event));
}

function commandTargets(
  config: ResolvedConfig,
  declared: Declared,
  given: Command,
): string[] {
  switch (given.command) {
    case 'compare':
    case 'report': {
      const { command, comparison } = given;
      if (!declared.comparisons.some(({ name }) => name === comparison))
        throw new UnknownComparisonError(
          join(config.srcDir, 'comparisons'),
          comparison,
          declared.comparisons.map(({ name }) => name),
        );
      return [stageNames[command](comparison)];
    }
    case 'run':
    case 'judge':
    case 'judge-check':
    case 'score': {
      const { command, evaluation } = given;
      const {
        collection,
        judge,
        evaluation: declaredEvaluation,
      } = evaluationNamed(config, declared, evaluation);
      // Each split of the evaluation's collection.
      return declaredEvaluation.collection.splits.flatMap((split) => {
        switch (command) {
          case 'run':
            return Object.keys(declaredEvaluation.systems).map((system) =>
              stageNames.run(collection.name, split, system),
            );
          // The stage of the split and the evaluation's judge, which pools
          // the runs of every evaluation that declares both.
          case 'judge':
            return [stageNames.judge(collection.name, split, judge.name)];
          // The check, then its agreement with the people's grades: a
          // collection that no one graded has none.
          case 'judge-check':
            return [
              stageNames['judge-check'](collection.name, split, judge.name),
              ...(declaredEvaluation.collection.kind === 'judged'
                ? [stageNames.agreement(collection.name, split, judge.name)]
                : []),
            ];
          case 'score':
            return [stageNames.score(evaluation, split)];
        }
      });
    }
  }
}

function evaluationNamed(
  { srcDir }: ResolvedConfig,
  { evaluations }: Declared,
  evaluation: string,
): LoadedEvaluation {
  const loaded = evaluations.find(({ name }) => name === evaluation);
  if (loaded === undefined)
    throw new UnknownEvaluationError(
      join(srcDir, 'evaluations'),
      evaluation,
      evaluations.map(({ name }) => name),
    );
  return loaded;
}

type Named =
  | { readonly kind: 'evaluation'; readonly loaded: LoadedEvaluation }
  | { readonly kind: 'comparison'; readonly loaded: LoadedComparison };

function named(
  { srcDir }: ResolvedConfig,
  declared: Declared,
  name: string,
): Named {
  const comparison = declared.comparisons.find((each) => each.name === name);
  if (comparison !== undefined)
    return { kind: 'comparison', loaded: comparison };
  const evaluation = declared.evaluations.find((each) => each.name === name);
  if (evaluation !== undefined)
    return { kind: 'evaluation', loaded: evaluation };
  throw new UnknownNameError(srcDir, name, [
    ...declared.evaluations.map((each) => each.name),
    ...declared.comparisons.map((each) => each.name),
  ]);
}

// An evaluation's last stages are the score stages of its splits.
function lastStages({ kind, loaded }: Named): readonly [string, ...string[]] {
  if (kind === 'comparison') return [stageNames.report(loaded.name)];
  const [split, ...more] = loaded.evaluation.collection.splits;
  return [
    stageNames.score(loaded.name, split),
    ...more.map((each) => stageNames.score(loaded.name, each)),
  ];
}

// The name's stages, with the evaluations that share its judge stages: those
// pool their runs too.
function declaredBy({ evaluations }: Declared, each: Named): Declared {
  const evaluation =
    each.kind === 'comparison' ? each.loaded.evaluation : each.loaded;
  const sharing = new Set(
    groupCollectionJudges(evaluations)
      .filter((collectionJudge) =>
        collectionJudge.evaluations.some(
          ({ name }) => name === evaluation.name,
        ),
      )
      .flatMap((collectionJudge) => collectionJudge.evaluations),
  );
  return {
    evaluations: sharing.size === 0 ? [evaluation] : [...sharing],
    comparisons: each.kind === 'comparison' ? [each.loaded] : [],
  };
}

// Every stage: the lock keeps an entry only for a declared stage, so fewer
// stages would drop the others' entries at the first write.
async function buildPipeline(
  config: ResolvedConfig,
  declared: Declared,
  options: {
    readonly concurrency: number;
    readonly workers: number;
    readonly loadCollection: LoadCollection;
  },
): Promise<{
  readonly pipeline: Pipeline;
  readonly blocked: Stages['blocked'];
}> {
  const { stages, blocked } = await Stages.from(config, declared, options);
  return {
    pipeline: new Pipeline({
      root: config.root,
      lock,
      conditions: conditionsOfThisProcess(),
      stages,
    }),
    blocked,
  };
}

// The lock fingerprints the modules that run: dist with no condition, the
// sources with @capricious/source. Node has no API that lists them.
function conditionsOfThisProcess(): string[] {
  const { values } = parseArgs({
    args: [
      ...process.execArgv,
      ...(process.env.NODE_OPTIONS ?? '').split(/\s+/).filter(Boolean),
    ],
    options: { conditions: { type: 'string', short: 'C', multiple: true } },
    strict: false,
    allowPositionals: true,
  });
  return (values.conditions ?? []).filter(
    (condition) => typeof condition === 'string',
  );
}

function eventLine(event: RunEvent): string {
  switch (event.type) {
    case 'start':
      return `${event.stage}: running`;
    case 'done':
      return `${event.stage}: done`;
    case 'skip':
      return `${event.stage}: up to date`;
    case 'cutoff':
      return `${event.stage}: up to date, its inputs did not change`;
  }
}

async function loadAll({
  srcDir,
}: ResolvedConfig): Promise<
  Declared & { readonly failed: AggregateError | undefined }
> {
  const evaluations = await loadEach(new EvaluationLoader({ srcDir }));
  const comparisons = await loadEach(new ComparisonLoader({ srcDir }));
  const counts = [
    ...(evaluations.failed.length > 0
      ? [`${evaluations.failed.length} of ${evaluations.names} evaluations`]
      : []),
    ...(comparisons.failed.length > 0
      ? [`${comparisons.failed.length} of ${comparisons.names} comparisons`]
      : []),
  ];
  return {
    evaluations: evaluations.loaded,
    comparisons: comparisons.loaded,
    failed:
      counts.length === 0
        ? undefined
        : new AggregateError(
            [...evaluations.failed, ...comparisons.failed],
            `${counts.join(' and ')} do not load`,
          ),
  };
}

async function loadEvery(config: ResolvedConfig): Promise<Declared> {
  const { failed, ...declared } = await loadAll(config);
  if (failed !== undefined) throw failed;
  return declared;
}

async function loadEach<Loaded>(loader: {
  list(): Promise<string[]>;
  load(name: string): Promise<Loaded>;
}): Promise<{
  readonly names: number;
  readonly loaded: Loaded[];
  readonly failed: DeclarationError[];
}> {
  const names = await loader.list();
  const loaded: Loaded[] = [];
  const failed: DeclarationError[] = [];
  for (const name of names)
    try {
      loaded.push(await loader.load(name));
    } catch (error) {
      if (!(error instanceof DeclarationError)) throw error;
      failed.push(error);
    }
  return { names: names.length, loaded, failed };
}

// One stage by the name that plan prints, as `dvc repro <stage>` does: its
// stale upstream stages, then it, and nothing else. The engine holds a manual
// stage that is not the target, so a judge upstream reads as it is.
export async function repro({
  root,
  stage,
  concurrency,
  workers,
  signal,
}: {
  readonly root: string;
  readonly stage: string;
  readonly concurrency: number;
  readonly workers: number;
  readonly signal: AbortSignal;
}): Promise<void> {
  const config = await loadConfig(root);
  const declared = await loadEvery(config);
  const paid = paidStages(declared).get(stage);
  if (paid !== undefined) throw new PaidStageError(stage, paid);
  const { pipeline } = await buildPipeline(config, declared, {
    concurrency,
    workers,
    loadCollection: loadEachCollectionOnce(),
  });
  try {
    for await (const event of pipeline.run({ targets: [stage], signal }))
      console.log(eventLine(event));
  } catch (error) {
    if (error instanceof UnknownTargetError) throw new UnknownStageError(stage);
    throw error;
  }
}

// Each judge and judge-check stage, with the command that runs it: any
// evaluation of its collection and judge names it.
function paidStages({
  evaluations,
}: Declared): Map<
  string,
  { readonly command: JudgeStage; readonly evaluation: string }
> {
  return new Map(
    groupCollectionJudges(evaluations).flatMap(
      ({ collection, split, judge, evaluations: [first] }) =>
        (['judge', 'judge-check'] as const satisfies readonly JudgeStage[]).map(
          (command) =>
            [
              stageNames[command](collection.name, split, judge.name),
              { command, evaluation: first.name },
            ] as const,
        ),
    ),
  );
}
