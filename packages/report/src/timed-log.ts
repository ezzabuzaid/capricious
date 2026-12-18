import { type Call, type Calls, RunLog, type Weighted } from '@zukhruf/evals';
import {
  type Run,
  RunScorecards,
  type RunScores,
  type ScoredDocument,
} from '@zukhruf/evals/ranking';

import type { Segment as RunSegment, RunSpeed } from '@capricious/run';

import type { ResumedSpeed } from './resumed.ts';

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

// The log is named by the scores' run, the name its verdicts give it, so a
// log the page cannot find by its verdicts cannot be built. A speed record
// that lacks a query the scores hold is of another run (ADR 0003).
export function timedLog(
  scores: RunScores,
  run: Run,
  speed: RunSpeed,
  createdAt: Date,
): TimedLog<readonly ScoredDocument[], Weighted> {
  return new RunLog(
    {
      id: scores.run,
      label: scores.run,
      createdAt,
      ...reportedSpeed(speed),
    },
    new RunScorecards(scores).samples(run).map((sample) => {
      const missing = (what: string) =>
        new RangeError(
          `the speed record of ${scores.run} holds no ${what} of query ${sample.test}, which its scores hold: the record is of another run`,
        );
      const latencyMs = speed.latencyMs[sample.test];
      if (latencyMs === undefined) throw missing('time');
      const calls = speed.calls[sample.test];
      if (calls === undefined) throw missing('model calls');
      return {
        ...sample,
        call: { replayed: false, latencyMs } as const,
        calls,
      };
    }),
  );
}

// The speed of a run as the report shows it: the calls in flight at once are
// @zukhruf/evals' concurrency.
function reportedSpeed(record: RunSpeed): WholeSpeed | ResumedSpeed {
  if (record.kind === 'whole')
    return { kind: 'whole', build: record.build, wall: reportedWall(record) };
  const toSegment = (segment: RunSegment) => ({
    build: segment.build,
    wall: reportedWall(segment),
    answers: segment.queries,
  });
  const [first, second, ...more] = record.segments;
  return {
    kind: 'resumed',
    segments: [toSegment(first), toSegment(second), ...more.map(toSegment)],
  };
}

function reportedWall({
  wallMs,
  workers,
  concurrency,
}: Pick<RunSegment, 'wallMs' | 'workers' | 'concurrency'>) {
  return { ms: wallMs, concurrency: workers * concurrency };
}
