# Recipe: Score the runs of an evaluation

**Use case.** An evaluation's systems have run, and you want each run's measures for each query and their mean, with trec_eval's `unj_10` beside them: the share of the top 10 that the qrels do not grade, which tells how far the other measures can be trusted. Each run's per-query scores go into a file in trec_eval's `-q` format, which `compare` and `report` read. When a judge adds grades to the qrels, you score again from the same run files: no system runs.

**What you need.** An evaluation declared in a root (`evaluations/<name>.ts`), its run files, and the `capricious` bin. The scoring itself is `RetrievalEvaluator` of `@capricious/collections` ([Score a run on a collection](../../../collections/README.md#score-a-run-on-a-collection)) and `TrecRes` of `@zukhruf/evals/ranking`; this recipe covers what the score stage adds: the filled qrels, the files and the coverage. The example is SciFact, this repo's example root (`apps/scifact`); its outputs and numbers below come from runs there, each with its date, while the bin was still named `retrieval-eval`.

## The steps

1. Run `npx capricious score <evaluation> --root <root>`. It runs the stale run stages, then the score stage.
2. Read each run's means in the `all` lines of `output/scores/<evaluation>/<split>/<system>.txt`, and its coverage in `output/scores/<evaluation>/<split>/unjudged/<system>.txt`.
3. When the stage warns that a run's top holds pairs that no one graded, run the judge ([recipe: Judge the pool](../../../assessor/docs/recipes/judge-the-pool.md)), then `score` again.

## The program

`score` of `packages/stages/src/score-stage.ts`, the work of the `score:<evaluation>@<split>` stage, with `EvaluatedRuns` of `packages/stages/src/evaluated-runs.ts`, which scores the runs and writes their files, and the function that makes the warnings. It scores the run file of each system of the evaluation against the filled qrels and writes each run's per-query scores as `output/scores/<evaluation>/<split>/<system>.txt`, and each run's coverage as `output/scores/<evaluation>/<split>/unjudged/<system>.txt`. The filled qrels are computed in memory, never written: the collection's qrels filled with every judgments file of `output/judgments/<collection>/<split>/<judge>/`, each judge grade put on the collection's grade scale (`HoleFilling` of `@capricious/assessor`, `filledCollection`). The human qrels are not scored: they leave about 91% of each run's top 10 ungraded (`docs/adr/0001-the-scifact-evaluation-runs-in-six-targets-and-the-judge-runs-by-hand.md`). The measures are the evaluation's, declared in `apps/scifact/src/evaluations/scifact-bm25.ts`:

```ts
  measures: [
    new NormalizedDcg({ k: 10 }),
    new ReciprocalRank(),
    new RankedRecall({ k: 100 }),
    new Unjudged({ k: 10 }),
  ],
```

Each measure names itself, as ir_measures prints it: `nDCG@10`, `RR`, `R@100` and `Unjudged@10`. That name keys its lines in the scores file.

`score` prints nothing. It gives each result to `emit` as an event, and the bin prints the event (`packages/cli/src/render.ts`).

```ts
// The runner's own coverage of a run, Unjudged@k (trec_eval's unj): the
// share of its top that no one graded. No evaluation declares it, and it is
// written to no scores file: the declared measures are the user's.
export function unjudgedCoverage(depth: number): Measure {
  return new Unjudged({ k: depth });
}

// The top that a run's coverage reads: of a judged evaluation, its pool's
// depth, the top that the judge grades; of one with no judge, the run's whole
// depth, which the collection's qrels alone grade (ADR 0011).
export function coverageDepth(evaluation: Evaluation<QueryType>): number {
  return evaluation.judge === undefined
    ? evaluation.depth
    : evaluation.pool.depth;
}

// The scores of runs on a split, or on a slice of it, under the evaluation's
// measures, and the coverage of each run. Score, a past operand, confirm and a
// smoke run all score with it.
export class EvaluatedRuns {
  readonly evaluated: readonly RunEvaluation[];
  readonly unjudged: readonly RunEvaluation[];
  readonly #coverage: Measure;

  // evaluate gives each run's scores under the measures that it is asked.
  constructor(
    evaluation: Evaluation<QueryType>,
    evaluate: (measures: readonly Measure[]) => readonly RunEvaluation[],
  ) {
    this.#coverage = unjudgedCoverage(coverageDepth(evaluation));
    this.evaluated = evaluate(evaluation.measures);
    this.unjudged = evaluate([this.#coverage]);
  }

  static from(
    evaluation: Evaluation<QueryType>,
    collection: TestCollection<QueryType>,
    runs: readonly Run[],
  ): EvaluatedRuns {
    return new EvaluatedRuns(evaluation, (measures) => {
      const evaluator = new RetrievalEvaluator(collection, measures);
      return runs.map((run) => evaluator.evaluate(run));
    });
  }

  // Each run's coverage goes in its own file, which compare puts beside the
  // verdicts.
  async write(files: RunScoreFiles, emit: Emit<StagesEvent>): Promise<void> {
    for (const scores of this.evaluated) {
      const path = files.scores(scores.run);
      await writeScores(path, scores);
      emit({ type: 'scores-written', path, measures: scores.scores.size });
    }
    for (const scores of this.unjudged) {
      const path = files.coverage(scores.run);
      await writeScores(path, scores);
      emit({ type: 'coverage-written', path, measure: this.#coverage.name });
    }
  }
}

export async function score(
  loaded: LoadedEvaluation,
  split: string,
  { outDir, paths }: { readonly outDir: string; readonly paths: Paths },
  loadCollection: LoadCollection,
  emit: Emit<StagesEvent>,
): Promise<void> {
  const collection = await filledCollection(
    loaded,
    split,
    outDir,
    loadCollection,
    emit,
  );
  const runs = await readRuns(Object.keys(loaded.evaluation.systems), paths);
  const names = runs.map((run) => run.name);
  const repeated = names.filter((run, index) => names.indexOf(run) !== index);
  if (repeated.length > 0)
    throw new TypeError(
      `Each run of a scoring has its own name, which names its scores file; repeated: ${[...new Set(repeated)].join(', ')}`,
    );
  const whole = EvaluatedRuns.from(loaded.evaluation, collection, runs);
  emit({ type: 'means', evaluations: [whole.evaluated] });
  await whole.write(paths, emit);
  unjudgedWarnings(whole.unjudged, scoredRemedy(loaded)).forEach(emit);
  // After the files of the whole split, which a slice that is refused leaves
  // written and shown.
  for (const slice of DeclaredSlice.each(loaded, split)) {
    const files = paths.slice(slice.name);
    const scores = await slice.score(collection, runs);
    await writeSliceScores(scores, names, files);
    await writeSliceSize(files.counts, scores);
    emit({ type: 'slice-scored', scores, folder: dirname(files.counts) });
  }
}

// A warning of each measure of a run's coverage above 0, not a refusal: the
// judge can fail a pair for good, and a hole of an evaluation with no judge
// counts as not relevant.
export function unjudgedWarnings(
  unjudged: readonly RunEvaluation[],
  remedy: Remedy,
): Warning[] {
  return unjudged.flatMap(({ run, meanScores }) =>
    [...meanScores]
      .filter(([, mean]) => mean > 0)
      .map(
        ([measure, mean]) =>
          ({ type: 'unjudged', run, measure, mean, remedy }) as const,
      ),
  );
}
```

A scores file is the text of `TrecRes` (`writeScores`, `packages/stages/src/files.ts`):

```ts
export async function writeScores(
  path: string,
  scores: RunScores,
): Promise<void> {
  try {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, new TrecRes().stringify(scores));
  } catch (error) {
    throw await new OutputPlace({
      path,
      kind: 'file',
      use: 'write',
      holds: 'scores',
    }).unwritten(error);
  }
}

export async function readScores(path: string): Promise<RunScores> {
  const text = await readText(path, 'scores');
  return fromFile(
    shown(path),
    () => new TrecRes().parse(text),
    RefusedDataError,
  );
}
```

Each slice that the evaluation declares is scored after the whole split, by the same class: `DeclaredSlice.score` of `packages/stages/src/declared-slice.ts` gives it the runs on the slice ([A part of the collection, scored apart](../../../../docs/recipes/declare-an-evaluation-in-folders.md#a-part-of-the-collection-scored-apart)).

Output of `capricious score tiny-eval`, run from the root of `packages/cli/src/testing/sliced-root.ts` with the slice `proven`, whose judge is a fake, after `judge tiny-eval` (2026-12-27):

```text
run:tiny@dev/first: up to date
run:tiny@dev/second: up to date
score:tiny-eval@dev: running
┌─────────┬─────────┬───────────┐
│ (index) │ nDCG@10 │ Success@1 │
├─────────┼─────────┼───────────┤
│ first   │ 0.7627  │ 0.5       │
│ second  │ 0.6577  │ 0.5       │
└─────────┴─────────┴───────────┘
output/scores/tiny-eval/dev/first.txt: 2 measures
output/scores/tiny-eval/dev/second.txt: 2 measures
output/scores/tiny-eval/dev/unjudged/first.txt: Unjudged@3
output/scores/tiny-eval/dev/unjudged/second.txt: Unjudged@3
proven: 1 of 4 queries, 3 of 16 judged pairs, 1 relevant; 1 proven query has no relevant pair in it; a null leaves 1 query and 1 document unknown
proven: no two systems can be told apart at 0.05 on 1 query: a two-sided sign-flip test gives no p below 1
┌─────────┬─────────┬───────────┬────────────┐
│ (index) │ nDCG@10 │ Success@1 │ Unjudged@3 │
├─────────┼─────────┼───────────┼────────────┤
│ first   │ 0.6309  │ 0         │ 0          │
│ second  │ 1       │ 1         │ 0          │
└─────────┴─────────┴───────────┴────────────┘
output/scores/tiny-eval/dev/slices/proven
score:tiny-eval@dev: done
```

Output of `capricious score scifact-bm25`, run from `apps/scifact` after `run scifact-bm25`, so each path is under it (2026-12-13, `retrieval-eval` 0.1.0, `@zukhruf/evals` 0.8.485, on DeepSeek V4.1 Flash's grades):

```text
run:scifact/sqlite-bm25: up to date
run:scifact/sqlite-bm25-unicode61: up to date
score:scifact-bm25: running
┌───────────────────────┬─────────┬────────┬────────┬─────────────┐
│ (index)               │ nDCG@10 │ MRR    │ R@100  │ unjudged@10 │
├───────────────────────┼─────────┼────────┼────────┼─────────────┤
│ sqlite-bm25           │ 0.7383  │ 0.7342 │ 0.9337 │ 0           │
│ sqlite-bm25-unicode61 │ 0.708   │ 0.7006 │ 0.8986 │ 0           │
└───────────────────────┴─────────┴────────┴────────┴─────────────┘
output/scores/scifact-bm25/sqlite-bm25.txt: 4 measures
output/scores/scifact-bm25/sqlite-bm25-unicode61.txt: 4 measures
output/scores/scifact-bm25/unjudged/sqlite-bm25.txt: unjudged@10
output/scores/scifact-bm25/unjudged/sqlite-bm25-unicode61.txt: unjudged@10
score:scifact-bm25: done
```

Since 2026-12-15 each measure names itself ([ADR 0002](../../../../docs/adr/0002-a-declared-evaluation-is-evaluations-and-comparisons-run-by-a-runner-that-only-orders-public-pieces.md)). `score` of the same runs and grades prints the same means under the new names (2026-12-15, into a scratch outDir):

```text
┌───────────────────────┬─────────┬────────┬────────┬─────────────┐
│ (index)               │ nDCG@10 │ RR     │ R@100  │ Unjudged@10 │
├───────────────────────┼─────────┼────────┼────────┼─────────────┤
│ sqlite-bm25           │ 0.7383  │ 0.7342 │ 0.9337 │ 0           │
│ sqlite-bm25-unicode61 │ 0.708   │ 0.7006 │ 0.8986 │ 0           │
└───────────────────────┴─────────┴────────┴────────┴─────────────┘
output/scores/scifact-bm25/test/sqlite-bm25.txt: 4 measures
output/scores/scifact-bm25/test/sqlite-bm25-unicode61.txt: 4 measures
output/scores/scifact-bm25/test/unjudged/sqlite-bm25.txt: Unjudged@10
output/scores/scifact-bm25/test/unjudged/sqlite-bm25-unicode61.txt: Unjudged@10
```

Since 2026-12-15 ([ADR 0006](../../../../docs/adr/0006-a-collection-declares-its-splits.md)) the same stages are named `run:<collection>@<split>/<system>` and `score:<evaluation>@<split>`, and their files sit under `<split>/` folders.

The means are the `all` lines of the scores files (2026-12-17, `9296827`, of the runs that Lucene BM25 reranks since `7be5978`, on the grades of DeepSeek's judgings `cd9ad259` and `4d9a9b56`):

```sh
awk '$2 == "all"' apps/scifact/output/scores/scifact-bm25/test/sqlite-bm25.txt apps/scifact/output/scores/scifact-bm25/test/sqlite-bm25-unicode61.txt
```

```text
runid	all	sqlite-bm25
nDCG@10	all	0.7286987945003874
RR	all	0.7179942643767088
R@100	all	0.9362777777777778
Unjudged@10	all	0
runid	all	sqlite-bm25-unicode61
nDCG@10	all	0.6980890204692262
RR	all	0.684074721796198
R@100	all	0.9017222222222222
Unjudged@10	all	0
```

On the filled qrels `Unjudged@10` is 0 for both runs, so the stage prints no stderr line: DeepSeek's judging `cd9ad259` graded all 3,664 holes of the pool (`6d15376`, 2026-12-16), and its judging `4d9a9b56` graded the 267 pairs that the Lucene BM25 rerank (`7be5978`) brought into the top 10s (`9296827`, 2026-12-17). On Haiku's grades it was 0.0047: 14 pairs of each run's top 10 were holes, pairs that Haiku refused to grade, again in judging `8ba84b30` (2026-12-11, `4bb0218`), and the stage printed on stderr, under the coverage's name before 2026-12-15:

```text
sqlite-bm25: unjudged@10 0.0047 > 0: the top holds pairs no one graded; run retrieval-eval judge scifact-bm25
sqlite-bm25-unicode61: unjudged@10 0.0047 > 0: the top holds pairs no one graded; run retrieval-eval judge scifact-bm25
```

On SciFact's human qrels (scored until 2026-12-10) it was 0.9123 and 0.9093, and nDCG@10 0.6573 and 0.6863: nDCG@10 and RR read most of the top 10 as not relevant only because no one graded it. `Unjudged@10` is a coverage check of the qrels, not a quality measure: the measure declares `higherIsBetter: false`, so a comparison that names it compares it with lower as better.

pytrec_eval 0.5.11 gives the same numbers for `sqlite-bm25` on the human qrels. Retrieval ADR 0018 reports 0.689 and 0.662 for these two forms because its probe removed repeated query words (80 of the 300 SciFact queries repeat a word); the shipped `OrMatch` keeps them, and with the words removed the same retriever gives 0.6885 and 0.6624 (#7612).

## What happens underneath

| Part         | What happens                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| the runs     | each system's run file, read with `new TrecRun().parse(text, { name })`, the system's key naming the run; no system runs. Each run has its own name, which names its scores file, so the stage refuses runs that repeat a name before it scores any                                                                                                                                                                                                                                                 |
| the scoring  | `new RetrievalEvaluator(collection, measures).evaluate(run)` of `@capricious/collections` on the filled collection, or on the collection's own qrels of an evaluation with no judge ([ADR 0011](../../../../docs/adr/0011-an-evaluation-of-complete-qrels-declares-no-judge.md)): each judged query in the order of the qrels, a query that a run lacks scores 0 (trec_eval's `-c`), and with `ignoreIdenticalIds` each query's own document leaves the run first, as BEIR's `ignore_identical_ids` |
| the files    | `new TrecRes().stringify(scores)`: `runid all <run>`, then each measure's `measure query value` lines, under the measure's own name, and its `all` line, each value a full double where trec_eval prints 4 decimals                                                                                                                                                                                                                                                                                 |
| the coverage | the stage's own `Unjudged@<pool depth>` (`new Unjudged({ k: pool.depth })`, `unjudgedCoverage`), or `Unjudged@<depth>` of an evaluation with no judge (`coverageDepth`), scored whether or not the evaluation declares it, into the coverage file; a past version's score stage writes `unjudged/<system>@<blob>.txt`. `compare` shows it beside the verdicts ([compare recipe](./compare-the-runs-of-a-comparison.md))                                                                             |
| the warning  | one stderr line for each run whose coverage mean is above 0, `<system>: Unjudged@<pool depth> <mean> > 0: the top holds pairs no one graded; run capricious judge <evaluation>`, or `…; they count as not relevant, as <evaluation> declares no judge` of an evaluation with no judge; the stage still writes the scores, since the judge can fail a pair for good                                                                                                                                  |
| a bad file   | `compare` and `report` read a scores file with `new TrecRes().parse`; a line it refuses fails the command with one line, `capricious: <file>: <problem>`, exit 1 (`readScores` wraps the refusal in a `FileContentError` through `fromFile`, `packages/stages/src/files.ts`)                                                                                                                                                                                                                        |

Significance is not part of scoring: `compare` compares the runs with `@zukhruf/evals`' `PairedComparison`.
