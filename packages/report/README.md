# @capricious/report

This package renders the report page of a comparison. `ReportPage` takes the run log of each compared system, the comparison's result and the direction of each measure, and gives a `Page` of `@zukhruf/evals/report`, made of that package's report parts: the verdicts with both runs' means and each run's coverage, each run's build time, latency at p50, p95 and p99 and queries per second (each segment's build and wall time for a run that resumed after a failure), each query's score in both runs, the queries that moved most, and the query whose removal moves each measure most. An all-pairs comparison gets one section for each measure, then the same speed sections.

The words in these documents have one meaning each. See the glossary in [GLOSSARY.md](../../GLOSSARY.md).

## Use it

```sh
npm install @capricious/report
```

`new ReportPage().page(logs, result, measures)` gives the page. `RunScorecards` of `@zukhruf/evals/ranking` builds the samples of each run log from a run file and a scores file, and the run's speed record gives each sample its `call` and its `calls` (the model calls of its retrieve) and the log its speed, a `WholeSpeed` or a `ResumedSpeed`, `JsonVerdicts` reads the comparison's result from its verdicts file, and `HtmlRenderer` of `@zukhruf/evals/report` writes the page as HTML. The recipe [Render a report page](./docs/recipes/render-a-report-page.md) gives the full program.

## Errors

| Error       | When                                                                                                                                                                                           |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TypeError` | The result names a system that has no run log in `logs`. It is a bug of the caller.                                                                                                            |
| `TypeError` | The design names a measure, primary or secondary, that is not in `measures`. It is a bug of the caller.                                                                                        |
| `TypeError` | The coverage has no entry for a run the page shows. `compareRuns` and `JsonVerdicts.parse` of `@zukhruf/evals` never give such a result, so only a result the caller builds itself reaches it. |

## API

```ts
export class ReportPage {
  // measures: the evaluation's measures (Score of @zukhruf/evals; a Measure
  // of @zukhruf/evals/ranking is one), each looked up by its name, which the
  // verdicts name, and read for its direction.
  page<Answer, C extends Weighted>(
    logs: readonly TimedLog<Answer, C>[],
    result: ComparisonResult,
    measures: readonly Score[],
  ): Page;
}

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
