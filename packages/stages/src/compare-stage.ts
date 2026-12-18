import { mkdir, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import {
  type AllPairsDesign,
  JsonVerdicts,
  type ManyToOneDesign,
  compareRuns,
} from '@zukhruf/evals/ranking';
import { HtmlRenderer } from '@zukhruf/evals/report';

import {
  type Comparison,
  type LoadCollection,
  operandLabel,
} from '@capricious/declarations';
import type {
  LoadedComparison,
  ResolvedConfig,
} from '@capricious/declarations/loaders';
import { ReportPage } from '@capricious/report';

import type { Emit, StagesEvent } from './events.ts';
import { readScores, readVerdicts, shown } from './files.ts';
import {
  type Operand,
  type RecordedOperand,
  resolveOperands,
} from './operands.ts';
import { ComparisonPaths, DiffPaths, posixPath } from './paths.ts';
import { coverageDepth, unjudgedCoverage } from './score-stage.ts';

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
