# Recipe: Render the report page of a comparison

**Use case.** Stage 5 says that the plain `unicode61` tokenizer is worse than porter on SciFact, in a few lines of a terminal. A reader then asks which queries it lost, by how much, and whether one query alone makes the difference. The report page answers these questions in one HTML file: the verdicts of each change with both runs' means and coverage, each query's score in both runs, the queries that moved most, the query whose removal moves each measure most, and the differences on each slice of the evaluation.

**What you need.** A comparison, many-to-one or all pairs, and the files of the stages before: the run file and the speed record of each of its systems (stage 2), their scores files (stage 4) and the comparison's verdicts file (stage 5). Then `timedLog` and `ReportPage` of `@capricious/report`, `SpeedRecord` of `@capricious/run`, `TrecRun` and `JsonVerdicts` of `@zukhruf/evals/ranking` and `HtmlRenderer` of `@zukhruf/evals/report`. The example is SciFact, this repo's example root (`apps/scifact`); its outputs and numbers below come from runs there, each with its date, while the bin was still named `retrieval-eval`.

## The steps

1. **Stage 5 writes the verdicts file**, `output/verdicts/porter-vs-unicode61.json` ([compare recipe](../../../stages/docs/recipes/compare-the-runs-of-a-comparison.md)), and `new JsonVerdicts().parse` reads it back.
2. **`timedLog` turns each system's scores, run and speed record into its run log** (`RunLog` of `@zukhruf/evals`, the input of its report sections), named by the scores' run: one sample for each query, from `RunScorecards` of `@zukhruf/evals/ranking`, its scorecard the query's measures, its answer the documents the run returned. The run's speed record, `output/runs/<collection>/<split>/<system>.json`, which `new SpeedRecord().parse` of `@capricious/run` reads, gives each sample its `call` (the ms of the query's retrieve) and its `calls` (the model calls of the query's retrieve, #8119) and the log its speed: for a whole run, `kind: 'whole'` with its `build` and its `wall` time at its concurrency; for a resumed run, `kind: 'resumed'` with the `build`, the `wall` time and the `answers` of each segment ([ADR 0003](../../../../docs/adr/0003-a-runs-speed-is-a-json-record-beside-its-trec-run-file.md), [ADR 0009](../../../../docs/adr/0009-a-run-resumes-from-a-journal-keyed-by-its-stage-fingerprint.md)).
3. **`ReportPage` composes the page** from the logs, the evaluation's measures (for the direction of each) and the verdicts file, whose verdicts it shows as they are, each run's coverage under them: the `Verdicts` of every change first, then the speed and the cost of every run (`Build`, `Latency`, `Cost` and `Throughput` of `@zukhruf/evals/report`, one row per run; `Build` and `Throughput` hold the whole runs, and `Resumed` of this package each segment of each resumed run), then the detail of each change's pair, and last a section for each slice of the evaluation, with the difference of each change and no test. `HtmlRenderer` writes it as one HTML file, `output/reports/<comparison>.html`.

## The program

`report` in `packages/stages/src/compare-stage.ts`, the work of the `report:<comparison>` stage, which the `capricious report <comparison>` command runs on `@zukhruf/incremental` (#7756). Its operands are the design's systems, each a system as it runs now, read from its run file and its speed record, or a past version `{ system, at }`, both read from git at that revision and named by its label `<system>@<at>` (#7762). The engine reads the files and names them in its errors; `timedLog` builds each log from the values:

```ts
export async function report(
  { evaluation }: LoadedComparison,
  paths: ComparisonPaths,
  operands: readonly RecordedOperand[],
  emit: Emit<StagesEvent>,
): Promise<void> {
  const { result, slices } = await readVerdicts(paths.verdicts);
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
    new ReportPage().page(logs, result, evaluation.evaluation.measures, slices),
  );
  await mkdir(dirname(paths.report), { recursive: true });
  await writeFile(paths.report, html);
  emit({ type: 'report-written', path: paths.report });
}
```

Each operand is a `RecordedOperand` of the comparison, now or a past version (`Now` or `RecordedPast` in `packages/stages/src/operands.ts`), and gives its run and its speed record; `SpeedFile` in `packages/stages/src/files.ts` holds the record with its file, so `timedLog`'s refusal names the file:

```ts
// A run's speed record, and the file that names it in an error.
export class SpeedFile {
  readonly #file: string;
  readonly #record: RunSpeed;

  private constructor(file: string, record: RunSpeed) {
    this.#file = file;
    this.#record = record;
  }

  static parse(file: string, text: string): SpeedFile {
    return new SpeedFile(
      file,
      fromFile(file, () => new SpeedRecord().parse(text), SyntaxError),
    );
  }

  // The log of the run that the record times, with its scores; timedLog
  // refuses a record that does not fit the run.
  log(
    scores: RunScores,
    run: Run,
    createdAt: Date,
  ): ReturnType<typeof timedLog> {
    return fromFile(
      this.#file,
      () => timedLog(scores, run, this.#record, createdAt),
      RangeError,
    );
  }
}
```

`timedLog` in `packages/report/src/timed-log.ts`:

```ts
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
      const latencyMs = speed.latencyMs[sample.test];
      if (latencyMs === undefined)
        throw new RangeError(
          `the speed record of ${scores.run} holds no time of query ${sample.test}, which its scores hold: the record is of another run`,
        );
      const calls = speed.calls[sample.test];
      if (calls === undefined)
        throw new RangeError(
          `the speed record of ${scores.run} holds no model calls of query ${sample.test}, which its scores hold: the record is of another run`,
        );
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
  const wall = ({
    wallMs,
    workers,
    concurrency,
  }: {
    readonly wallMs: number;
    readonly workers: number;
    readonly concurrency: number;
  }) => ({ ms: wallMs, concurrency: workers * concurrency });
  if (record.kind === 'whole')
    return { kind: 'whole', build: record.build, wall: wall(record) };
  const toSegment = (segment: RunSegment) => ({
    build: segment.build,
    wall: wall(segment),
    answers: segment.queries,
  });
  const [first, second, ...more] = record.segments;
  return {
    kind: 'resumed',
    segments: [toSegment(first), toSegment(second), ...more.map(toSegment)],
  };
}
```

Output of `capricious report pair`, run from the root of `packages/cli/src/testing/sliced-root.ts` with the slice `proven`, whose judge is a fake, after `compare pair` (2026-12-27); its page ends with the section `Slice proven: 1 of 4 queries, 3 of 16 judged pairs, no test`:

```text
run:tiny@dev/first: up to date
run:tiny@dev/second: up to date
score:tiny-eval@dev: up to date
compare:pair: up to date
report:pair: running
output/reports/pair.html
report:pair: done
```

Output of `npx capricious report porter-vs-unicode61`, run from the root after the compare stage, so each path is under it (2026-12-12, `retrieval-eval` 0.1.0, `@zukhruf/evals` 0.8.477, on the filled qrels, which hold DeepSeek V4.1 Flash's grades since its judging `13d98323`, `d31b9ca`):

```text
run:scifact/sqlite-bm25: up to date
run:scifact/sqlite-bm25-unicode61: up to date
score:scifact-bm25: up to date
compare:porter-vs-unicode61: up to date
report:porter-vs-unicode61: running
output/reports/porter-vs-unicode61.html
report:porter-vs-unicode61: done
```

Since 2026-12-15 ([ADR 0006](../../../../docs/adr/0006-a-collection-declares-its-splits.md)) the same stages are named `run:<collection>@<split>/<system>` and `score:<evaluation>@<split>`, and their files sit under `<split>/` folders.

The page, `sqlite-bm25-unicode61 against sqlite-bm25`, has four sections. The claim at the top of each (a "test" is a query; 2026-12-12, `@zukhruf/evals` 0.8.477):

```text
sqlite-bm25-unicode61 is worse than sqlite-bm25 beyond chance on nDCG@10: -0.030 [-0.050, -0.012]; the other 2 scores are not beyond chance: the primary score is worse
sqlite-bm25-unicode61 scores higher than sqlite-bm25 on nDCG@10 on 42 of 300 tests, lower on 57 and the same on 201
99 of 300 tests moved on nDCG@10, 42 better and 57 worse; 300 moved most, from 1.000 to 0.000
Leaving out 300 (0.3% of the whole) moves the difference of sqlite-bm25-unicode61 over sqlite-bm25 on nDCG@10 most, from -0.030 to -0.027
```

The speed sections of a scratch root over the same SciFact test split and the same two system files, at concurrency 1, with the tags removed (2026-12-13, the bin of this repository's sources, `@zukhruf/evals` 0.8.499):

```text
build: All 2 runs built, in 135 ms to 137 ms
run build
sqlite-bm25-unicode61 137 ms
sqlite-bm25 135 ms

latency: An answer took 7.03 ms to 8.02 ms at the median and 14 ms to 46.3 ms at the 99th percentile across all 2 runs
run answers new calls latency p50 latency p95 latency p99
sqlite-bm25-unicode61 300 300 7.03 ms 11.6 ms 14 ms
sqlite-bm25 300 300 8.02 ms 30.2 ms 46.3 ms

throughput: sqlite-bm25-unicode61 gave the most answers per second, 137.2, and sqlite-bm25 the fewest, 88.2
run answers concurrency wall time answers/s
sqlite-bm25-unicode61 300 1 2.19 s 137.2
sqlite-bm25 300 1 3.40 s 88.2
```

A run with no speed record is refused before the page: `<file> does not exist`, or `the revision <at> has no <path>` for a past version, with the command that writes it, `capricious run <evaluation>`.

No single query makes the difference: without query 300, nDCG@10 still drops by 0.027. The verdicts section holds two tables: the verdict of each measure with both runs' means, then each run's coverage, its `Unjudged@10` (trec_eval's `unj`), the share of its top 10 that no one graded. Its text, with the tags removed:

```text
score baseline change difference p adjusted p verdict
nDCG@10 0.738 0.708 -0.030 [-0.050, -0.012] 0.002 0.002 ✗ worse (bad)
MRR 0.734 0.701 -0.034 [-0.057, -0.012] 0.003 1.000 no difference
R@100 0.934 0.899 -0.035 [-0.059, -0.014] 0.002 1.000 no difference
run unjudged@10
sqlite-bm25 0.000
sqlite-bm25-unicode61 0.000
```

Since 2026-12-15 each measure names itself ([ADR 0002](../../../../docs/adr/0002-a-declared-evaluation-is-evaluations-and-comparisons-run-by-a-runner-that-only-orders-public-pieces.md)): the row `MRR` is `RR`, and the coverage column is `Unjudged@10`, the name of `new Unjudged({ k: 10 })`.

Since @zukhruf/evals 0.8.538 (capricious #8188, evals ADR 0019), the verdict table labels the bracket above as the marginal interval (`difference, marginal interval`) and adds a `simultaneous interval` column after the adjusted p: the interval that agrees with the family's corrected verdict.

The coverage changes no verdict and adds no warning: the scores count a hole as not relevant, and a high value tells the reader that a verdict rests on holes, which `capricious judge` fills. The page holds no date: a log's `createdAt` is rendered only by `Trend`, which the page does not use, so two renders of the same files are byte-identical.

## The API

```ts
// The log of the run that its scores are of, named by the scores' run, with
// each query's time and model calls and the run's speed from its speed record.
function timedLog(
  scores: RunScores,
  run: Run,
  speed: RunSpeed,
  createdAt: Date,
): TimedLog<readonly ScoredDocument[], Weighted>;
class ReportPage {
  // The logs of the design's systems, each found by its info.id (the
  // system's key), a verdicts file of either design (ComparisonResult of
  // @zukhruf/evals/ranking), and the evaluation's measures (Score of
  // @zukhruf/evals: a Measure of @zukhruf/evals/ranking is one), each found
  // by its name and read for its direction. The slices are the comparison's
  // differences on parts of the split, none when left out.
  page<Answer, C extends Weighted>(
    logs: readonly TimedLog<Answer, C>[],
    result: ComparisonResult,
    measures: readonly Score[],
    slices?: readonly ReportedSlice[],
  ): Page;
}
// A run's log with its speed and cost: each sample's call and model calls,
// and the build and the wall time of the run at its concurrency, or of each
// segment of a resumed run (@zukhruf/evals ADRs 0016, 0017, 0018; capricious
// ADR 0009).
type TimedLog<Answer, C extends Weighted> = RunLog<
  Answer,
  C,
  Calls<Call>,
  WholeSpeed | ResumedSpeed
>;
type WholeSpeed = {
  readonly kind: 'whole';
  readonly build: Call;
  readonly wall: { readonly ms: number; readonly concurrency: number };
};
type ResumedSpeed = {
  readonly kind: 'resumed';
  readonly segments: readonly [Segment, Segment, ...Segment[]];
};
type Segment = {
  readonly build: Call;
  readonly wall: { readonly ms: number; readonly concurrency: number };
  readonly answers: number;
};
// Page and HtmlRenderer: @zukhruf/evals/report. new HtmlRenderer().render(page) gives the HTML.
```

| Part         | What happens underneath                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a sample     | one query of `new RunScorecards(scores).samples(run)`: epoch 0, its case `{ weight: 1 }` (trec_eval weighs each query the same), each measure a `Ratio(value, 1)`, so a measure's ratio of sums is its mean over the queries, as stage 5's `compareRuns` builds its experiments; its answer the run's ranking of the query, which no section of the page reads; a run whose name is not the scores' run is refused; its call is the query's retrieve, `{ replayed: false, latencyMs }`, and its `calls` the model calls that retrieve made (`ModelCall[]`, from the speed record's `calls`), so the sample is `@zukhruf/evals`' core `Sample` with `Calls<Call>`                                                                                                                                                                                                                                                                                                                                                                                    |
| coverage     | under the table of each `Verdicts` and `AllPairs` section, a table of `run` and `Unjudged@<k>` for each of its runs, to 3 decimals, from the verdicts file's `coverage`; a run with no coverage is refused                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| the sections | `Verdicts` of each change, in the order of the changes; then `Build`, `Latency` (p50, p95 and p99 of the retrieves), `Cost` (the model calls of the run's queries, their tokens and their price; a call of unknown price shows as such, never as zero) and `Throughput` (queries per second over the wall time, at the run's workers times its concurrency, the calls in flight across all workers), one row per run, the baseline first; `Build` and `Throughput` hold the whole runs only, and when a run resumed after a failure, `Resumed` follows `Throughput` with one row for each segment of each resumed run: its build, its answers, its concurrency and its wall time (capricious ADR 0009); then for each change, `TestScores` and `TestsMoved` on the primary measure and `Influence` on every measure, the primary first, each in the direction of the measure of its name (`higherIsBetter`), so a drop of `Unjudged@10` counts as a better test. `Verdicts` already shows each run's mean, so the page has no `Summary` of each run |
| two changes  | a page of two or more changes repeats a section; `HtmlRenderer` of `@zukhruf/evals` 0.8.425 gives the second `id="verdicts-1"`, as pandoc numbers a repeated heading (#7794)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| all-pairs    | one `AllPairs` section of `@zukhruf/evals/report` (0.8.425, #7795) for each measure's family, in the order of the design's measures, over the logs in the order of the design's systems: each run's mean and the runs it is better than, and each pair's difference with its marginal interval, p, Holm-adjusted p and simultaneous interval (evals ADR 0019, since 0.8.538); then `Build`, `Latency`, `Cost` and `Throughput` in the same order. The page is `Every pair of <runs>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| the slices   | after the sections of either design, one `SliceSection` (`packages/report/src/slice-section.ts`) for each slice of the verdicts file: its claim gives the scored queries and the judged pairs that the slice holds, its table the `change`, `against`, `measure` and `difference` of each change, with no test; a slice with no score has a note with the reason in place of the table                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
