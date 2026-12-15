import { RunPair, Table, byName } from '@zukhruf/evals';
import type {
  Call,
  Calls,
  Score as Measure,
  RunLog,
  Section,
  Weighted,
} from '@zukhruf/evals';
import {
  type AllPairsResult,
  type ComparisonResult,
  type Coverage,
  type ManyToOneResult,
  Unjudged,
} from '@zukhruf/evals/ranking';
import {
  AllPairs,
  Build,
  Cost,
  Influence,
  Latency,
  Page,
  type Score,
  TestScores,
  TestsMoved,
  Throughput,
  Verdicts,
} from '@zukhruf/evals/report';

import { Resumed, type ResumedSpeed } from './resumed.ts';

// The speed of a run of one process: its build and its wall time at its
// concurrency.
export type WholeSpeed = {
  readonly kind: 'whole';
  readonly build: Call;
  readonly wall: { readonly ms: number; readonly concurrency: number };
};

// A run's log with its speed and cost (@zukhruf/evals ADRs 0016, 0017,
// 0018): the time of each query's retrieve with the model calls it made, and
// the build and the wall time of the run, or of each segment of a resumed
// run (capricious ADR 0009).
export type TimedLog<Answer, C extends Weighted> = RunLog<
  Answer,
  C,
  Calls<Call>,
  WholeSpeed | ResumedSpeed
>;

export class ReportPage {
  page<Answer, C extends Weighted>(
    logs: readonly TimedLog<Answer, C>[],
    result: ComparisonResult,
    measures: readonly Measure[],
  ): Page {
    const systemLog = (system: string): TimedLog<Answer, C> => {
      const found = logs.find(({ info }) => info.id === system);
      if (found === undefined)
        throw new TypeError(
          `The page of ${result.comparison} shows ${system}, and no log is of it; logs of: ${logs.map(({ info }) => info.id).join(', ')}`,
        );
      return found;
    };
    return 'verdicts' in result
      ? manyToOne(result, systemLog, measures)
      : allPairs(result, systemLog);
  }
}

function manyToOne<Answer, C extends Weighted>(
  result: ManyToOneResult,
  systemLog: (system: string) => TimedLog<Answer, C>,
  measures: readonly Measure[],
): Page {
  const { design } = result;
  const named = byName(measures);
  const score = (name: string): Score => {
    const measure = named.get(name);
    if (measure === undefined)
      throw new TypeError(
        `The page of ${result.comparison} shows ${name}, and no measure is of it; measures: ${measures.map((each) => each.name).join(', ')}`,
      );
    return { name, higherIsBetter: measure.higherIsBetter };
  };
  const primary = score(design.primary);
  const scores = [primary, ...design.secondaries.map(score)];
  const baseline = systemLog(design.baseline);
  const pairs = result.verdicts.map((verdicts) => ({
    verdicts,
    pair: new RunPair(baseline, systemLog(verdicts.change)),
  }));
  const changes = pairs.map(({ pair }) => pair.change.info.label);
  return new Page(`${changes.join(', ')} against ${baseline.info.label}`, [
    ...pairs.map(({ pair, verdicts }) =>
      covered(new Verdicts(pair, { verdicts }), result, [
        pair.baseline,
        pair.change,
      ]),
    ),
    ...speed([baseline, ...pairs.map(({ pair }) => pair.change)]),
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
  systemLog: (system: string) => TimedLog<Answer, C>,
): Page {
  const [first, second, ...rest] = result.design.systems;
  const runs = [
    systemLog(first),
    systemLog(second),
    ...rest.map(systemLog),
  ] as const;
  return new Page(
    `Every pair of ${runs.map(({ info }) => info.label).join(', ')}`,
    [
      ...result.families.map(({ pairs }) =>
        covered(new AllPairs(runs, { verdicts: pairs }), result, runs),
      ),
      ...speed(runs),
    ],
  );
}

// The speed and the cost of the runs beside their verdicts, one row per run
// in the order of the page, as VectorDBBench and ann-benchmarks put the build
// time, the latency percentiles and the queries per second beside recall and
// nDCG, and LangSmith and Braintrust the tokens and cost of a run beside its
// latency. A resumed run has a build and a wall time for each segment, so
// Build and Throughput show the whole runs and Resumed each segment; each
// query's time and calls are its own in either.
function speed<Answer, C extends Weighted>(
  runs: readonly [TimedLog<Answer, C>, ...TimedLog<Answer, C>[]],
): Section[] {
  const [firstWhole, ...whole] = runs.filter(
    (log): log is RunLog<Answer, C, Calls<Call>, WholeSpeed> =>
      log.info.kind === 'whole',
  );
  const [firstResumed, ...resumed] = runs.filter(
    (log): log is RunLog<Answer, C, Calls<Call>, ResumedSpeed> =>
      log.info.kind === 'resumed',
  );
  return [
    ...(firstWhole === undefined ? [] : [new Build([firstWhole, ...whole])]),
    new Latency(runs),
    new Cost(runs),
    ...(firstWhole === undefined
      ? []
      : [new Throughput([firstWhole, ...whole])]),
    ...(firstResumed === undefined
      ? []
      : [new Resumed([firstResumed, ...resumed])]),
  ];
}

// A verdict section with each of its runs' Unjudged@k in a table under its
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
      new Table(['run', new Unjudged({ k: coverage.k }).name], rows),
    ],
  };
}
