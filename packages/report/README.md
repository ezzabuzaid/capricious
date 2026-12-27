# @capricious/report

This package builds the run log of each compared system from its scores, its run and its speed record, and renders the report page of a comparison. `timedLog` gives a system's log. `ReportPage` takes the run log of each compared system, the comparison's result and the direction of each measure, and gives a `Page` of `@zukhruf/evals/report`, made of that package's report parts: the verdicts with both runs' means and each run's coverage, each run's build time, latency at p50, p95 and p99 and queries per second (each segment's build and wall time for a run that resumed after a failure), each query's score in both runs, the queries that moved most, and the query whose removal moves each measure most. An all-pairs comparison gets one section for each measure, then the same speed sections. The page of either ends with the differences on each slice of the evaluation, with no test.

The words in these documents have one meaning each. See the glossary in [GLOSSARY.md](../../GLOSSARY.md).

## Use it

```sh
npm install @capricious/report
```

`timedLog(scores, run, speed, createdAt)` builds each run log: the samples of the run that its scores are of (`RunScorecards` of `@zukhruf/evals/ranking`), each with its query's `call` and `calls` (the model calls of its retrieve) from the run's speed record, which `SpeedRecord` of `@capricious/run` parses, and the log's speed, a `WholeSpeed` or a `ResumedSpeed`. The log's id and label are the scores' run, the name the verdicts give it. `new ReportPage().page(logs, result, measures, slices)` gives the page. `slices`, none when left out, are the differences on parts of the split: each is a section at the end, with its size and no test ([capricious ADR 0022](../../docs/adr/0022-a-slice-of-a-collection-is-scored-beside-the-whole-and-decides-nothing.md)). `JsonVerdicts` reads the comparison's result from its verdicts file, and `HtmlRenderer` of `@zukhruf/evals/report` writes the page as HTML. The recipe [Render a report page](./docs/recipes/render-a-report-page.md) gives the full program.

## Errors

| Error        | When                                                                                                                                                                                                                                                                                                                  |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TypeError`  | The result, or a slice, names a system that has no run log in `logs`. It is a bug of the caller.                                                                                                                                                                                                                      |
| `TypeError`  | The design names a measure, primary or secondary, that is not in `measures`. It is a bug of the caller.                                                                                                                                                                                                               |
| `TypeError`  | The coverage has no entry for a run the page shows. `compareRuns` and `JsonVerdicts.parse` of `@zukhruf/evals` never give such a result, so only a result the caller builds itself reaches it.                                                                                                                        |
| `RangeError` | `timedLog`: the speed record holds no time, or no model calls, of a query that the scores hold, so the record is of another run: `the speed record of <run> holds no time of query <query>, which its scores hold: the record is of another run`. The message names no file; the caller that read the record adds it. |
| `TypeError`  | `timedLog`: the run's name is not the scores' run (`RunScorecards` of `@zukhruf/evals/ranking`). It is a bug of the caller.                                                                                                                                                                                           |

## API

```ts
// The log of the run that its scores are of, named by the scores' run, with
// each query's time and model calls and the run's speed from its speed
// record (capricious ADRs 0003, 0009): a whole run's concurrency, and each
// segment's, is its workers times the concurrency of each, and a segment's
// answers are its queries. createdAt is the log's date, which the page does
// not show.
export function timedLog(
  scores: RunScores,
  run: Run,
  speed: RunSpeed,
  createdAt: Date,
): TimedLog<readonly ScoredDocument[], Weighted>;

export class ReportPage {
  // measures: the evaluation's measures (Score of @zukhruf/evals; a Measure
  // of @zukhruf/evals/ranking is one), each looked up by its name, which the
  // verdicts name, and read for its direction.
  page<Answer, C extends Weighted>(
    logs: readonly TimedLog<Answer, C>[],
    result: ComparisonResult,
    measures: readonly Score[],
    slices?: readonly ReportedSlice[],
  ): Page;
}

// A comparison on one slice of its split: how much of the split it holds, with
// the difference of the means of each change, or why it has no score. baseline
// and change are the ids of two of the logs.
export type ReportedSlice = { readonly name: string } & (
  | {
      readonly kind: 'scored';
      readonly counts: {
        readonly queries: { readonly scored: number; readonly of: number };
        readonly pairs: { readonly judged: number; readonly of: number };
      };
      readonly differences: readonly {
        readonly baseline: string;
        readonly change: string;
        readonly measure: string;
        readonly difference: number;
      }[];
    }
  | { readonly kind: 'unscored'; readonly reason: string }
);

// A run's log with its speed and cost: each sample's call (the ms of its
// retrieve) and calls (the model calls it made), and the build and the wall
// time of the run, or of each segment of a resumed run.
export type TimedLog<Answer, C extends Weighted> = RunLog<
  Answer,
  C,
  Calls<Call>,
  WholeSpeed | ResumedSpeed
>;

// A run of one process: its build and its wall time at its concurrency.
export type WholeSpeed = {
  readonly kind: 'whole';
  readonly build: Call;
  readonly wall: { readonly ms: number; readonly concurrency: number };
};

// A run that a rerun resumed after a failure, in two segments or more.
export type ResumedSpeed = {
  readonly kind: 'resumed';
  readonly segments: readonly [Segment, Segment, ...Segment[]];
};

// One process of a resumed run: its build, the wall time of the queries it
// answered at its concurrency, and how many it answered.
export type Segment = {
  readonly build: Call;
  readonly wall: { readonly ms: number; readonly concurrency: number };
  readonly answers: number;
};
```

A whole run shows in `Build` and `Throughput` of `@zukhruf/evals/report`, which hold one build and one wall time per run. A resumed run shows in `Resumed`, one row for each segment; `Latency` and `Cost` show both, from each query's own time and calls ([capricious ADR 0009](../../docs/adr/0009-a-run-resumes-from-a-journal-keyed-by-its-stage-fingerprint.md)).

## Documentation

- [Render a report page](./docs/recipes/render-a-report-page.md)
- [Copied code](./docs/copied-code.md)
