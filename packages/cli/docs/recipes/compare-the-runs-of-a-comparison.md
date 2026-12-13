# Recipe: Compare the runs of a comparison

**Use case.** One system scores 0.6863 and another 0.6573: is the first better, or is the difference luck from which queries the collection holds? Two means side by side cannot say. A paired comparison answers it: a paired bootstrap of the queries gives the difference with its interval, and a paired permutation test, which swaps the two runs' scores of each query at random, gives p; the verdict is better, worse, or inconclusive. With more than one measure, or more than one change, the verdicts are one family, and each p is adjusted for the others.

**What you need.** A declared comparison (`comparisons/<name>.ts`, the `Comparison` type of `@capricious/cli`), the scores files and the coverage files of its systems from stage 4, and the `capricious` bin. The comparison itself is `RunComparison` and `JsonVerdicts` of `@zukhruf/evals/ranking` ([recipe: Compare runs from their per-query scores](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/evals/docs/recipes/compare-runs-from-their-scores.md)); this recipe covers what the compare stage adds: the operands, the coverage and the verdicts file. The example is SciFact, a root of the retrieval-eval repo (`apps/scifact`) that uses these packages; its outputs and numbers below come from runs there, each with its date, while the bin was still named `retrieval-eval`.

## The steps

1. **Stage 2 runs both systems** in one eval: `SqliteBM25Retriever` with `OrMatch` over an FTS5 index with the porter tokenizer (`sqlite-bm25`), and over one with the plain `unicode61` tokenizer (`sqlite-bm25-unicode61`): retrieval ADR 0018's two SciFact forms. The ADR gives 0.689 and 0.662 because its probe removed repeated query words; the shipped `OrMatch` keeps them and scores 0.6863 and 0.6573 (#7612).
2. **Stage 4 scores both** and writes each run's per-query scores as `new TrecRes().stringify(scores)` text into `output/scores/<evaluation>/<system>.txt`, in trec_eval's per-query format (`trec_eval -q`). It writes each run's coverage, its own `unjudged@<pool depth>`, the same way into `output/scores/<evaluation>/coverage/<system>.txt` ([recipe: Score the runs of an evaluation](./score-the-runs-of-an-evaluation.md)).
3. **The comparison is declared before the scores**, in `apps/scifact/src/comparisons/porter-vs-unicode61.ts`: porter is the baseline, unicode61 the one change, nDCG@10 the primary measure, MRR and R@100 the secondary measures, 10,000 resamples with the seed 42.
4. **Stage 5 reads the scores files and the coverage files of the design's systems**, gives the family's verdicts with each run's coverage beside them and writes them as `new JsonVerdicts().stringify(result)` into `output/verdicts/<comparison>.json`, the file that stage 6 reads ([report recipe](../../../report/docs/recipes/render-a-report-page.md)).

## The program

`compare` in `packages/cli/src/stages.ts:1043-1098`, the work of the `compare:<comparison>` stage, which the `capricious compare <comparison>` command runs on `@zukhruf/incremental` (#7756). Its operands are the design's systems, each a system as it runs now or a past version `{ system, at }` (#7762), and each operand's scores and coverage go by its label (`<system>` or `<system>@<at>`). The coverage of each is the mean of its coverage file over the queries (#7865):

```ts
export async function compare(
  { name, comparison, evaluation }: LoadedComparison,
  paths: ComparisonPaths,
  operands: readonly Operand[],
): Promise<void> {
  const scores = await Promise.all(
    operands.map(async (operand) => ({
      ...(await readScores(scoresPathOf(paths, operand))),
      run: operand.label,
    })),
  );
  const k = evaluation.evaluation.pool.depth;
  const { measure } = coverageOf(k);
  const coverage = {
    k,
    unjudged: Object.fromEntries(
      await Promise.all(
        operands.map(async (operand) => {
          const path = coveragePathOf(paths, operand);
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
  const generator = defaultRng(comparison.test.seed);
  const result = new RunComparison({
    resamples: comparison.test.resamples,
    randomIndex: (n) => {
      const [index] = generator.integers(0, n, 1);
      if (index === undefined)
        throw new RangeError(`The generator gave no integer below ${n}`);
      return index;
    },
  }).compare(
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
  printVerdicts(result);
  console.log(shown(paths.verdicts));
}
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

The plain tokenizer is worse on nDCG@10, the primary measure, beyond chance. MRR and R@100 are inconclusive although their raw p is below 0.05: a primary measure observed worse closes the gate, and its secondary measures get no share of alpha, so their adjusted p is 1 (evals ADR 0013, rule (c)). Before 0.8.418, `PairedVerdicts` read them as worse (on Haiku's grades, with Holm p 0.0036); the raw verdict of each measure is the same in both versions, field for field.

The last line is each run's coverage: none of either run's top 10 is a pair that no one graded, because DeepSeek graded every hole of the pool. On Haiku's grades it was 0.0047 for both runs, 14 holes of each run's top 10 that the filled qrels scored as not relevant, and nDCG@10 was -0.0329 [-0.0518, -0.0141] with p 0.0008, the same verdict. The coverage changes no verdict. A high value means that the verdict rests on holes, and the remedy is `capricious judge <evaluation>`, as BEIR judged the holes of TREC-COVID again.

## What happens underneath

| Part              | What happens                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| the operands      | each system of the design by its label, `<system>` or `<system>@<at>`: its scores and its coverage go by that label, and `labelled` puts the labels into the design that `RunComparison` reads, so a system and its past version are two runs                                                                                                                                                                                |
| the measures      | the evaluation's measures, each in the direction of its `Scorer` (`higherIsBetter`; `unjudged@10` is lower-is-better); `RunComparison` reads only the design's, refuses a design measure with no such measure, and a system whose scores lack a design measure                                                                                                                                                               |
| the queries       | every system must hold the first system's queries for each measure (a paired test); `RunComparison` refuses a query in one and not another, naming the measure and the query                                                                                                                                                                                                                                                 |
| the verdicts      | `RunComparison` of `@zukhruf/evals/ranking`: one `Experiment` of `RunScorecards` for each system (each query a test, each measure a `Ratio(value, 1)`) and one `PairedComparison` (a paired bootstrap interval of the difference, 0.025 to 0.975, and a paired permutation test's p), each measure in its own direction; many-to-one is one `ManyToOneVerdicts` call, all-pairs one `AllPairsVerdicts` call for each measure |
| the test          | `resamples` draws from one generator of `@zukhruf/random` seeded with `seed`, so the same scores, design and test give the same verdicts                                                                                                                                                                                                                                                                                     |
| the coverage      | the mean `unjudged@<pool depth>` of each operand's coverage file, by its label; `RunComparison` keeps the design's systems, in the design's order, and refuses a system with no coverage. It is shown beside the verdicts and changes none of them                                                                                                                                                                           |
| the verdicts file | `new JsonVerdicts().stringify(result)`: JSON with two spaces, `{ comparison, evaluation, design, test, coverage, verdicts }` or `{ …, families }`, with no time and no hash, so the same result gives the same bytes. `report` reads it with `new JsonVerdicts().parse`, which refuses another shape, the gate's rules included, with a `SyntaxError` that names the JSON path; the stage's error names the file too         |
