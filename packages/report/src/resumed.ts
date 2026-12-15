import {
  type Call,
  type RunLog,
  type Section,
  Table,
  type Weighted,
  count,
} from '@zukhruf/evals';

// One process of a resumed run: the build of its system, the wall time of the
// queries it answered at its concurrency, and how many it answered.
export type Segment = {
  readonly build: Call;
  readonly wall: { readonly ms: number; readonly concurrency: number };
  readonly answers: number;
};

// A run that a rerun resumed after a failure, in two segments or more
// (capricious ADR 0009).
export type ResumedSpeed = {
  readonly kind: 'resumed';
  readonly segments: readonly [Segment, Segment, ...Segment[]];
};

// Copied from duration of @zukhruf/evals' report/data-tables.ts, which the
// package does not export (docs/copied-code.md).
const duration = (ms: number): string =>
  ms < 1000 ? `${Number(ms.toPrecision(3))} ms` : `${(ms / 1000).toFixed(2)} s`;

// The build and the wall time of each segment of each resumed run, one row per
// segment. Each segment built its system and answered a share of the queries,
// so its times are of that share: Build and Throughput, which hold one build
// and one wall time per run, show the whole runs only. A run shows by its
// label, in the order the caller gives.
export class Resumed<Answer, C extends Weighted> implements Section {
  readonly id = 'resumed';
  readonly claim: string;
  readonly primitives: readonly Table[];

  constructor(
    logs: readonly [
      RunLog<Answer, C, unknown, ResumedSpeed>,
      ...RunLog<Answer, C, unknown, ResumedSpeed>[],
    ],
  ) {
    const runs = logs.map(
      ({ info: { label, segments } }) =>
        `${label} in ${count(segments.length)} segments`,
    );
    const [{ info }] = logs;
    this.claim =
      logs.length === 1
        ? `${info.label} was resumed in ${count(info.segments.length)} segments`
        : `${count(logs.length)} runs were resumed: ${runs.join(', ')}`;
    this.primitives = [
      new Table(
        ['run', 'segment', 'build', 'answers', 'concurrency', 'wall time'],
        logs.flatMap(({ info: { label, segments } }) =>
          segments.map(({ build, wall, answers }, at) =>
            [
              label,
              `${count(at + 1)} of ${count(segments.length)}`,
              build.replayed ? 'reused' : duration(build.latencyMs),
              count(answers),
              count(wall.concurrency),
              duration(wall.ms),
            ].map((text) => ({ text, tone: 'neutral' as const })),
          ),
        ),
      ),
    ];
  }
}
