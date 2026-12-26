import { EventEmitter, on } from 'node:events';
import { join } from 'node:path';

import { report } from '@zukhruf/errors';
import { ComparisonDesign, type Qrels } from '@zukhruf/evals/ranking';
import {
  type KeepGoingEvent,
  Pipeline,
  type PlanStep,
  type PruneStep,
  type RunEvent,
  type Selection,
  type StageFailedError,
  type StageGraph,
  StagesFailedError,
  UnknownTargetError,
} from '@zukhruf/incremental';

import {
  DeclarationError,
  type LoadCollection,
  UnknownComparisonError,
  UnknownDecisionError,
  UnknownEvaluationError,
  loadEachCollectionOnce,
  pickSplit,
} from '@capricious/declarations';
import {
  CheckLoader,
  ComparisonLoader,
  DecisionLoader,
  EvaluationLoader,
  type LoadedCheck,
  type LoadedComparison,
  type LoadedDecision,
  type LoadedEvaluation,
  type ResolvedConfig,
  loadConfig,
} from '@capricious/declarations/loaders';

import { decide, refuseMisfit } from './check-stage.ts';
import {
  groupCheckedJudges,
  groupCollectionJudges,
} from './collection-judge.ts';
import { comparedVerdicts, diffSystem } from './compare-stage.ts';
import {
  type DeclaredConfirmations,
  confirmedRecord,
  findConfirmations,
} from './confirm-stage.ts';
import { ConfirmationLedger } from './confirmation-ledger.ts';
import {
  type Confirmed,
  type Declared,
  evaluationSplits,
  splitRuns,
} from './declared.ts';
import {
  type Blocked,
  BlockedStageError,
  type Failing,
  NoHumanGradesError,
  NoJudgeError,
  NoVerdictError,
  NothingToDiffError,
  PaidStageError,
  UnknownNameError,
  UnknownStageError,
} from './errors.ts';
import type {
  Decided,
  Emit,
  RootPruneEvent,
  SmokeEvent,
  StagesEvent,
  Warning,
} from './events.ts';
import { type ConfirmationRecord, readConfirmation } from './files.ts';
import { DeclaredCollection, type HeldOut, findHeldOut } from './held-out.ts';
import {
  type JudgeEstimate,
  type JudgeStage,
  type Judging,
  checking,
  estimateJudging,
  grading,
  judgeStageName,
  pendingRequests,
  refuseJudgeLayout,
  refusePending,
} from './judge-stage.ts';
import {
  CollectionJudgePaths,
  ComparisonPaths,
  DecisionPaths,
  checkFile,
} from './paths.ts';
import { filledCollection } from './score-stage.ts';
import { smokeRun } from './smoke-run.ts';
import { stageNames } from './stage-names.ts';
import { Stages } from './stages.ts';
import {
  type UndeclaredJudging,
  UndeclaredJudgings,
} from './undeclared-judging.ts';

const lock = 'capricious.lock.json';

// What a plan or a graph covers: every stage of the root, or the stages of
// one evaluation, comparison, decision or check.
export type Scope =
  | { readonly kind: 'root' }
  | { readonly kind: 'declaration'; readonly name: string };

// The stages of one kind that a run targets, by the declaration they are of.
export type Target =
  | {
      readonly stage: 'run' | 'judge' | 'score';
      readonly evaluation: string;
    }
  // Of an evaluation, whose judge it reports on, or of a check, which it
  // decides.
  | { readonly stage: 'judge-check'; readonly name: string }
  | { readonly stage: 'compare' | 'report'; readonly comparison: string };

export type Reproduction =
  | { readonly kind: 'every' }
  | { readonly kind: 'stage'; readonly stage: string };

// Neither changes an output, but every run needs both.
export type Parallelism = {
  readonly workers: number;
  readonly concurrency: number;
};

// A step of the plan. A judge or judge-check stage that is up to date while a
// batch is recorded for it has the paths of the records: nothing reads that
// batch until a change makes the stage stale.
export type PlannedStep =
  PlanStep | (PlanStep & { readonly records: readonly [string, ...string[]] });

export type EstimatedPlan = {
  readonly steps: readonly (
    PlannedStep | (PlanStep & { readonly estimate: JudgeEstimate })
  )[];
  readonly blocked: readonly Blocked[];
  readonly confirmed: readonly Confirmed[];
  // Of the root's plan only: these files are of no declaration.
  readonly undeclared: readonly UndeclaredJudging[];
  // What the estimates found while they filled the qrels of a held judge.
  readonly warnings: readonly Warning[];
};

export type CheckedPlan = {
  readonly steps: readonly PlannedStep[];
  readonly blocked: readonly Blocked[];
  readonly confirmed: readonly Confirmed[];
  readonly undeclared: readonly UndeclaredJudging[];
  readonly check: PlanCheck;
};

// The verdict of plan --check.
export type PlanCheck =
  | { readonly ok: true; readonly manual: readonly string[] }
  | {
      readonly ok: false;
      readonly failing: readonly [Failing, ...Failing[]];
      readonly manual: readonly string[];
    };

// What a prune would do, and each blocked stage whose files it leaves.
export type PlannedPrune = {
  readonly steps: readonly PruneStep[];
  readonly blocked: readonly Blocked[];
};

export type Survey = {
  readonly evaluations: readonly LoadedEvaluation[];
  readonly comparisons: readonly LoadedComparison[];
  readonly decisions: readonly LoadedDecision[];
  readonly checks: readonly LoadedCheck[];
  readonly failed: AggregateError | undefined;
};

// The qrels that score computes on a split, and what filling them found.
export type FilledQrels = {
  readonly qrels: Qrels;
  readonly warnings: readonly Warning[];
};

type Named =
  | { readonly kind: 'evaluation'; readonly loaded: LoadedEvaluation }
  | { readonly kind: 'comparison'; readonly loaded: LoadedComparison }
  | { readonly kind: 'decision'; readonly loaded: LoadedDecision }
  | { readonly kind: 'check'; readonly loaded: LoadedCheck };

// Every declaration of a root, with the records of the decisions, so that a
// confirmed split has no stage. Rejects with an AggregateError of each
// DeclarationError.
export async function openRoot(folder: string): Promise<Root> {
  const config = await loadConfig(folder);
  const { failed, ...declared } = await loadAll(config);
  if (failed !== undefined) throw failed;
  return new Root(
    config,
    declared,
    await findConfirmations(config, declared.decisions, declared.heldOut),
  );
}

// What of a root loads, and the failures of the rest.
export async function surveyRoot(folder: string): Promise<Survey> {
  return loadAll(await loadConfig(folder));
}

// A root of declarations, as DVC's Repo is: its stages, planned, drawn, run
// and reproduced. It prints nothing: each run gives its events. Only
// openRoot builds one, so a Root always holds every declaration it loaded.
class Root {
  readonly #config: ResolvedConfig;
  readonly #declared: Omit<Declared, 'confirmed'>;
  readonly #confirmations: DeclaredConfirmations;

  constructor(
    config: ResolvedConfig,
    declared: Omit<Declared, 'confirmed'>,
    confirmations: DeclaredConfirmations,
  ) {
    this.#config = config;
    this.#declared = declared;
    this.#confirmations = confirmations;
  }

  // The declarations with the confirmed splits, which can load a held-out
  // split. Once for each command, as a confirm stage adds to them.
  async #settled(): Promise<Declared> {
    return {
      ...this.#declared,
      confirmed: await this.#confirmations.byQueries(),
    };
  }

  plan(scope: Scope, mode: 'estimate'): Promise<EstimatedPlan>;
  plan(scope: Scope, mode: 'check'): Promise<CheckedPlan>;
  async plan(
    scope: Scope,
    mode: 'estimate' | 'check',
  ): Promise<EstimatedPlan | CheckedPlan> {
    const config = this.#config;
    const each = scope.kind === 'root' ? undefined : this.#named(scope.name);
    // A manual stage never fails the check, so it reads no collection, neither
    // to estimate one nor to tell whether a split is confirmed, and needs no
    // network for a collection on the Hugging Face Hub (ADR 0010).
    const declared =
      mode === 'check'
        ? { ...this.#declared, confirmed: this.#confirmations.byKeys() }
        : await this.#settled();
    // The stage keys parse no collection; the estimates of held judges parse
    // each of theirs once, and only without --check.
    const loadCollection = loadEachCollectionOnce();
    const warnings: Warning[] = [];
    const { pipeline, blocked: everyBlocked } = await this.#pipeline(
      declared,
      { concurrency: 1, workers: 1 },
      {
        loadCollection,
        judging: 'no-send',
        // Declaring the stages runs none, so nothing emits.
        emit: () => undefined,
      },
    );
    const stages = each === undefined ? undefined : namedStages(declared, each);
    const blocked =
      stages === undefined
        ? everyBlocked
        : everyBlocked.filter(({ stage }) => stages.includes(stage));
    const unread = declared.confirmed.unread
      .map(({ decision, split }) => stageNames.confirm(decision.name, split))
      .filter((stage) => stages?.includes(stage) !== false);
    let planned: readonly PlanStep[];
    if (stages === undefined) {
      planned = (await pipeline.plan({})).steps;
    } else {
      const undeclaredStages = new Set([
        ...blocked.map(({ stage }) => stage),
        ...unread,
      ]);
      const [first, ...rest] = stages.filter(
        (stage) => !undeclaredStages.has(stage),
      );
      // A decision whose every held-out split is confirmed, blocked or unread
      // has no stage to plan.
      planned =
        first === undefined
          ? []
          : (await pipeline.plan({ targets: [first, ...rest] })).steps;
    }
    let confirmed: readonly Confirmed[];
    if (each === undefined) confirmed = declared.confirmed.all();
    else if (each.kind === 'decision')
      confirmed = declared.confirmed.by(each.loaded);
    else confirmed = [];
    const undeclared =
      each === undefined
        ? await new UndeclaredJudgings(
            config.outDir,
            declared,
            // An unread split can have a judge stage.
            paidStages({
              ...declared,
              confirmed: declared.confirmed.withUnreadOpen(),
            }),
          ).find()
        : [];
    const steps = planned.map((step): PlannedStep => {
      const records = isStale(step)
        ? undefined
        : this.#records(declared, step.stage);
      return records === undefined ? step : { ...step, records };
    });
    if (mode === 'check')
      return {
        steps,
        blocked,
        confirmed,
        undeclared,
        check: checkPlan(planned, blocked, unread),
      };
    await refuseJudgeLayouts(declared, planned, loadCollection);
    const estimates = await estimateHeldJudges(config, declared, {
      steps: planned,
      pipeline,
      loadCollection,
      emit: (warning) => {
        warnings.push(warning);
      },
    });
    return {
      steps: steps.map((step) => {
        const estimate = estimates.get(step.stage);
        return estimate === undefined ? step : { ...step, estimate };
      }),
      blocked,
      confirmed,
      undeclared,
      warnings,
    };
  }

  // The stages and their files, with no lock: the name's stages alone draw
  // it, where a plan or a run needs every stage.
  async graph(scope: Scope): Promise<StageGraph> {
    const each = scope.kind === 'root' ? undefined : this.#named(scope.name);
    const declared = await this.#settled();
    const { pipeline } = await buildPipeline(
      this.#config,
      each === undefined ? declared : declaredBy(declared, each),
      {
        concurrency: 1,
        workers: 1,
        loadCollection: loadEachCollectionOnce(),
        judging: 'no-send',
        emit: () => undefined,
      },
    );
    return pipeline.graph();
  }

  // Not a stage: the qrels that score computes on the split, written nowhere.
  // The split is needed when the collection has more than one, as a
  // comparison's is.
  async qrels(
    evaluation: string,
    split: string | undefined,
  ): Promise<FilledQrels> {
    const loaded = this.#evaluationNamed(evaluation);
    const picked = pickSplit(loaded.evaluation.collection.splits, split);
    if (picked.kind === 'refused') throw picked.error;
    const problems = heldOutProblems(
      this.#declared.heldOut,
      loaded,
      picked.split,
    );
    if (problems.length > 0) throw new DeclarationError(loaded.file, problems);
    const warnings: Warning[] = [];
    const collection = await filledCollection(
      loaded,
      picked.split,
      this.#config.outDir,
      new DeclaredCollection(
        loaded.collection,
        loaded.evaluation.collection,
      ).loadOnce(),
      (warning) => {
        warnings.push(warning);
      },
    );
    return { qrels: collection.qrels, warnings };
  }

  // The stages of the target, and their stale upstream stages. Only a judge
  // stage's own target sends its batch. A stage that fails stops only the
  // stages that read it, and the call rejects at the end, with each failure; a
  // bug ends it at once.
  run(
    target: Target,
    parallelism: Parallelism,
    signal: AbortSignal,
  ): AsyncIterable<StagesEvent> {
    return streamed(signal, async (send, { runPass, throwFailures }) => {
      const declared = await this.#settled();
      const emit = this.#tellingRecords(declared, send);
      const passes = this.#targets(declared, target);
      const loadCollection = loadEachCollectionOnce();
      const check =
        target.stage === 'judge-check' ? this.#check(target.name) : undefined;
      if (check !== undefined) await refuseMisfit(check, loadCollection);
      const built = await this.#pipeline(declared, parallelism, {
        loadCollection,
        judging:
          target.stage === 'judge' || target.stage === 'judge-check'
            ? 'send'
            : 'no-send',
        emit,
      });
      refuseBlocked(built.blocked, passes.flat());
      const upToDate = new Set<string>();
      for (const [first, ...rest] of passes) {
        // An evaluation with no system has no run to target.
        if (first === undefined) continue;
        await runPass(built, { targets: [first, ...rest], signal }, (event) => {
          if (event.type === 'skip' || event.type === 'cutoff')
            upToDate.add(event.stage);
          emit(event);
        });
      }
      // A compare stage that ran gave its verdicts; one up to date gives those
      // of its file, as dvc metrics show shows metrics without a rerun. A
      // stage that gave no event (held behind a manual stage) has no current
      // file.
      if (
        target.stage === 'compare' &&
        upToDate.has(stageNames.compare(target.comparison))
      )
        emit(
          await comparedVerdicts(
            ComparisonPaths.from(
              this.#config.outDir,
              this.#comparisonNamed(target.comparison),
            ),
          ),
        );
      // As for a compare stage: a check stage that ran gave its verdict, and one
      // up to date gives it here, before the failures.
      const verdictHere =
        check !== undefined && upToDate.has(stageNames.check(check.name));
      if (!verdictHere) throwFailures();
      if (check === undefined) return;
      const { outDir } = this.#config;
      const result = await decide(check, outDir, loadCollection);
      if (verdictHere)
        emit({
          type: 'checked',
          check: check.name,
          result,
          path: checkFile(outDir, check),
        });
      // Before NoVerdictError: the part that failed is why there is no verdict.
      throwFailures();
      if (result.kind === 'undecided')
        throw new NoVerdictError(check.name, result.checked, result.pairs);
    });
  }

  // One stage by the name that plan gives, as `dvc repro <stage>` does, or
  // every stale automatic stage of the root, as `dvc repro` with no target.
  reproduce(
    selection: Reproduction,
    parallelism: Parallelism,
    signal: AbortSignal,
  ): AsyncIterable<StagesEvent> {
    return streamed(signal, async (send, engine) => {
      const declared = await this.#settled();
      const emit = this.#tellingRecords(declared, send);
      const run = { signal, engine, emit };
      await (selection.kind === 'every'
        ? this.#reproduceEvery(declared, parallelism, run)
        : this.#reproduceStage(declared, selection.stage, parallelism, run));
    });
  }

  // Its stale upstream stages, then it. The engine holds a manual stage that
  // is not the target, so a judge upstream reads as it is; then each stale
  // judge and judge-check stage upstream that would send no request runs,
  // which rewrites its lock entry and writes no grade, as inspect_ai and
  // promptfoo make a rerun with nothing pending free (#8387). A judge stage
  // that would send one request or more runs only by its own target.
  async #reproduceStage(
    declared: Declared,
    stage: string,
    parallelism: Parallelism,
    { signal, engine, emit }: Reproducing,
  ): Promise<void> {
    const config = this.#config;
    const confirmed = declared.confirmed.named(stage);
    if (confirmed !== undefined) {
      emit({ type: 'confirmed', confirmed });
      return;
    }
    const loadCollection = loadEachCollectionOnce();
    const built = await this.#pipeline(declared, parallelism, {
      loadCollection,
      judging: 'no-send',
      emit,
    });
    const { pipeline, blocked } = built;
    refuseBlocked(blocked, [stage]);
    const paid = paidStages(declared).get(stage);
    // Counted before anything runs: a stage that would send is refused with
    // the command that sends, and its pairs are known only from runs that are
    // up to date.
    if (paid !== undefined) {
      const { steps } = await pipeline.plan({ targets: [stage] });
      for await (const each of staleJudgeStages(declared, steps, pipeline)) {
        if (!each.runsUpToDate)
          throw new PaidStageError(stage, {
            sends:
              'routes' in paid.on.declared.sending
                ? 'a paid batch'
                : 'paid calls',
            command: paid.command,
            name: paid.on.askedBy,
          });
        const paths = CollectionJudgePaths.from(config.outDir, each.stage.on);
        const requests = await pendingRequests(
          each.stage,
          paths,
          loadCollection,
          emit,
        );
        refusePending(each.stage, each.stage.files(paths), requests);
      }
    }
    let whole: boolean;
    try {
      whole = await engine.runPass(built, { targets: [stage], signal }, emit);
    } catch (error) {
      if (error instanceof UnknownTargetError)
        throw new UnknownStageError(stage);
      throw error;
    }
    if (whole)
      await judgeWhatSendsNothing(config, declared, {
        built,
        selection: { targets: [stage] },
        loadCollection,
        signal,
        engine,
        emit,
      });
    engine.throwFailures();
  }

  // Every stale automatic stage, then each stale judge and judge-check stage
  // that would send no request, as for one stage. A manual stage is held, and
  // an event names each held one that is still stale; then each blocked
  // stage gets one. So after it plan --check passes, unless an automatic
  // stage is blocked, which fails it as it fails the check.
  async #reproduceEvery(
    declared: Declared,
    parallelism: Parallelism,
    { signal, engine, emit }: Reproducing,
  ): Promise<void> {
    const loadCollection = loadEachCollectionOnce();
    const built = await this.#pipeline(declared, parallelism, {
      loadCollection,
      judging: 'no-send',
      emit,
    });
    const { pipeline, blocked } = built;
    const whole = await engine.runPass(built, { signal }, emit);
    if (whole)
      await judgeWhatSendsNothing(this.#config, declared, {
        built,
        selection: {},
        loadCollection,
        signal,
        engine,
        emit,
      });
    const [firstHeld, ...held] = (await pipeline.plan()).steps
      .filter((step) => step.action === 'hold' && step.status.state === 'stale')
      .map(({ stage }) => stage);
    if (firstHeld !== undefined)
      emit({ type: 'held', stages: [firstHeld, ...held] });
    for (const each of blocked) emit({ type: 'blocked', blocked: each });
    engine.throwFailures();
    const [first, ...rest] = blocked.filter(
      ({ trigger }) => trigger === 'automatic',
    );
    if (first !== undefined) throw new BlockedStageError([first, ...rest]);
  }

  // The confirm stages of each held-out split of a decision that no record
  // confirmed, then the record of each split, read back: the record of a
  // confirmed split, from git when it is not on disk, is given and counts
  // too, and nothing runs for it; when its file is cut, the whole text is
  // written over it, but never over a file that the user has no permission to
  // read: the call then rejects and names that file. Each confirm stage is the
  // target, so the engine holds a judge stage upstream, as for reproduce:
  // confirm never sends a paid request. Ends with the decision.
  confirm(
    decision: string,
    parallelism: Parallelism,
    signal: AbortSignal,
  ): AsyncIterable<StagesEvent | Decided> {
    return streamed<StagesEvent | Decided>(signal, async (emit, engine) => {
      const loaded = this.#decisionNamed(decision);
      const declared = await this.#settled();
      const paths = DecisionPaths.from(this.#config.outDir, loaded);
      const ledger = new ConfirmationLedger(this.#config);
      for (const each of declared.confirmed.by(loaded)) {
        emit({ type: 'confirmed', confirmed: each });
        const path = paths.record(each.split, each.key);
        if (await ledger.repair(path, each.text))
          emit({ type: 'record-restored', path });
      }
      const [first, ...rest] = namedStages(declared, {
        kind: 'decision',
        loaded,
      });
      if (first !== undefined) {
        const built = await this.#pipeline(declared, parallelism, {
          loadCollection: loadEachCollectionOnce(),
          judging: 'no-send',
          emit,
        });
        refuseBlocked(built.blocked, [first, ...rest]);
        await engine.runStages(
          built,
          { targets: [first, ...rest], signal },
          emit,
        );
      }
      const { collection } = loaded.evaluation.evaluation;
      const records: ConfirmationRecord[] = [];
      for (const split of loaded.decision.confirm.splits) {
        const confirmed = declared.confirmed.of(loaded, split);
        const record =
          confirmed === undefined
            ? await readConfirmation(
                paths.record(
                  split,
                  declared.heldOut.recordKey(collection, split),
                ),
              )
            : confirmedRecord(confirmed);
        emit({ type: 'confirmation', record });
        records.push(record);
      }
      emit({
        type: 'decided',
        decision: records.every((record) => record.decision === 'ship')
          ? 'ship'
          : 'dont-ship',
      });
    });
  }

  // Each system of a comparison as it runs now against its run file at a
  // revision, such as HEAD, as `dvc metrics diff` compares the workspace with
  // HEAD: not a stage, since a revision that moves with each commit would
  // make the lock that the commit records stale (#8777). The score stage of
  // the comparison's evaluation runs first, as compare runs it, and a judge
  // stage upstream is held; the rest writes files that no stage declares.
  diff(
    comparison: string,
    at: string,
    parallelism: Parallelism,
    signal: AbortSignal,
  ): AsyncIterable<StagesEvent> {
    return streamed(signal, async (emit, { runStages }) => {
      const loaded = this.#comparisonNamed(comparison);
      const systems = new Set(
        ComparisonDesign.from(loaded.comparison.design).systems.filter(
          (ref) => typeof ref === 'string',
        ),
      );
      if (systems.size === 0) throw new NothingToDiffError(loaded.file);
      const loadCollection = loadEachCollectionOnce();
      const declared = await this.#settled();
      const built = await this.#pipeline(declared, parallelism, {
        loadCollection,
        judging: 'no-send',
        emit,
      });
      await runStages(
        built,
        {
          targets: [stageNames.score(loaded.evaluation.name, loaded.split)],
          signal,
        },
        emit,
      );
      for (const system of systems)
        await diffSystem(
          this.#config,
          loaded,
          { system, at },
          loadCollection,
          emit,
        );
    });
  }

  // A smoke run: the systems of the evaluation on the first queries of each
  // split that no decision holds out, outside the pipeline, so the lock and
  // the outDir stay as they are. A leave aborts the queries in flight: nothing
  // keeps their answers, so to wait for them would only pay for more calls.
  smoke(
    evaluation: string,
    limit: number,
    parallelism: Parallelism,
    signal: AbortSignal,
  ): AsyncIterable<SmokeEvent> {
    return streamed<SmokeEvent>(signal, async (emit, _engine, left) => {
      const loaded = this.#evaluationNamed(evaluation);
      // An evaluation with no system has no run to target.
      if (Object.keys(loaded.evaluation.systems).length === 0) return;
      const { collection, evaluation: declared } = loaded;
      const splits = evaluationSplits(loaded, this.#declared.heldOut);
      const loadCollection = new DeclaredCollection(
        collection,
        declared.collection,
      ).loadOnce();
      // A smoke run has no pass, which would refuse the gap before it starts.
      if (loaded.judge !== undefined)
        for (const split of splits)
          await refuseJudgeLayout(
            { collection, loader: declared.collection, split },
            loadCollection,
          );
      await smokeRun(loaded, splits, {
        srcDir: this.#config.srcDir,
        outDir: this.#config.outDir,
        limit,
        ...parallelism,
        loadCollection,
        signal: AbortSignal.any([signal, left]),
        emit,
      });
    });
  }

  // A dry run of prune: it writes nothing.
  async planPrune(): Promise<PlannedPrune> {
    const { pipeline, targets, kept, blocked } = await this.#prunable();
    if (targets === undefined) return { steps: kept, blocked };
    try {
      const { steps } = await pipeline.planPrune({ targets });
      return { steps: [...steps, ...kept], blocked };
    } catch (error) {
      if (error instanceof UnknownTargetError) return this.planPrune();
      throw error;
    }
  }

  // Deletes the outputs that no declaration derives any more, each only when
  // it is free to make again, or nothing reads it any more, and it has the
  // bytes that the lock records. The engine's prune reads no event ahead, so a
  // host that leaves the loop loses no later file; streamed would read ahead. A
  // target is unknown when another prune took it after the plan: the engine
  // says so before it deletes anything, so the prune starts again on what is
  // left.
  async *prune(signal: AbortSignal): AsyncGenerator<RootPruneEvent> {
    const { pipeline, targets, kept, blocked } = await this.#prunable();
    if (targets !== undefined)
      try {
        for await (const event of pipeline.prune({ targets, signal }))
          if (event.type !== 'retain') yield event;
      } catch (error) {
        if (!(error instanceof UnknownTargetError)) throw error;
        yield* this.prune(signal);
        return;
      }
    for (const step of kept) yield { type: 'kept', step };
    for (const each of blocked) yield { type: 'blocked', blocked: each };
  }

  // The stages to prune, undefined when there is none, as a prune with no
  // target takes every stage. Left out are a blocked stage, which the pipeline
  // lacks though the root declares it, and each kept one: a stage whose policy
  // is retain, as a target would lose the lock record of each file that is not
  // on the disk, such as on a fresh clone; and a stage that awaits a confirm,
  // which is retained the same way. What a stage that is left out reads stays
  // too, so the steps of the targets come from a plan of them, not from this
  // one.
  async #prunable(): Promise<{
    readonly pipeline: Pipeline;
    readonly targets: readonly [string, ...string[]] | undefined;
    readonly kept: readonly PruneStep[];
    readonly blocked: readonly Blocked[];
  }> {
    const declared = await this.#settled();
    const { pipeline, blocked } = await this.#pipeline(
      declared,
      { concurrency: 1, workers: 1 },
      {
        loadCollection: loadEachCollectionOnce(),
        judging: 'no-send',
        emit: () => undefined,
      },
    );
    const { steps } = await pipeline.planPrune();
    const blockedStages = new Set(blocked.map(({ stage }) => stage));
    const targets: string[] = [];
    const kept: PruneStep[] = [];
    for (const step of steps) {
      const { stage } = step;
      if (blockedStages.has(stage)) continue;
      if (step.policy === 'delete' && !awaitsConfirm(declared, stage)) {
        targets.push(stage);
        continue;
      }
      const retained =
        step.policy === 'retain'
          ? step.retained
          : step.files.map(({ path }) => path);
      // A step with no file on the disk has no line.
      if (retained.length > 0)
        kept.push({ stage, entry: 'keep', policy: 'retain', retained });
    }
    const [first, ...rest] = targets;
    return {
      pipeline,
      targets: first === undefined ? undefined : [first, ...rest],
      kept,
      blocked: blocked.filter(({ stage }) =>
        steps.some((step) => step.stage === stage),
      ),
    };
  }

  // Gives each event, and after that of a judge or judge-check stage that is
  // up to date, the batch that is recorded for it.
  #tellingRecords(
    declared: Declared,
    emit: Emit<StagesEvent>,
  ): Emit<StagesEvent> {
    return (event) => {
      emit(event);
      if (event.type !== 'skip' && event.type !== 'cutoff') return;
      const records = this.#records(declared, event.stage);
      if (records !== undefined)
        emit({ type: 'batch-recorded', stage: event.stage, records });
    };
  }

  #records(
    declared: Declared,
    stage: string,
  ): readonly [string, ...string[]] | undefined {
    const paid = paidStages(declared).get(stage);
    if (paid === undefined) return undefined;
    const paths = CollectionJudgePaths.from(this.#config.outDir, paid.on);
    const [first, ...rest] = paid.files(paths).records;
    return first === undefined ? undefined : [first, ...rest];
  }

  // Every stage: a prune takes a stage that the list lacks as removed.
  #pipeline(
    declared: Declared,
    parallelism: Parallelism,
    run: {
      readonly loadCollection: LoadCollection;
      readonly judging: Judging;
      readonly emit: Emit<StagesEvent>;
    },
  ): Promise<BuiltPipeline> {
    return buildPipeline(this.#config, declared, {
      ...parallelism,
      ...run,
    });
  }

  // The stages that the target names, in the passes that run them: a pass
  // starts once the one before it has ended, also with a failure.
  #targets(declared: Declared, target: Target): string[][] {
    switch (target.stage) {
      case 'compare':
      case 'report':
        return [
          [
            stageNames[target.stage](
              this.#comparisonNamed(target.comparison).name,
            ),
          ],
        ];
      case 'run':
      case 'score': {
        const { stage, evaluation } = target;
        const loaded = this.#evaluationNamed(evaluation);
        // Each split of the evaluation's collection that no decision holds
        // out.
        return [
          evaluationSplits(loaded, declared.heldOut).flatMap((split) =>
            stage === 'run'
              ? Object.keys(loaded.evaluation.systems).map((system) =>
                  stageNames.run(loaded.collection.name, split, system),
                )
              : [stageNames.score(evaluation, split)],
          ),
        ];
      }
      case 'judge': {
        const { evaluation } = target;
        const loaded = this.#evaluationNamed(evaluation);
        if (loaded.judge === undefined) throw new NoJudgeError(evaluation);
        // The stages of each split and the evaluation's judge, which every
        // evaluation that declares both shares; the judge stage of a held-out
        // split pools the runs of the decision's baseline and change. Each
        // split has a budget of its own, so one that fails keeps no other from
        // being judged.
        return [
          groupCollectionJudges(splitRuns(declared))
            .filter(({ evaluations }) =>
              evaluations.some(({ name }) => name === evaluation),
            )
            .map((collectionJudge) => judgeStageName(grading(collectionJudge))),
        ];
      }
      case 'judge-check': {
        const { name } = target;
        const check = this.#check(name);
        if (check !== undefined)
          return [
            check.parts.map(({ collection, split }) =>
              stageNames['judge-check'](
                collection.name,
                split,
                check.judge.name,
              ),
            ),
            [stageNames.check(name)],
          ];
        const loaded = declared.evaluations.find((each) => each.name === name);
        if (loaded === undefined)
          throw new UnknownNameError(
            this.#config.srcDir,
            ['evaluation', 'check'],
            name,
            [...declared.evaluations, ...declared.checks].map(
              (each) => each.name,
            ),
          );
        const { collection, judge } = loaded;
        if (judge === undefined) throw new NoJudgeError(name);
        if (loaded.evaluation.collection.peopleGraded().length === 0)
          throw new NoHumanGradesError(name);
        // The splits that groupCheckedJudges gives a stage.
        const splits = evaluationSplits(loaded, declared.heldOut);
        // An agreement that ranks its systems reads their runs, so the checks
        // are a pass of their own: a system that fails keeps no judge from
        // being checked, and the agreement reads the grades there are after a
        // check that failed.
        return (['judge-check', 'agreement'] as const).map((stage) =>
          splits.map((split) =>
            stageNames[stage](collection.name, split, judge.name),
          ),
        );
      }
    }
  }

  #check(name: string): LoadedCheck | undefined {
    return this.#declared.checks.find((each) => each.name === name);
  }

  #comparisonNamed(comparison: string): LoadedComparison {
    return declaredNamed(
      this.#declared.comparisons,
      comparison,
      join(this.#config.srcDir, 'comparisons'),
      UnknownComparisonError,
    );
  }

  #decisionNamed(decision: string): LoadedDecision {
    return declaredNamed(
      this.#declared.decisions,
      decision,
      join(this.#config.srcDir, 'decisions'),
      UnknownDecisionError,
    );
  }

  #evaluationNamed(evaluation: string): LoadedEvaluation {
    return declaredNamed(
      this.#declared.evaluations,
      evaluation,
      join(this.#config.srcDir, 'evaluations'),
      UnknownEvaluationError,
    );
  }

  #named(name: string): Named {
    const declared = this.#declared;
    const comparison = declared.comparisons.find((each) => each.name === name);
    if (comparison !== undefined)
      return { kind: 'comparison', loaded: comparison };
    const decision = declared.decisions.find((each) => each.name === name);
    if (decision !== undefined) return { kind: 'decision', loaded: decision };
    const evaluation = declared.evaluations.find((each) => each.name === name);
    if (evaluation !== undefined)
      return { kind: 'evaluation', loaded: evaluation };
    const check = this.#check(name);
    if (check !== undefined) return { kind: 'check', loaded: check };
    throw new UnknownNameError(
      this.#config.srcDir,
      ['evaluation', 'comparison', 'decision', 'check'],
      name,
      [
        ...declared.evaluations,
        ...declared.comparisons,
        ...declared.decisions,
        ...declared.checks,
      ].map((each) => each.name),
    );
  }
}

function declaredNamed<Loaded extends { readonly name: string }>(
  declarations: readonly Loaded[],
  name: string,
  folder: string,
  Unknown: new (folder: string, name: string, known: string[]) => Error,
): Loaded {
  const loaded = declarations.find((each) => each.name === name);
  if (loaded === undefined)
    throw new Unknown(
      folder,
      name,
      declarations.map((each) => each.name),
    );
  return loaded;
}

// The events of a body in the order it emits them, as it emits them, so a
// long stage's events show while it runs; the stream ends with the body's
// error after every event emitted before it (events.on reads the unread
// events first). A host that stops early waits for the stage in flight, no
// other stage starts, and an error of the engine's own work, such as a lock
// that cannot be written, comes out of its break, as out of a break of the
// engine's own stream: the next run starts that stage again, and pays again.
// Every other later error is dropped: emitted with no listener, it would end
// the process.
function streamed<Event>(
  signal: AbortSignal,
  body: (emit: Emit<Event>, engine: Engine, left: AbortSignal) => Promise<void>,
): AsyncGenerator<Event> {
  const channel = new EventEmitter();
  const left = new AbortController();
  const runs = new AsyncDisposableStack();
  // What a second leave waits for: the same runs, without the error that the
  // first leave throws.
  let stopped = Promise.resolve();
  const runStages: RunStages = async (
    { pipeline, refuseGaps },
    selection,
    each,
  ) => {
    await refuseGaps(selection);
    for await (const event of runs.use(pipeline.run(selection))) each(event);
  };
  const failures: StageFailedError[] = [];
  const throwFailures = () => {
    const [first, ...rest] = failures;
    if (first === undefined) return;
    if (rest.length === 0) throw first;
    throw new StagesFailedError([first, ...rest]);
  };
  // An error of the engine's own work, such as a lock that cannot be written,
  // comes with the failures before it, as nothing else tells their reasons; an
  // abort is the host's own, and ends the command with its reason alone.
  const withFailures = (error: unknown) =>
    failures.length === 0 ||
    error === signal.reason ||
    error instanceof StagesFailedError ||
    failures.some((each) => each === error)
      ? error
      : new AggregateError(
          [...failures, error],
          'A stage failed, and then the pipeline could not go on',
        );
  const runPass: Engine['runPass'] = async (
    { pipeline, refuseGaps },
    selection,
    each,
  ) => {
    await refuseGaps(selection);
    const before = failures.length;
    let isBug = false;
    try {
      for await (const event of runs.use(
        pipeline.run({ ...selection, failurePolicy: 'keep-going' }),
      )) {
        each(event);
        if (event.type !== 'failed') continue;
        failures.push(event.error);
        isBug = report(event.error).kind === 'unexpected';
        if (isBug) break;
      }
    } catch (error) {
      // Each failure of a StagesFailedError came as an event.
      if (!(error instanceof StagesFailedError)) throw error;
    }
    if (isBug) throwFailures();
    return failures.length === before;
  };
  const read = async function* (): AsyncGenerator<Event> {
    const events = on(channel, 'event', { close: ['end'] });
    body(
      (event) => {
        channel.emit('event', event);
      },
      { runStages, runPass, throwFailures },
      left.signal,
    ).then(
      () => channel.emit('end'),
      (error: unknown) => {
        if (!left.signal.aborted) channel.emit('error', withFailures(error));
      },
    );
    try {
      for await (const [event] of events) yield event;
    } finally {
      // The stream ended by itself: each run has ended, and the host has its
      // error, so a later leave has nothing to dispose of.
      if (!runs.disposed) runs.move();
    }
  };
  const reading = read();
  // A generator queues its return() behind a next() that still waits, so the
  // leave is heard here first, and it ends that next().
  const leave = async (value: unknown) => {
    left.abort();
    channel.emit('end');
    // Before the generator closes: its finally lets go of the runs.
    const inFlight = runs.disposed ? stopped : runs.disposeAsync();
    stopped = inFlight.catch(() => undefined);
    const last = await reading.return(value);
    await inFlight;
    return last;
  };
  return {
    next: () => reading.next(),
    return: leave,
    throw: async (error) => {
      await leave(undefined);
      return reading.throw(error);
    },
    [Symbol.asyncIterator]() {
      return this;
    },
    [Symbol.asyncDispose]: async () => {
      await leave(undefined);
    },
  };
}

// Runs the selected stages, and gives each event of the engine. Rejects at the
// first stage that fails.
type RunStages = (
  built: BuiltPipeline,
  selection: Selection & { readonly signal: AbortSignal },
  each: (event: RunEvent) => void,
) => Promise<void>;

// The runs of the engine that one command makes.
type Engine = {
  readonly runStages: RunStages;
  // Runs the selected stages as one pass of a command, and says whether each of
  // them succeeded. A failure is kept for the end of the command, so another
  // pass can start. A bug rejects at once, with the failures before it, and so
  // does an error of the engine's own work, which streamed gives with them.
  readonly runPass: (
    built: BuiltPipeline,
    selection: Selection & { readonly signal: AbortSignal },
    each: (event: KeepGoingEvent) => void,
  ) => Promise<boolean>;
  // Throws what the passes kept: one failure as itself, more as one error with
  // their count.
  readonly throwFailures: () => void;
};

// What each run of the engine in a reproduction shares.
type Reproducing = {
  readonly signal: AbortSignal;
  readonly engine: Engine;
  readonly emit: Emit<StagesEvent>;
};

// The verdict of plan --check, as `dvc status -q` and `terraform plan
// -detailed-exitcode` give one: an automatic stage that would run or is
// blocked fails it; a manual stage sends paid requests or confirms a decision
// once, so a person runs it, and it is only named, also when only the data of
// its split tells whether it was confirmed.
function checkPlan(
  steps: readonly PlanStep[],
  blocked: readonly Blocked[],
  unread: readonly string[],
): PlanCheck {
  const manual = [
    ...steps
      .filter((step) => step.trigger === 'manual' && isStale(step))
      .map(({ stage }) => stage),
    ...blocked
      .filter(({ trigger }) => trigger === 'manual')
      .map(({ stage }) => stage),
    ...unread,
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

function isStale(step: PlanStep): boolean {
  return (
    step.action === 'run' ||
    (step.action === 'hold' && step.status.state === 'stale')
  );
}

// The estimate of each stale judge stage that plan holds: what the judge
// would send, counted for free, once the runs that it pools are up to date.
async function estimateHeldJudges(
  { outDir }: ResolvedConfig,
  declared: Declared,
  {
    steps,
    pipeline,
    loadCollection,
    emit,
  }: {
    readonly steps: readonly PlanStep[];
    readonly pipeline: Pipeline;
    readonly loadCollection: LoadCollection;
    readonly emit: Emit<Warning>;
  },
): Promise<Map<string, JudgeEstimate>> {
  const estimates = new Map<string, JudgeEstimate>();
  for await (const { stage, name, runsUpToDate } of staleJudgeStages(
    declared,
    steps,
    pipeline,
  ))
    estimates.set(
      name,
      runsUpToDate
        ? await estimateJudging(
            stage,
            CollectionJudgePaths.from(outDir, stage.on),
            loadCollection,
            emit,
          )
        : { status: 'runs-stale' },
    );
  return estimates;
}

// Each judge and judge-check stage that the steps run or hold stale, the run
// stages that it pools, and whether they are up to date: only then are its
// pairs known.
async function* staleJudgeStages(
  declared: Declared,
  steps: readonly PlanStep[],
  pipeline: Pipeline,
): AsyncGenerator<{
  readonly stage: JudgeStage;
  readonly name: string;
  readonly pooledRuns: readonly string[];
  readonly runsUpToDate: boolean;
}> {
  for (const [name, stage] of paidStages(declared)) {
    const step = steps.find((each) => each.stage === name);
    if (step === undefined || !isStale(step)) continue;
    const { collection, split } = stage.on;
    const pooledRuns = stage.pooledSystems.map((system) =>
      stageNames.run(collection.name, split, system),
    );
    const runsUpToDate = await upToDate(pipeline, pooledRuns);
    yield { stage, name, pooledRuns, runsUpToDate };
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

// A run that targets a blocked stage runs nothing: its upstream stages would
// run for a stage that cannot.
function refuseBlocked(
  blocked: readonly Blocked[],
  targets: readonly string[],
): void {
  const [first, ...rest] = blocked.filter(({ stage }) =>
    targets.includes(stage),
  );
  if (first !== undefined) throw new BlockedStageError([first, ...rest]);
}

// Whether the stage is a score or agreement stage of a held-out split that no
// record of the declared decision confirmed on the data of now: no stage makes
// its files again, and the record that a later confirm writes learns from the
// scores files that the split was scored before. A record tells that confirm the
// same only of the data that it confirmed, so one of the split before its data
// changed frees nothing.
function awaitsConfirm(
  { evaluations, heldOut, confirmed }: Declared,
  stage: string,
): boolean {
  for (const { name, collection, evaluation } of evaluations)
    for (const split of evaluation.collection.splits) {
      const score = stageNames.score(name, split);
      const ofSplit =
        stage === score ||
        // A past run's score.
        stage.startsWith(`${score}:`) ||
        stage.startsWith(stageNames.agreement(collection.name, split, ''));
      if (!ofSplit) continue;
      const same = heldOut.same(evaluation.collection, split);
      if (
        same.some(
          (each) =>
            confirmed.of(each.decision, each.split)?.key ===
            heldOut.recordKey(evaluation.collection, split),
        )
      )
        continue;
      if (
        same.some((each) =>
          each.decision.decision.confirm.splits.includes(each.split),
        )
      )
        return true;
    }
  return false;
}

// An evaluation's stages are the score stages of the splits that no decision
// holds out, which loadAll leaves one or more; a comparison's are its
// evaluation's score stage on its split, its compare and its report; a
// decision's are the confirm stages of its held-out splits that no record
// confirmed, none when each is confirmed; a check's is its verdict. plan
// plans those that are not blocked, with what they read.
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
    case 'check':
      return [stageNames.check(each.loaded.name)];
  }
}

// The name's stages, with the evaluations that share its judge stages: those
// pool their runs too. The decisions of the evaluations' collections stay,
// as their held-out splits are no evaluation's.
function declaredBy(declared: Declared, each: Named): Declared {
  if (each.kind === 'check')
    return {
      ...declared,
      evaluations: [],
      comparisons: [],
      decisions: [],
      checks: [each.loaded],
    };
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
    checks: [],
    heldOut: declared.heldOut,
    confirmed: declared.confirmed,
  };
}

type BuiltPipeline = {
  readonly pipeline: Pipeline;
  readonly blocked: Stages['blocked'];
  // What the engine asks before each pass, for every command: a judge's stages
  // load their split only once the systems before them have run, which can call
  // a paid model too.
  readonly refuseGaps: (selection: Selection) => Promise<void>;
};

async function buildPipeline(
  config: ResolvedConfig,
  declared: Declared,
  options: {
    readonly concurrency: number;
    readonly workers: number;
    readonly loadCollection: LoadCollection;
    readonly judging: Judging;
    readonly emit: Emit<StagesEvent>;
  },
): Promise<BuiltPipeline> {
  const { stages, blocked } = await Stages.from(config, declared, options);
  const pipeline = new Pipeline({ root: config.root, lock, stages });
  return {
    pipeline,
    blocked,
    async refuseGaps(selection) {
      const declaresOne = paidStages(declared)
        .values()
        .some(({ on: { loader } }) => loader.judgeTexts !== undefined);
      // A plan hashes the files of its stages.
      if (!declaresOne) return;
      const { steps } = await pipeline.plan(selection);
      await refuseJudgeLayouts(declared, steps, options.loadCollection);
    },
  };
}

// Of the judge and judge-check stages alone: each stage that reads a judge's
// grades has the one that writes them as a step of its plan. One that is up to
// date has no gap, as its definition and its code hold the layout and the data.
async function refuseJudgeLayouts(
  declared: Declared,
  steps: readonly PlanStep[],
  loadCollection: LoadCollection,
): Promise<void> {
  const paid = paidStages(declared);
  for (const { on } of steps
    .filter((step) => isStale(step))
    .flatMap(({ stage }) => paid.get(stage) ?? []))
    await refuseJudgeLayout(on, loadCollection);
}

// Each stale judge and judge-check stage that the selection runs or holds
// that would send no request. Its pairs are known from runs that are up to
// date, so the stale runs that it pools run first: through it, they are
// upstream of the selection too. A stage that runs can write grades that were
// paid before its process stopped, so the selection then runs once more, with
// no event for a stage that is still up to date. Nothing runs after a pass with
// a failure: a system that failed would be asked again, and paid again.
async function judgeWhatSendsNothing(
  { outDir }: ResolvedConfig,
  declared: Declared,
  {
    built,
    selection,
    loadCollection,
    signal,
    engine,
    emit,
  }: Reproducing & {
    readonly built: BuiltPipeline;
    readonly selection: Selection;
    readonly loadCollection: LoadCollection;
  },
): Promise<void> {
  const { pipeline } = built;
  const { steps } = await pipeline.plan(selection);
  const stale = await Array.fromAsync(
    staleJudgeStages(declared, steps, pipeline),
  );
  const [firstRun, ...runs] = new Set(
    stale
      .filter(({ runsUpToDate }) => !runsUpToDate)
      .flatMap(({ pooledRuns }) => pooledRuns),
  );
  if (
    firstRun !== undefined &&
    !(await engine.runPass(
      built,
      { targets: [firstRun, ...runs], signal },
      emit,
    ))
  )
    return;
  const free: string[] = [];
  for (const { stage, name } of stale)
    if (
      (await pendingRequests(
        stage,
        CollectionJudgePaths.from(outDir, stage.on),
        loadCollection,
        emit,
      )) === 0
    )
      free.push(name);
  const [first, ...rest] = free;
  if (first === undefined) return;
  const judged = await engine.runPass(
    built,
    { targets: [first, ...rest], signal },
    emit,
  );
  if (!judged) return;
  await engine.runPass(built, { ...selection, signal }, (event) => {
    if (event.type !== 'skip') emit(event);
  });
}

// Each judge and judge-check stage, by its name.
function paidStages(declared: Declared): Map<string, JudgeStage> {
  const ran = splitRuns(declared);
  return new Map(
    [
      ...groupCollectionJudges(ran).map((each) => grading(each)),
      ...groupCheckedJudges(ran, declared.checks).map((each) => checking(each)),
    ].map((stage) => [judgeStageName(stage), stage]),
  );
}

async function loadAll({
  srcDir,
}: ResolvedConfig): Promise<
  Omit<Declared, 'confirmed'> & { readonly failed: AggregateError | undefined }
> {
  // One loader for the root, so the evaluation of a comparison or a decision is
  // the object that evaluations holds.
  const evaluationLoader = new EvaluationLoader({ srcDir });
  const evaluations = await loadEach(evaluationLoader);
  const loadedDecisions = await loadEach(
    new DecisionLoader({ evaluations: evaluationLoader }),
  );
  const loadedComparisons = await loadEach(
    new ComparisonLoader({ evaluations: evaluationLoader }),
  );
  const loadedChecks = await loadEach(new CheckLoader({ srcDir }));
  const everyHeldOut = await findHeldOut(loadedDecisions.loaded, [
    ...evaluations.loaded.map(
      ({ collection, evaluation }) =>
        new DeclaredCollection(collection, evaluation.collection),
    ),
    ...loadedChecks.loaded.flatMap(({ parts }) =>
      parts.map(
        ({ collection, graded }) => new DeclaredCollection(collection, graded),
      ),
    ),
  ]);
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
  const checks = heldOutApart(loadedChecks, ({ parts }) =>
    parts.flatMap(({ graded, split }, at) =>
      heldOut
        .by(graded, split)
        .map(
          (holder) =>
            `parts.${at}.split: ${split} is held out by decision ${holder.name}, ${holder.file}: a judge is checked on a split that no decision holds out`,
        ),
    ),
  );
  const parts = [
    ['evaluations', evaluations],
    ['comparisons', comparisons],
    ['decisions', decisions],
    ['checks', checks],
  ] as const;
  const counts = parts.flatMap(([noun, { failed, names }]) =>
    failed.length > 0 ? [`${failed.length} of ${names} ${noun}`] : [],
  );
  return {
    evaluations: evaluations.loaded,
    comparisons: comparisons.loaded,
    decisions: decisions.loaded,
    checks: checks.loaded,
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

// A held-out split is no evaluation's, no comparison's and no check's: each
// declaration that reads one fails with a DeclarationError of its file that
// names the decision.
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

export type { Root };
