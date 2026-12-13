import { RunPair, Table } from '@zukhruf/evals';
import type { RunLog, Section, Weighted } from '@zukhruf/evals';
import type {
  AllPairsResult,
  ComparisonResult,
  Coverage,
  ManyToOneResult,
} from '@zukhruf/evals/ranking';
import {
  AllPairs,
  Influence,
  Page,
  type Score,
  TestScores,
  TestsMoved,
  Verdicts,
} from '@zukhruf/evals/report';

type Measures = Readonly<Record<string, { readonly higherIsBetter: boolean }>>;

export class ReportPage {
  page<Answer, C extends Weighted>(
    logs: readonly RunLog<Answer, C>[],
    result: ComparisonResult,
    measures: Measures,
  ): Page {
    const logOf = (system: string): RunLog<Answer, C> => {
      const found = logs.find(({ info }) => info.id === system);
      if (found === undefined)
        throw new TypeError(
          `The page of ${result.comparison} shows ${system}, and no log is of it; logs of: ${logs.map(({ info }) => info.id).join(', ')}`,
        );
      return found;
    };
    return 'verdicts' in result
      ? manyToOne(result, logOf, measures)
      : allPairs(result, logOf);
  }
}

function manyToOne<Answer, C extends Weighted>(
  result: ManyToOneResult,
  logOf: (system: string) => RunLog<Answer, C>,
  measures: Measures,
): Page {
  const { design } = result;
  const score = (name: string): Score => {
    const measure = measures[name];
    if (measure === undefined)
      throw new TypeError(
        `The page of ${result.comparison} shows ${name}, and no measure is of it; measures: ${Object.keys(measures).join(', ')}`,
      );
    return { name, higherIsBetter: measure.higherIsBetter };
  };
  const primary = score(design.primary);
  const scores = [primary, ...design.secondaries.map(score)];
  const baseline = logOf(design.baseline);
  const pairs = result.verdicts.map((verdicts) => ({
    verdicts,
    pair: new RunPair(baseline, logOf(verdicts.change)),
  }));
  const changes = pairs.map(({ pair }) => pair.change.info.label);
  return new Page(`${changes.join(', ')} against ${baseline.info.label}`, [
    ...pairs.map(({ pair, verdicts }) =>
      covered(new Verdicts(pair, { verdicts }), result, [
        pair.baseline,
        pair.change,
      ]),
    ),
    ...pairs.flatMap(({ pair }) => [
      new TestScores(pair, { score: primary.name }),
      new TestsMoved(pair, { scores: [primary], widest: 20 }),
      new Influence(pair, { scores, slices: [] }),
    ]),
  ]);
}

// AllPairs needs the runs in the order AllPairsVerdicts compared them.
function allPairs<Answer, C extends Weighted>(
  result: AllPairsResult,
  logOf: (system: string) => RunLog<Answer, C>,
): Page {
  const [first, second, ...rest] = result.design.systems;
  const runs = [logOf(first), logOf(second), ...rest.map(logOf)] as const;
  return new Page(
    `Every pair of ${runs.map(({ info }) => info.label).join(', ')}`,
    result.families.map(({ pairs }) =>
      covered(new AllPairs(runs, { verdicts: pairs }), result, runs),
    ),
  );
}

// A verdict section with each of its runs' unjudged@k in a table under its
// own, as trec_eval prints unj beside the measures and Anserini's tables put
// J@10 beside nDCG@10. It changes no verdict.
function covered<Answer, C extends Weighted>(
  section: Section,
  {
    comparison,
    coverage,
  }: { readonly comparison: string; readonly coverage: Coverage },
  runs: readonly RunLog<Answer, C>[],
): Section {
  const rows = runs.map(({ info }) => {
    const unjudged = coverage.unjudged[info.id];
    if (unjudged === undefined)
      throw new TypeError(
        `The page of ${comparison} shows ${info.id}, and no coverage is of it; coverage of: ${Object.keys(coverage.unjudged).join(', ')}`,
      );
    return [
      { text: info.label, tone: 'neutral' },
      { text: unjudged.toFixed(3), tone: 'neutral' },
    ] as const;
  });
  return {
    id: section.id,
    claim: section.claim,
    primitives: [
      ...section.primitives,
      new Table(['run', `unjudged@${coverage.k}`], rows),
    ],
  };
}
