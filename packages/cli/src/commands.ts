import { join, relative } from 'node:path';

import { ComparisonDesign, JsonQrels } from '@zukhruf/evals/ranking';
import {
  Pipeline,
  Plan,
  type PlanStep,
  type RunEvent,
  type Selection,
  UnknownTargetError,
} from '@zukhruf/incremental';

import {
  DeclarationError,
  type LoadCollection,
  UnknownComparisonError,
  UnknownDecisionError,
  UnknownEvaluationError,
  loadEachCollectionOnce,
  operandLabel,
  pickSplit,
} from '@capricious/declarations';
import {
  ComparisonLoader,
  DecisionLoader,
  EvaluationLoader,
  type LoadedComparison,
  type LoadedDecision,
  type LoadedEvaluation,
  type ResolvedConfig,
  loadConfig,
} from '@capricious/declarations/loaders';

import {
  type Blocked,
  BlockedStageError,
  type Failing,
  NoJudgeError,
  NothingToDiffError,
  PaidStageError,
  PendingRequestsError,
  StaleStagesError,
  UnknownNameError,
  UnknownStageError,
  blockedLine,
} from './errors.ts';
import { type ConfirmationRecord, readConfirmation } from './files.ts';
import { type HeldOut, findHeldOut } from './held-out.ts';
import {
  CollectionJudgePaths,
  ComparisonPaths,
  DecisionPaths,
} from './paths.ts';
import { smokeRun } from './smoke-run.ts';
import {
  type CollectionJudge,
  type Declared,
  type JudgeEstimate,
  type JudgeStage,
  type Judging,
  Stages,
  checking,
  confirmedLine,
  confirmedRecord,
  diffSystem,
  estimateJudging,
  estimateLine,
  evaluationSplits,
  filledCollection,
  findConfirmed,
  grading,
  groupCollectionJudges,
  pendingRequests,
  printComparedVerdicts,
  splitRuns,
  stageNames,
} from './stages.ts';

const lock = 'capricious.lock.json';

export async function list({
  root,
  json,
}: {
  readonly root: string;
  readonly json: boolean;
}): Promise<void> {
  const { evaluations, comparisons, decisions, failed } = await loadAll(
    await loadConfig(root),
  );
  const evaluationRows = evaluations.map((loaded: LoadedEvaluation) => ({
    name: loaded.name,
    collection: loaded.collection.name,
    splits: loaded.evaluation.collection.splits,
    judge: loaded.judge === undefined ? null : loaded.judge.name,
    systems: Object.keys(loaded.evaluation.systems),
  }));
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
  const decisionRows = decisions.map(
    ({ name, evaluation, decision }: LoadedDecision) => ({
      name,
      evaluation: evaluation.name,
      selection: decision.selection,
      heldOut: decision.confirm.splits,
      baseline: decision.confirm.baseline,
      change: decision.confirm.change ?? null,
    }),
  );
  if (json)
    console.log(
      JSON.stringify(
        {
          evaluations: evaluationRows,
          comparisons: comparisonRows,
          decisions: decisionRows,
        },
        null,
        2,
      ),
    );
  else {
    for (const row of evaluationRows)
      console.log(
        `${row.name}  collection ${row.collection}  splits ${row.splits.join(', ')}  ${row.judge === null ? 'no judge' : `judge ${row.judge}`}  systems ${row.systems.join(', ')}`,
      );
    for (const row of comparisonRows)
      console.log(
        `${row.name}  evaluation ${row.evaluation}  split ${row.split}  ${row.design}  systems ${row.systems.join(', ')}`,
      );
    for (const row of decisionRows)
      console.log(
        `${row.name}  evaluation ${row.evaluation}  selection ${row.selection}  held out ${row.heldOut.join(', ')}  baseline ${row.baseline}  ${row.change === null ? 'no change yet' : `change ${row.change}`}`,
      );
  }
  if (failed !== undefined) throw failed;
}

export async function plan({
  root,
  name,
  json,
  check,
}: {
  readonly root: string;
  readonly name: string | undefined;
  readonly json: boolean;
  readonly check: boolean;
}): Promise<void> {
  const config = await loadConfig(root);
  const declared = await loadEvery(config);
  const each = name === undefined ? undefined : named(config, declared, name);
  // The stage keys parse no collection; the estimates of held judges parse
  // each of theirs once, and only without --check.
  const loadCollection = loadEachCollectionOnce();
  const { pipeline, blocked: everyBlocked } = await buildPipeline(
    config,
    declared,
    {
      concurrency: 1,
      workers: 1,
      loadCollection,
      judging: 'no-send',
    },
  );
  const stages = each === undefined ? undefined : namedStages(declared, each);
  const blocked =
    stages === undefined
      ? everyBlocked
      : everyBlocked.filter(({ stage }) => stages.includes(stage));
  const blockedStages = new Set(blocked.map(({ stage }) => stage));
  const [first, ...rest] = (stages ?? []).filter(
    (stage) => !blockedStages.has(stage),
  );
  // A decision whose every held-out split is confirmed or blocked has no
  // stage to plan.
  const planned: readonly PlanStep[] =
    stages === undefined
      ? (await pipeline.plan({})).steps
      : first === undefined
        ? []
        : (await pipeline.plan({ targets: [first, ...rest] })).steps;
  // A manual stage never fails --check, so the check reads no collection to
  // estimate one, and needs no network for a collection on the Hugging Face
  // Hub (ADR 0010).
  const estimates = check
    ? new Map<string, JudgeEstimate>()
    : await estimateHeldJudges(config, declared, {
        steps: planned,
        pipeline,
        loadCollection,
      });
  const confirmed =
    each === undefined
      ? declared.confirmed.all()
      : each.kind === 'decision'
        ? declared.confirmed.by(each.loaded)
        : [];
  const confirmedSteps = confirmed.map(
    ({ stage, place }) => ({ action: 'confirmed', stage, place }) as const,
  );
  const blockedSteps = blocked.map(
    ({ stage, trigger, reason }) =>
      ({ action: 'blocked', stage, trigger, reason: reason.message }) as const,
  );
  const steps = planned.map((step) => {
    const estimate = estimates.get(step.stage);
    return estimate === undefined ? step : { ...step, estimate };
  });
  const checked = check ? checkPlan(planned, blocked) : undefined;
  console.log(
    json
      ? JSON.stringify(
          {
            steps: [...steps, ...blockedSteps, ...confirmedSteps],
            ...(checked === undefined ? {} : { check: checkJson(checked) }),
          },
          null,
          2,
        )
      : [
          ...steps.map((step) => {
            const line = `${new Plan([step])}`;
            return 'estimate' in step
              ? `${line}; ${estimateLine(step.estimate)}`
              : line;
          }),
          ...blocked.map(blockedLine),
          ...confirmed.map(confirmedLine),
          ...(checked === undefined || checked.manual.length === 0
            ? []
            : [`manual stages not checked: ${checked.manual.join(', ')}`]),
        ].join('\n'),
  );
  if (checked?.ok === false)
    // The root as a path from the current folder, as prettier --check and nx
    // format:check name a file, so a CI log reads --root apps/scifact.
    throw new StaleStagesError(
      checked.failing,
      relative(process.cwd(), root) || '.',
    );
}

type Check =
  | { readonly ok: true; readonly manual: readonly string[] }
  | {
      readonly ok: false;
      readonly failing: readonly [Failing, ...Failing[]];
      readonly manual: readonly string[];
    };

// The verdict of plan --check, as `dvc status -q` and `terraform plan
// -detailed-exitcode` give one: an automatic stage that would run or is
// blocked fails it; a manual stage sends a paid batch or confirms a decision
// once, so a person runs it, and it is only named.
function checkPlan(
  steps: readonly PlanStep[],
  blocked: readonly Blocked[],
): Check {
  const manual = [
    ...steps
      .filter(
        (step) =>
          step.trigger === 'manual' &&
          (step.action === 'run' ||
            (step.action === 'hold' && step.status.state === 'stale')),
      )
      .map(({ stage }) => stage),
    ...blocked
      .filter(({ trigger }) => trigger === 'manual')
      .map(({ stage }) => stage),
  ];
  const [first, ...rest] = [
    ...steps
      .filter((step) => step.action === 'run' && step.trigger === 'automatic')
      .map(({ stage }) => ({ kind: 'stale', stage }) as const),
    ...blocked
      .filter(({ trigger }) => trigger === 'automatic')
      .map((each) => ({ kind: 'blocked', blocked: each }) as const),
  ];
  if (first === undefined) return { ok: true, manual };
  return { ok: false, failing: [first, ...rest], manual };
}

// The check as --json prints it: the stale stages and the blocked ones by
// name.
function checkJson(check: Check) {
  if (check.ok) return check;
  const { failing, manual } = check;
  return {
    ok: false,
    stale: failing.flatMap((each) =>
      each.kind === 'stale' ? [each.stage] : [],
    ),
    blocked: failing.flatMap((each) =>
      each.kind === 'blocked' ? [each.blocked.stage] : [],
    ),
    manual,
  } as const;
}

// The estimate of each stale judge stage that plan holds: what the judge
// would send, from its pool of runs that are up to date, counted for free.
async function estimateHeldJudges(
  { outDir }: ResolvedConfig,
  declared: Declared,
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
  for await (const {
    collectionJudge,
    stage,
    name,
    runsUpToDate,
  } of staleJudgeStages(declared, steps, pipeline))
    estimates.set(
      name,
      runsUpToDate
        ? await estimateJudging(
            collectionJudge,
            CollectionJudgePaths.from(outDir, collectionJudge),
            stage,
            loadCollection,
          )
        : { status: 'runs-stale' },
    );
  return estimates;
}

// Each judge and judge-check stage that the steps run or hold stale, and
// whether the runs that it pools are up to date: only then are its pairs
// known.
async function* staleJudgeStages(
  declared: Declared,
  steps: readonly PlanStep[],
  pipeline: Pipeline,
): AsyncGenerator<{
  readonly collectionJudge: CollectionJudge;
  readonly stage: JudgeStage;
  readonly name: string;
  readonly runsUpToDate: boolean;
}> {
  for (const collectionJudge of groupCollectionJudges(splitRuns(declared))) {
    const { collection, split, judge } = collectionJudge;
    const stale = [grading, checking].flatMap((stage) => {
      const name = stageNames[stage.command](
        collection.name,
        split,
        judge.name,
      );
      const step = steps.find((each) => each.stage === name);
      return step?.action === 'run' ||
        (step?.action === 'hold' && step.status.state === 'stale')
        ? [{ stage, name }]
        : [];
    });
    if (stale.length === 0) continue;
    const runsUpToDate = await upToDate(
      pipeline,
      collectionJudge.pooledSystems.map((system) =>
        stageNames.run(collection.name, split, system),
      ),
    );
    for (const { stage, name } of stale)
      yield { collectionJudge, stage, name, runsUpToDate };
  }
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
    {
      concurrency: 1,
      workers: 1,
      loadCollection: loadEachCollectionOnce(),
      judging: 'no-send',
    },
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
  const config = await loadConfig(root);
  const declared = await loadEvery(config);
  const loaded = evaluationNamed(config, declared, evaluation);
  const picked = pickSplit(loaded.evaluation.collection.splits, split);
  if (picked.kind === 'refused') throw picked.error;
  const problems = heldOutProblems(declared.heldOut, loaded, picked.split);
  if (problems.length > 0) throw new DeclarationError(loaded.file, problems);
  const collection = await filledCollection(
    loaded,
    picked.split,
    config.outDir,
    loadEachCollectionOnce(),
  );
  process.stdout.write(new JsonQrels().stringify(collection.qrels));
}

export type Command =
  | {
      readonly command: 'run' | 'judge' | 'judge-check' | 'score';
      readonly evaluation: string;
    }
  | { readonly command: 'compare' | 'report'; readonly comparison: string }
  | { readonly command: 'confirm'; readonly decision: string };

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
  const { pipeline, blocked } = await buildPipeline(config, declared, {
    concurrency,
    workers,
    loadCollection: loadEachCollectionOnce(),
    // Only a judge stage's own command sends its batch.
    judging:
      given.command === 'judge' || given.command === 'judge-check'
        ? 'send'
        : 'no-send',
  });
  refuseBlocked(blocked, [first, ...rest]);
  const upToDate = new Set<string>();
  for await (const event of pipeline.run({
    targets: [first, ...rest],
    signal,
  })) {
    if (event.type === 'skip' || event.type === 'cutoff')
      upToDate.add(event.stage);
    console.log(eventLine(event));
  }
  // A compare stage that ran printed its verdicts; one up to date prints those
  // of its file, as dvc metrics show prints metrics without a rerun. A stage
  // that gave no event (held behind a manual stage) has no current file.
  if (given.command === 'compare' && upToDate.has(first))
    await printComparedVerdicts(
      ComparisonPaths.from(
        config.outDir,
        comparisonNamed(config, declared, given.comparison),
      ),
    );
}

// run --limit: the systems of the evaluation on the first queries of each
// split that no decision holds out, outside the pipeline, so the lock and the
// outDir stay as they are.
export async function smoke({
  root,
  evaluation,
  limit,
  concurrency,
  workers,
  signal,
}: {
  readonly root: string;
  readonly evaluation: string;
  readonly limit: number;
  readonly concurrency: number;
  readonly workers: number;
  readonly signal: AbortSignal;
}): Promise<void> {
  const config = await loadConfig(root);
  const declared = await loadEvery(config);
  const loaded = evaluationNamed(config, declared, evaluation);
  // An evaluation with no system has no run to target.
  if (Object.keys(loaded.evaluation.systems).length === 0) return;
  await smokeRun(loaded, evaluationSplits(loaded, declared.heldOut), {
    srcDir: config.srcDir,
    outDir: config.outDir,
    limit,
    concurrency,
    workers,
    loadCollection: loadEachCollectionOnce(),
    signal,
  });
}

// A command that targets a blocked stage runs nothing: its upstream stages
// would run for a stage that cannot.
function refuseBlocked(
  blocked: readonly Blocked[],
  targets: readonly string[],
): void {
  const [first, ...rest] = blocked.filter(({ stage }) =>
    targets.includes(stage),
  );
  if (first !== undefined) throw new BlockedStageError([first, ...rest]);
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
      return [
        stageNames[command](comparisonNamed(config, declared, comparison).name),
      ];
    }
    case 'confirm':
      return namedStages(declared, {
        kind: 'decision',
        loaded: decisionNamed(config, declared, given.decision),
      });
    case 'run':
    case 'score': {
      const { command, evaluation } = given;
      const loaded = evaluationNamed(config, declared, evaluation);
      // Each split of the evaluation's collection that no decision holds
      // out.
      return evaluationSplits(loaded, declared.heldOut).flatMap((split) =>
        command === 'run'
          ? Object.keys(loaded.evaluation.systems).map((system) =>
              stageNames.run(loaded.collection.name, split, system),
            )
          : [stageNames.score(evaluation, split)],
      );
    }
    case 'judge':
    case 'judge-check': {
      const { command, evaluation } = given;
      if (evaluationNamed(config, declared, evaluation).judge === undefined)
        throw new NoJudgeError(evaluation);
      // The stages of each split and the evaluation's judge, which pool the
      // runs of every evaluation that declares both; of a held-out split,
      // the runs of the decision's baseline and change.
      return groupCollectionJudges(splitRuns(declared))
        .filter((collectionJudge) =>
          collectionJudge.evaluations.some(({ name }) => name === evaluation),
        )
        .flatMap(
          ({ collection, split, judge, declared: { collection: loader } }) =>
            command === 'judge'
              ? [stageNames.judge(collection.name, split, judge.name)]
              : // The check, then its agreement with the people's grades: a
                // collection that no one graded has none.
                [
                  stageNames['judge-check'](collection.name, split, judge.name),
                  ...loader
                    .peopleGraded()
                    .map(() =>
                      stageNames.agreement(collection.name, split, judge.name),
                    ),
                ],
        );
    }
  }
}

function comparisonNamed(
  { srcDir }: ResolvedConfig,
  { comparisons }: Declared,
  comparison: string,
): LoadedComparison {
  const loaded = comparisons.find(({ name }) => name === comparison);
  if (loaded === undefined)
    throw new UnknownComparisonError(
      join(srcDir, 'comparisons'),
      comparison,
      comparisons.map(({ name }) => name),
    );
  return loaded;
}

function decisionNamed(
  { srcDir }: ResolvedConfig,
  { decisions }: Declared,
  decision: string,
): LoadedDecision {
  const loaded = decisions.find(({ name }) => name === decision);
  if (loaded === undefined)
    throw new UnknownDecisionError(
      join(srcDir, 'decisions'),
      decision,
      decisions.map(({ name }) => name),
    );
  return loaded;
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
  | { readonly kind: 'comparison'; readonly loaded: LoadedComparison }
  | { readonly kind: 'decision'; readonly loaded: LoadedDecision };

function named(
  { srcDir }: ResolvedConfig,
  declared: Declared,
  name: string,
): Named {
  const comparison = declared.comparisons.find((each) => each.name === name);
  if (comparison !== undefined)
    return { kind: 'comparison', loaded: comparison };
  const decision = declared.decisions.find((each) => each.name === name);
  if (decision !== undefined) return { kind: 'decision', loaded: decision };
  const evaluation = declared.evaluations.find((each) => each.name === name);
  if (evaluation !== undefined)
    return { kind: 'evaluation', loaded: evaluation };
  throw new UnknownNameError(srcDir, name, [
    ...declared.evaluations.map((each) => each.name),
    ...declared.comparisons.map((each) => each.name),
    ...declared.decisions.map((each) => each.name),
  ]);
}

// An evaluation's stages are the score stages of the splits that no decision
// holds out, which loadAll leaves one or more; a comparison's are its
// evaluation's score stage on its split, its compare and its report; a
// decision's are the confirm stages of its held-out splits that no record
// confirmed, none when each is confirmed. plan plans those that are not
// blocked, with what they read.
function namedStages({ heldOut, confirmed }: Declared, each: Named): string[] {
  switch (each.kind) {
    case 'comparison':
      return [
        stageNames.score(each.loaded.evaluation.name, each.loaded.split),
        stageNames.compare(each.loaded.name),
        stageNames.report(each.loaded.name),
      ];
    case 'decision':
      return each.loaded.decision.confirm.splits
        .filter((split) => confirmed.of(each.loaded, split) === undefined)
        .map((split) => stageNames.confirm(each.loaded.name, split));
    case 'evaluation':
      return evaluationSplits(each.loaded, heldOut).map((split) =>
        stageNames.score(each.loaded.name, split),
      );
  }
}

// The name's stages, with the evaluations that share its judge stages: those
// pool their runs too. The decisions of the evaluations' collections stay,
// as their held-out splits are no evaluation's.
function declaredBy(declared: Declared, each: Named): Declared {
  const evaluation =
    each.kind === 'evaluation' ? each.loaded : each.loaded.evaluation;
  const sharing = new Set(
    groupCollectionJudges(splitRuns(declared))
      .filter((collectionJudge) =>
        collectionJudge.evaluations.some(
          ({ name }) => name === evaluation.name,
        ),
      )
      .flatMap((collectionJudge) => collectionJudge.evaluations),
  );
  const evaluations = declared.evaluations.filter(
    (loaded) =>
      loaded === evaluation ||
      [...sharing].some(({ name }) => name === loaded.name),
  );
  const collections = new Set(
    evaluations.map(({ collection }) => collection.name),
  );
  return {
    evaluations,
    comparisons: each.kind === 'comparison' ? [each.loaded] : [],
    decisions: declared.decisions.filter(({ evaluation: { collection } }) =>
      collections.has(collection.name),
    ),
    heldOut: declared.heldOut,
    confirmed: declared.confirmed,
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
    readonly judging: Judging;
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
      stages,
    }),
    blocked,
  };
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
  Omit<Declared, 'confirmed'> & { readonly failed: AggregateError | undefined }
> {
  const evaluations = await loadEach(new EvaluationLoader({ srcDir }));
  const loadedDecisions = await loadEach(new DecisionLoader({ srcDir }));
  const loadedComparisons = await loadEach(new ComparisonLoader({ srcDir }));
  const everyHeldOut = await findHeldOut(
    loadedDecisions.loaded,
    [
      ...evaluations.loaded,
      ...loadedComparisons.loaded.map(({ evaluation }) => evaluation),
    ].map(({ evaluation }) => evaluation.collection),
  );
  const decisions = heldOutApart(loadedDecisions, (decision) =>
    everyHeldOut
      .by(
        decision.evaluation.evaluation.collection,
        decision.decision.selection,
      )
      .map(
        (holder) =>
          `selection: ${decision.decision.selection} is held out by decision ${holder.name}, ${holder.file}: a change is picked on a split that no decision holds out`,
      ),
  );
  const heldOut = everyHeldOut.only(decisions.loaded);
  const comparisons = heldOutApart(loadedComparisons, (comparison) =>
    heldOutProblems(heldOut, comparison.evaluation, comparison.split),
  );
  const parts = [
    ['evaluations', evaluations],
    ['comparisons', comparisons],
    ['decisions', decisions],
  ] as const;
  const counts = parts.flatMap(([noun, { failed, names }]) =>
    failed.length > 0 ? [`${failed.length} of ${names} ${noun}`] : [],
  );
  return {
    evaluations: evaluations.loaded,
    comparisons: comparisons.loaded,
    decisions: decisions.loaded,
    heldOut,
    failed:
      counts.length === 0
        ? undefined
        : new AggregateError(
            parts.flatMap(([, { failed }]) => failed),
            `${counts.join(' and ')} do not load`,
          ),
  };
}

// The problem of a declaration that reads a held-out split: the comparison of
// one, or the qrels of one, which hold its grades.
function heldOutProblems(
  heldOut: HeldOut,
  { evaluation }: LoadedEvaluation,
  split: string,
): string[] {
  return heldOut
    .by(evaluation.collection, split)
    .map(
      (holder) =>
        `split: ${split} is held out by decision ${holder.name}, ${holder.file}: only its confirm reads the split's scores`,
    );
}

// A held-out split is no evaluation's and no comparison's: each declaration
// that reads one fails with a DeclarationError of its file that names the
// decision.
function heldOutApart<Loaded extends { readonly file: string }>(
  loaded: Loading<Loaded>,
  problemsOf: (each: Loaded) => string[],
): Loading<Loaded> {
  const kept: Loaded[] = [];
  const failed = [...loaded.failed];
  for (const each of loaded.loaded) {
    const problems = problemsOf(each);
    if (problems.length === 0) kept.push(each);
    else failed.push(new DeclarationError(each.file, problems));
  }
  return { names: loaded.names, loaded: kept, failed };
}

type Loading<Loaded> = {
  readonly names: number;
  readonly loaded: Loaded[];
  readonly failed: DeclarationError[];
};

// Each command that builds stages reads the records of the decisions, so that
// a confirmed split has no stage in any of them.
async function loadEvery(config: ResolvedConfig): Promise<Declared> {
  const { failed, ...declared } = await loadAll(config);
  if (failed !== undefined) throw failed;
  return {
    ...declared,
    confirmed: await findConfirmed(
      config.root,
      declared.decisions,
      declared.heldOut,
    ),
  };
}

async function loadEach<Loaded>(loader: {
  list(): Promise<string[]>;
  load(name: string): Promise<Loaded>;
}): Promise<Loading<Loaded>> {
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
// stale upstream stages, then it. The engine holds a manual stage that is not
// the target, so a judge upstream reads as it is; then each stale judge and
// judge-check stage upstream that would send no request runs, which rewrites
// its lock entry and writes no grade, as inspect_ai and promptfoo make a rerun
// with nothing pending free (#8387). A judge stage that would send one
// request or more runs only by its own command.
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
  const confirmed = declared.confirmed.named(stage);
  if (confirmed !== undefined) {
    console.log(confirmedLine(confirmed));
    return;
  }
  const loadCollection = loadEachCollectionOnce();
  const { pipeline, blocked } = await buildPipeline(config, declared, {
    concurrency,
    workers,
    loadCollection,
    judging: 'no-send',
  });
  refuseBlocked(blocked, [stage]);
  const paid = paidStages(declared).get(stage);
  // Counted before anything runs: a stage that would send is refused with
  // the command that sends, and its pairs are known only from runs that are
  // up to date.
  if (paid !== undefined) {
    const { steps } = await pipeline.plan({ targets: [stage] });
    for await (const each of staleJudgeStages(declared, steps, pipeline)) {
      if (!each.runsUpToDate) throw new PaidStageError(stage, paid);
      const requests = await pendingRequests(
        each.collectionJudge,
        CollectionJudgePaths.from(config.outDir, each.collectionJudge),
        each.stage,
        loadCollection,
      );
      if (requests > 0) throw new PendingRequestsError(stage, requests, paid);
    }
  }
  try {
    for await (const event of pipeline.run({ targets: [stage], signal }))
      console.log(eventLine(event));
  } catch (error) {
    if (error instanceof UnknownTargetError) throw new UnknownStageError(stage);
    throw error;
  }
  await judgeWhatSendsNothing(config, declared, {
    pipeline,
    selection: { targets: [stage] },
    loadCollection,
    signal,
  });
}

// Every stale automatic stage of the root, as `dvc repro` with no target
// reproduces the whole pipeline; then each stale judge and judge-check stage
// that would send no request, as for one stage. A manual stage is held, and a
// line names each held one that is still stale; then each blocked stage gets
// its line. So after it plan --check exits 0, unless an automatic stage is
// blocked, which fails it as it fails the check.
export async function reproEvery({
  root,
  concurrency,
  workers,
  signal,
}: {
  readonly root: string;
  readonly concurrency: number;
  readonly workers: number;
  readonly signal: AbortSignal;
}): Promise<void> {
  const config = await loadConfig(root);
  const declared = await loadEvery(config);
  const loadCollection = loadEachCollectionOnce();
  const { pipeline, blocked } = await buildPipeline(config, declared, {
    concurrency,
    workers,
    loadCollection,
    judging: 'no-send',
  });
  for await (const event of pipeline.run({ signal }))
    console.log(eventLine(event));
  await judgeWhatSendsNothing(config, declared, {
    pipeline,
    selection: {},
    loadCollection,
    signal,
  });
  const held = (await pipeline.plan()).steps
    .filter((step) => step.action === 'hold' && step.status.state === 'stale')
    .map(({ stage }) => stage);
  if (held.length > 0) console.log(`manual stages held: ${held.join(', ')}`);
  for (const each of blocked) console.log(blockedLine(each));
  const [first, ...rest] = blocked.filter(
    ({ trigger }) => trigger === 'automatic',
  );
  if (first !== undefined) throw new BlockedStageError([first, ...rest]);
}

// Each stale judge and judge-check stage that the selection runs or holds
// that would send no request. Its pairs are known from runs that are up to
// date, so the stale runs that it pools run first: through it, they are
// upstream of the selection too.
async function judgeWhatSendsNothing(
  { outDir }: ResolvedConfig,
  declared: Declared,
  {
    pipeline,
    selection,
    loadCollection,
    signal,
  }: {
    readonly pipeline: Pipeline;
    readonly selection: Selection;
    readonly loadCollection: LoadCollection;
    readonly signal: AbortSignal;
  },
): Promise<void> {
  const { steps } = await pipeline.plan(selection);
  const stale = await Array.fromAsync(
    staleJudgeStages(declared, steps, pipeline),
  );
  const [firstRun, ...runs] = new Set(
    stale
      .filter(({ runsUpToDate }) => !runsUpToDate)
      .flatMap(({ collectionJudge: { collection, split, pooledSystems } }) =>
        pooledSystems.map((system) =>
          stageNames.run(collection.name, split, system),
        ),
      ),
  );
  if (firstRun !== undefined)
    for await (const event of pipeline.run({
      targets: [firstRun, ...runs],
      signal,
    }))
      console.log(eventLine(event));
  const free: string[] = [];
  for (const { collectionJudge, stage, name } of stale)
    if (
      (await pendingRequests(
        collectionJudge,
        CollectionJudgePaths.from(outDir, collectionJudge),
        stage,
        loadCollection,
      )) === 0
    )
      free.push(name);
  const [first, ...rest] = free;
  if (first !== undefined)
    for await (const event of pipeline.run({
      targets: [first, ...rest],
      signal,
    }))
      console.log(eventLine(event));
}

// Each judge and judge-check stage, with the command that runs it: any
// evaluation of its collection and judge names it.
function paidStages(
  declared: Declared,
): Map<
  string,
  { readonly command: JudgeStage['command']; readonly evaluation: string }
> {
  return new Map(
    groupCollectionJudges(splitRuns(declared)).flatMap(
      ({ collection, split, judge, evaluations: [first] }) =>
        [grading, checking].map(
          ({ command }) =>
            [
              stageNames[command](collection.name, split, judge.name),
              { command, evaluation: first.name },
            ] as const,
        ),
    ),
  );
}

// Each system of a comparison as it runs now against its run file at a
// revision, such as HEAD, as `dvc metrics diff` compares the workspace with
// HEAD: not a stage, since a revision that moves with each commit would make
// the lock that the commit records stale (#8777). The score stage of the
// comparison's evaluation runs first, as compare runs it, and a judge stage
// upstream is held; the rest writes files that no stage declares.
export async function diff({
  root,
  comparison,
  at,
  concurrency,
  workers,
  signal,
}: {
  readonly root: string;
  readonly comparison: string;
  readonly at: string;
  readonly concurrency: number;
  readonly workers: number;
  readonly signal: AbortSignal;
}): Promise<void> {
  const config = await loadConfig(root);
  const declared = await loadEvery(config);
  const loaded = comparisonNamed(config, declared, comparison);
  const systems = new Set(
    ComparisonDesign.from(loaded.comparison.design).systems.filter(
      (ref) => typeof ref === 'string',
    ),
  );
  if (systems.size === 0) throw new NothingToDiffError(loaded.file);
  const loadCollection = loadEachCollectionOnce();
  const { pipeline } = await buildPipeline(config, declared, {
    concurrency,
    workers,
    loadCollection,
    judging: 'no-send',
  });
  for await (const event of pipeline.run({
    targets: [stageNames.score(loaded.evaluation.name, loaded.split)],
    signal,
  }))
    console.log(eventLine(event));
  for (const system of systems)
    await diffSystem(config, loaded, { system, at }, loadCollection);
}

// The confirm stages of each held-out split of a decision that no record
// confirmed, then the record of each split, read back: the record of a
// confirmed split, from git when it is not on disk, is printed and counts
// too, and nothing runs for it. Each confirm stage is the target, so the
// engine holds a judge stage upstream, as for repro: confirm never sends a
// paid batch.
export async function confirm({
  root,
  decision,
  concurrency,
  workers,
  signal,
}: {
  readonly root: string;
  readonly decision: string;
  readonly concurrency: number;
  readonly workers: number;
  readonly signal: AbortSignal;
}): Promise<'ship' | 'dont-ship'> {
  const config = await loadConfig(root);
  const declared = await loadEvery(config);
  const loaded = decisionNamed(config, declared, decision);
  for (const each of declared.confirmed.by(loaded))
    console.log(confirmedLine(each));
  const [first, ...rest] = commandTargets(config, declared, {
    command: 'confirm',
    decision,
  });
  if (first !== undefined) {
    const { pipeline, blocked } = await buildPipeline(config, declared, {
      concurrency,
      workers,
      loadCollection: loadEachCollectionOnce(),
      judging: 'no-send',
    });
    refuseBlocked(blocked, [first, ...rest]);
    for await (const event of pipeline.run({
      targets: [first, ...rest],
      signal,
    }))
      console.log(eventLine(event));
  }
  const paths = DecisionPaths.from(config.outDir, loaded);
  const records: ConfirmationRecord[] = [];
  for (const split of loaded.decision.confirm.splits) {
    const confirmed = declared.confirmed.of(loaded, split);
    const record =
      confirmed === undefined
        ? await readConfirmation(paths.record(split))
        : confirmedRecord(confirmed);
    printConfirmation(record);
    records.push(record);
  }
  return records.every((record) => record.decision === 'ship')
    ? 'ship'
    : 'dont-ship';
}

// Each measure's status, its means and the one-sided bounds that give it, as
// the record holds them: evals has no notation of a bound, and the status is
// evals', never read again here.
function printConfirmation({
  confirmation,
  baseline,
  change,
  decision,
  measures,
}: ConfirmationRecord): void {
  console.log(
    `${confirmation.split}: ${decision}, ${change} against ${baseline}`,
  );
  const value = (each: number) => each.toFixed(4);
  const level = (each: number) => `${Number((each * 100).toFixed(2))}%`;
  const bound = (
    test: string,
    each: { readonly level: number; readonly threshold: number } & (
      { readonly low: number } | { readonly high: number }
    ),
  ) => {
    const [side, edge] =
      'low' in each ? ['low', each.low] : ['high', each.high];
    return `${test} ${side} ${value(edge)} at ${level(each.level)} against ${value(each.threshold)}`;
  };
  for (const outcome of measures) {
    const line = `  ${outcome.role} ${outcome.measure}: ${outcome.status}`;
    if (outcome.status === 'untested') {
      console.log(line);
      continue;
    }
    const means = `${value(outcome.baseline)} to ${value(outcome.change)}, difference ${value(outcome.difference)}`;
    switch (outcome.role) {
      case 'success':
        console.log(
          `${line}, ${means}, ${bound('superiority', outcome.superiority)}, ${bound('deterioration', outcome.deterioration)}`,
        );
        break;
      case 'guardrail':
        console.log(
          `${line}, ${means}, ${bound('non-inferiority', outcome.nonInferiority)}, ${bound('deterioration', outcome.deterioration)}`,
        );
        break;
      case 'secondary':
        console.log(
          `${line}, ${means}, interval [${value(outcome.interval.low)}, ${value(outcome.interval.high)}] at ${level(outcome.interval.level)}`,
        );
        break;
    }
  }
  if (confirmation.foreknowledge.length > 0)
    console.log(
      `  scored before this confirmation: ${confirmation.foreknowledge.join(', ')}`,
    );
}
