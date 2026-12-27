# Recipe: Compare the runs of a comparison

**Use case.** One system scores 0.6863 and another 0.6573: is the first better, or is the difference luck from which queries the collection holds? Two means side by side cannot say. A paired comparison answers it: a paired bootstrap of the queries gives the difference with its interval, and a paired permutation test, which swaps the two runs' scores of each query at random, gives p; the verdict is better, worse, or inconclusive. With more than one measure, or more than one change, the verdicts are one family, and each p is adjusted for the others.

**What you need.** A declared comparison (`comparisons/<name>.ts`, the `Comparison` type of `@capricious/cli`), the scores files and the coverage files of its systems from stage 4, and the `capricious` bin. The comparison itself is `compareRuns` and `JsonVerdicts` of `@zukhruf/evals/ranking` ([recipe: Compare runs from their per-query scores](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/evals/docs/recipes/compare-runs-from-their-scores.md)); this recipe covers what the compare stage adds: the operands, the coverage and the verdicts file. The example is SciFact, this repo's example root (`apps/scifact`); its outputs and numbers below come from runs there, each with its date, while the bin was still named `retrieval-eval`.

## The steps

1. **Stage 2 runs both systems** in one eval: `SqliteBM25Retriever` with `OrMatch` over an FTS5 index with the porter tokenizer (`sqlite-bm25`), and over one with the plain `unicode61` tokenizer (`sqlite-bm25-unicode61`): retrieval ADR 0018's two SciFact forms. The ADR gives 0.689 and 0.662 because its probe removed repeated query words; the shipped `OrMatch` keeps them and scores 0.6863 and 0.6573 (#7612).
2. **Stage 4 scores both** and writes each run's per-query scores as `new TrecRes().stringify(scores)` text into `output/scores/<evaluation>/<split>/<system>.txt`, in trec_eval's per-query format (`trec_eval -q`). It writes each run's coverage, its own `Unjudged@<pool depth>`, the same way into `output/scores/<evaluation>/<split>/unjudged/<system>.txt` ([recipe: Score the runs of an evaluation](./score-the-runs-of-an-evaluation.md)).
3. **The comparison is declared before the scores**, in `apps/scifact/src/comparisons/porter-vs-unicode61.ts`: porter is the baseline, unicode61 the one change, nDCG@10 the primary measure, RR and R@100 the secondary measures, each named as its measure names itself, 10,000 resamples with the seed 42.
4. **Stage 5 reads the scores files and the coverage files of the design's systems**, gives the family's verdicts with each run's coverage beside them and writes them as `new JsonVerdicts().stringify(result)`, with the slices of the evaluation when it declares any, into `output/verdicts/<comparison>.json`, the file that stage 6 reads ([report recipe](../../../report/docs/recipes/render-a-report-page.md)).

## The program

`compare` in `packages/stages/src/compare-stage.ts`, the work of the `compare:<comparison>` stage, which the `capricious compare <comparison>` command runs on `@zukhruf/incremental` (#7756). Its operands are the design's systems, each a system as it runs now or a past version `{ system, at }` (#7762) at a commit sha or a tag (#8777), and each operand's scores and coverage go by its label (`<system>` or `<system>@<at>`). `capricious diff <comparison> --at <revision>` calls the same function outside the pipeline, once for each system as it runs now against its run file at the revision, such as `HEAD` (`diffSystem` in `packages/stages/src/compare-stage.ts`). The coverage of each is the mean of its coverage file over the queries (#7865):

```ts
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
          // As the score stage's table gives it.
          return [operand.label, meanScore(queries)] as const;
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
  const slices = await Promise.all(
    (evaluation.evaluation.slices ?? []).map((slice) =>
      compareSlice(slice.name, paths.slice(slice.name), operands, result),
    ),
  );
  await mkdir(dirname(paths.verdicts), { recursive: true });
  await writeVerdicts(paths.verdicts, { result, slices });
  emit({ type: 'verdicts', result, slices, path: paths.verdicts });
}
```

`coverageDepth`, `unjudgedCoverage` and `meanScore` are of `packages/stages/src/evaluated-runs.ts`, which the score stage uses too. `compareSlice`, in the same file as `compare`, gives each change's difference of the means on one slice, with no test ([ADR 0022](../../../../docs/adr/0022-a-slice-of-a-collection-is-scored-beside-the-whole-and-decides-nothing.md)).

Output of `capricious compare pair`, run from the root of `packages/cli/src/testing/sliced-root.ts` with the slice `proven`, whose judge is a fake, after `score tiny-eval` (2026-12-27):

```text
run:tiny@dev/first: up to date
run:tiny@dev/second: up to date
score:tiny-eval@dev: up to date
compare:pair: running
second against first: gate closed, family of 1
  nDCG@10: inconclusive (primary), difference -0.1049, marginal interval [-0.4531, 0.3951], p 0.7500, adjusted p 0.7500, simultaneous interval [-0.453, +0.395] at 95%
    2 improved, 2 regressed, 0 tied of 4 queries
    nDCG@10: this test cannot give a p below 0.1250, above this hypothesis's local level 0.0500, so it cannot reject: it needs more queries, or more resamples when its p is drawn
  Success@1: inconclusive, difference 0.0000, marginal interval [-0.7500, 0.5063], p 1.0000, adjusted p 1.0000, simultaneous interval (−∞, ∞)
    1 improved, 1 regressed, 2 tied of 4 queries
  coverage Unjudged@3: second 0.0000, first 0.0000
proven: 1 of 4 queries, 3 of 16 judged pairs, 1 relevant; 1 proven query has no relevant pair in it; a null leaves 1 query and 1 document unknown
  second against first, no test: nDCG@10 difference 0.3691, Success@1 difference 1.0000
output/verdicts/pair.json
compare:pair: done
```

Output of `npx capricious compare porter-vs-unicode61` on the filled qrels, which hold DeepSeek V4.1 Flash's grades since its judging `13d98323` (`d31b9ca`), run from the root after the score stage, so each path is under it (2026-12-12, `retrieval-eval` 0.1.0, `@zukhruf/evals` 0.8.477, p from the paired permutation test; the seed 42 gives the same file on each run):

```text
run:scifact/sqlite-bm25: up to date
run:scifact/sqlite-bm25-unicode61: up to date
score:scifact-bm25: up to date
compare:porter-vs-unicode61: running
sqlite-bm25-unicode61 against sqlite-bm25: gate closed, family of 1
  nDCG@10: worse (primary), difference -0.0304 in [-0.0498, -0.0116], p 0.0016, adjusted p 0.0016
    42 improved, 57 regressed, 201 tied of 300 queries
  MRR: inconclusive, difference -0.0336 in [-0.0567, -0.0117], p 0.0034, adjusted p 1.0000
    30 improved, 51 regressed, 219 tied of 300 queries
  R@100: inconclusive, difference -0.0351 in [-0.0590, -0.0139], p 0.0024, adjusted p 1.0000
    2 improved, 16 regressed, 282 tied of 300 queries
  coverage unjudged@10: sqlite-bm25-unicode61 0.0000, sqlite-bm25 0.0000
output/verdicts/porter-vs-unicode61.json
compare:porter-vs-unicode61: done
```

Since 2026-12-15 each measure names itself ([ADR 0002](../../../../docs/adr/0002-a-declared-evaluation-is-evaluations-and-comparisons-run-by-a-runner-that-only-orders-public-pieces.md)): `MRR` is `RR`, and the coverage is `Unjudged@10`. Each verdict's bootstrap is seeded by its measure's name, so of the verdicts that the committed scores gave before the rename, only `RR`'s interval and p move. `compare` of today's scores prints (2026-12-15, `@zukhruf/evals` 0.8.547, into a scratch outDir, so the stage lines are left out):

```text
sqlite-bm25-unicode61 against sqlite-bm25: gate closed, family of 1
  nDCG@10: worse (primary), difference -0.0304, marginal interval [-0.0505, -0.0117], p 0.0028, adjusted p 0.0028, simultaneous interval (−∞, 0]
    42 improved, 57 regressed, 201 tied of 300 queries
  RR: inconclusive, difference -0.0336, marginal interval [-0.0567, -0.0115], p 0.0028, adjusted p 1.0000, simultaneous interval (−∞, ∞)
    30 improved, 51 regressed, 219 tied of 300 queries
  R@100: inconclusive, difference -0.0351, marginal interval [-0.0580, -0.0136], p 0.0016, adjusted p 1.0000, simultaneous interval (−∞, ∞)
    2 improved, 16 regressed, 282 tied of 300 queries
  coverage Unjudged@10: sqlite-bm25-unicode61 0.0000, sqlite-bm25 0.0000
output/verdicts/porter-vs-unicode61.json
```

Since 2026-12-15 ([ADR 0006](../../../../docs/adr/0006-a-collection-declares-its-splits.md)) the same stages are named `run:<collection>@<split>/<system>` and `score:<evaluation>@<split>`, and their files sit under `<split>/` folders.

Since 2026-12-15 (#8188, evals [ADR 0019](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/evals/docs/adr/0019-a-verdict-carries-a-simultaneous-interval-compatible-with-its-graph.md)) each tested line labels the interval above as the marginal interval and also prints the verdict's simultaneous interval after its adjusted p.

The plain tokenizer is worse on nDCG@10, the primary measure, beyond chance. RR and R@100 are inconclusive although their raw p is below 0.05: a primary measure observed worse closes the gate, and its secondary measures get no share of alpha, so their adjusted p is 1 (evals ADR 0013, rule (c)). Before 0.8.418, `PairedVerdicts` read them as worse (on Haiku's grades, with Holm p 0.0036); the raw verdict of each measure is the same in both versions, field for field.

The last line is each run's coverage: none of either run's top 10 is a pair that no one graded, because DeepSeek graded every hole of the pool. The verdicts move with the runs and the grades. On 2026-12-17 (`9296827`) Lucene BM25 reranks both runs (`7be5978`), and DeepSeek's grades are of two judgings: `cd9ad259`, which graded the 3,664 holes of the pool, and `4d9a9b56`, which graded the 267 pairs that the rerank brought into the top 10s. The coverage is still 0 for both runs, and the verdict is the same. This view of the verdicts file gives the coverage and each measure's result, difference, p and counts:

```sh
jq -c '.coverage, (.verdicts[] | .primary, .secondaries[] | {name: .verdict.name, result, difference: .verdict.difference, p: .verdict.p, improved: .verdict.improvements, regressed: .verdict.regressions, tied: .verdict.ties})' apps/scifact/output/verdicts/porter-vs-unicode61.json
```

```text
{"k":10,"unjudged":{"sqlite-bm25":0,"sqlite-bm25-unicode61":0}}
{"name":"nDCG@10","result":"worse","difference":{"low":-0.05061336588681118,"high":-0.013400093652824609,"observed":-0.030609774031161274},"p":0.0015998400159984002,"improved":38,"regressed":58,"tied":204}
{"name":"RR","result":"inconclusive","difference":{"low":-0.05754717184495606,"high":-0.013297775496644024,"observed":-0.033919542580510664},"p":0.0023997600239976003,"improved":32,"regressed":53,"tied":215}
{"name":"R@100","result":"inconclusive","difference":{"low":-0.059000000000000156,"high":-0.018333333333333313,"observed":-0.03455555555555556},"p":0.00039996000399960006,"improved":2,"regressed":16,"tied":282}
```

On Haiku's grades it was 0.0047 for both runs, 14 holes of each run's top 10 that the filled qrels scored as not relevant, and nDCG@10 was -0.0329 [-0.0518, -0.0141] with p 0.0008, the same verdict. The coverage changes no verdict. A high value means that the verdict rests on holes, and the remedy is `capricious judge <evaluation>`, as BEIR judged the holes of TREC-COVID again.

## The simultaneous interval

Output of the source bin before BCa (its marginal intervals are percentile cuts; since @zukhruf 0.8.661 they are BCa, evals ADR 0023), `node --conditions=@capricious/source packages/cli/src/cli.ts compare three-systems --root <scratch root>`, on a scratch root of 12 queries with one relevant document each and three free systems: `words` ranks it first, `reverse` last, and `near` first on every query but one. The design is many-to-one, with `words` the baseline, `reverse` and `near` the two changes of one family, nDCG@10 the primary measure and no secondary measure, 1,000 resamples with the seed 1 (2026-12-15, `@zukhruf/evals` 0.8.538; the score stage's lines are left out):

```text
compare:three-systems: running
reverse against words: gate closed, family of 2
  nDCG@10: worse (primary), difference -1.0000, marginal interval [-1.0000, -1.0000], p 0.0020, adjusted p 0.0040, simultaneous interval (−∞, 0]
    0 improved, 12 regressed, 0 tied of 12 queries
  coverage unjudged@2: reverse 1.0000, words 0.5000
near against words: gate closed, family of 2
  nDCG@10: inconclusive (primary), difference -0.0833, marginal interval [-0.2500, 0.0000], p 1.0000, adjusted p 1.0000, simultaneous interval [-0.250, 0.000] at 95%
    0 improved, 1 regressed, 11 tied of 12 queries
  coverage unjudged@2: near 0.5417, words 0.5000
output/verdicts/three-systems.json
compare:three-systems: done
```

Since 2026-12-15 the coverage lines read `coverage Unjudged@2`, the name of `new Unjudged({ k: 2 })`; the verdicts do not move.

`reverse` is worse after the family's adjustment, so its simultaneous interval is a half-line from 0 on the side of its observed difference, change − baseline: `(−∞, 0]`. `near` is inconclusive, and its simultaneous interval is two-sided at its local level: `reverse` was rejected, so the graph passed its alpha on to `near`, whose level is the family's whole 95%. A rejected verdict prints `[0, ∞)` when change − baseline is above 0 and `(−∞, 0]` when it is below, whatever the measure's direction, so a better verdict on a lower-is-better measure such as Unjudged@10 prints `(−∞, 0]`. A verdict with a local level of 0, such as a secondary measure behind a closed gate, prints `(−∞, ∞)`. The notation is the report page's: `verdictLines` of `packages/cli/src/render.ts` writes it with `simultaneousNotation` of `@zukhruf/evals`, which signs the bounds and gives them 3 decimals, where the rest of the line keeps the bin's 4.

A tested verdict whose smallest p (`smallestP`, the smallest p its permutation test could give on these queries at these resamples) is above its local level could never be rejected, so `compare` says so under it (`unreachable` in `render.ts`). The level is known for a verdict that is not rejected, as the `alpha` of its two-sided interval (since `@zukhruf/evals` 0.8.656, zukhruf #9202; before, 1 − its `level`); a rejected verdict reached its level, and a secondary measure behind a closed gate has a level of 0 that no resample count changes, so neither gets the line. The same root as an all-pairs design at 100 resamples prints it under each of its three pairs, whose Holm level is 0.05 / 3 (2026-12-15):

```text
nDCG@10: reverse against words: this test cannot give a p below 0.0198, above this hypothesis's local level 0.0167, so it cannot reject: it needs more queries, or more resamples when its p is drawn
```

At 119 resamples this pair is worse, with adjusted p 0.0500; at 118 it stays inconclusive, with adjusted p 0.0504 (probe of 2026-12-15, `@zukhruf/evals` 0.8.535). The line does not say which of the two would help: `@zukhruf/evals` gives the smallest p, not whether the test drew its sign patterns or enumerated every one, and when it enumerated them only more queries lower the smallest p.

## What happens underneath

| Part              | What happens                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| the operands      | each system of the design by its label, `<system>` or `<system>@<at>`: its scores and its coverage go by that label, and `labelled` puts the labels into the design that `compareRuns` reads, so a system and its past version are two runs                                                                                                                                                                                                                                                                                            |
| the measures      | the evaluation's measures, each by its own name and in its own direction (`higherIsBetter`; `Unjudged@10` is lower-is-better); `compareRuns` reads only the design's, refuses a design measure that no measure names, a list that names one measure twice, and a system whose scores lack a design measure                                                                                                                                                                                                                             |
| the queries       | every system must hold the first system's queries for each measure (a paired test); `compareRuns` refuses a query in one and not another, naming the measure and the query                                                                                                                                                                                                                                                                                                                                                             |
| the verdicts      | `compareRuns` of `@zukhruf/evals/ranking`: one `Experiment` of `RunScorecards` for each system (each query a test, each measure a `Ratio(value, 1)`) and one `PairedComparison` (the 95% BCa interval of the paired bootstrap of the difference, evals ADR 0023, and a paired permutation test's p), each measure in its own direction; many-to-one is one `ManyToOneVerdicts` call, all-pairs one `AllPairsVerdicts` call for each measure                                                                                            |
| the intervals     | each tested line prints the bootstrap interval as the marginal interval beside p, and the verdict's `simultaneous` interval from the same graph beside its adjusted p (`simultaneousNotation` of `@zukhruf/evals` in `verdictLines` of `packages/cli/src/render.ts`, #8188, evals ADR 0019), with one more line when its smallest p is above its local level: only the simultaneous one goes with the verdict                                                                                                                          |
| the test          | `compareRuns` reads `resamples` and `seed` from the declaration, and each verdict draws its `resamples` from its own generator of `@zukhruf/random`, seeded by the SHA-256 of `[seed, baseline, change, measure]`, so the same scores, design and test give the same verdicts and declaring another measure or system moves no other verdict                                                                                                                                                                                           |
| the coverage      | the mean `Unjudged@<pool depth>`, or `Unjudged@<depth>` of an evaluation with no judge, of each operand's coverage file, by its label; `compareRuns` keeps the design's systems, in the design's order, and refuses a system with no coverage. It is shown beside the verdicts and changes none of them                                                                                                                                                                                                                                |
| the verdicts file | `writeVerdicts` of `packages/stages/src/files.ts`: the JSON of `new JsonVerdicts().stringify(result)` with two spaces, `{ comparison, evaluation, design, test, coverage, verdicts }` or `{ …, families }`, and `slices` last when the evaluation declares one, with no time and no hash, so the same result gives the same bytes. `report` reads it with `new JsonVerdicts().parse`, which refuses another shape, the gate's rules included, with a `RefusedDataError` that names the JSON path; the stage's error names the file too |
