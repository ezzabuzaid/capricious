# Recipe: Pool the runs to judge

**Use case.** SciFact's qrels judge 339 pairs for 300 queries, but two systems' top 10 documents hold 3,941 pairs, and only 277 of them have a grade. A document that no one judged counts as not relevant in nDCG@10, MRR and R@100, so a system that finds relevant documents the original judges never saw is scored down. Before a judge grades anything, the judge stages need the pairs to grade: TREC's depth-k pool of every run of the collection and the judge, with the judged pairs marked.

**What you need.** A root whose evaluations declare a collection, a judge and `pool: { depth }`, their run files, and the `capricious` bin. The pool itself is `DepthPool` and `Pool` of `@zukhruf/evals/ranking` ([recipe: Pool the pairs to judge](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/evals/docs/recipes/pool-the-pairs-to-judge.md)); this recipe covers which runs the judge stages pool, at which depth, and against which qrels. The example is SciFact, a root of the retrieval-eval repo (`apps/scifact`) that uses these packages; its outputs and numbers below come from runs there, each with its date, while the bin was still named `retrieval-eval`.

## The steps

1. Run `npx capricious plan --root <root>`. For each held judge stage it pools the runs as the stage would, and prints how many pairs it would send and what they would cost.
2. Run `npx capricious judge <evaluation> --root <root> --env-file <file>` to grade the pairs that no one graded, or `judge-check` to grade the pairs that people graded ([recipe: Judge the pool](../../../assessor/docs/recipes/judge-the-pool.md)). Both send paid calls.

## The program

`poolRuns` of `packages/cli/src/stages.ts:890-900`, the first step of the two manual stages of a collection and a judge. It pools the run file of each system of every evaluation that declares that collection and that judge, each system once, at the deepest pool depth among them (`pooledSystems` and `poolDepth`, `stages.ts:164-178`): a grade belongs to a (query, document) pair, and a pool of depth k keeps every measure at a cutoff of k or less exact (TREC DL 2019). SciFact has one such evaluation, so its pool is `pool: { depth: 10 }` of `apps/scifact/src/evaluations/scifact-bm25.ts` on its two systems. The function is private to its module, and it prints nothing:

```ts
async function poolRuns(
  collectionJudge: CollectionJudge,
  paths: CollectionJudgePaths,
  collection: TestCollection,
): Promise<Pool> {
  const runs = await readRuns(pooledSystems(collectionJudge), paths);
  return new DepthPool({ depth: poolDepth(collectionJudge) }).pool(
    collection,
    runs,
  );
}
```

`capricious judge scifact-bm25` pools against the filled qrels and grades `pool.select('to-grade')`, so a pair that a judge already graded is not sent again; `capricious judge-check scifact-bm25` pools against the collection's own qrels, the human ones, and grades `pool.select('graded')` (`readSending`, `stages.ts:856-888`). The stage's `judge` function then prints the pool's line, `<pairs> pairs: <judged> judged, <to grade> to grade` (`stages.ts:902-928`). `capricious plan` pools in the same way to estimate a held judge stage, and prints no pool line (`estimateJudging`, `stages.ts:1061`).

The pool line against the human qrels (the judge check's pool, 2026-12-10):

```text
3941 pairs: 277 judged, 3664 to grade
```

The pool line against the filled qrels (the judge's pool, 2026-12-10), when Haiku and a second judge, DeepSeek, had graded every hole (DeepSeek's grades were removed on 2026-12-11, so 40 pairs were holes again; the same day Haiku's judging `8ba84b30-01a0-4d74-b268-5702a9148992` (`4bb0218`) graded 18 of them 0 and 4 of them 1, and refused the other 18 again, which stay holes: 40 calls, 45,265 input and 198 output tokens, $0.0023):

```text
3941 pairs: 3941 judged, 0 to grade
```

SciFact's judge since 2026-12-12, DeepSeek V4.1 Flash, has its own judgments folder and started with no grade, so its first `judge` pooled against the human qrels alone: 277 judged and 3,664 to grade, as the first line shows. Its judging `13d98323` (`d31b9ca`) graded all 3,664, so its pool against the filled qrels has no pair to grade. `plan` shows both pools without sending a call, run from `apps/scifact` and cut to the end of each judge stage's line (2026-12-13):

```sh
capricious plan | grep -E '^judge' | sed -E 's/: hold \(manual\): .*; / … /'
```

```text
judge:scifact/umbrela-deepseek … 0 pairs, 0 input tokens, $0.0000 to $0.0000
judge-check:scifact/umbrela-deepseek … 277 pairs, cost unknown: the judge has no counter
```

## What happens underneath

| Part      | What happens                                                                                                                                                                                                                                                                  |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| the runs  | the run file of each system of every evaluation of the collection and the judge, each system once, read with `new TrecRun().parse`                                                                                                                                            |
| the depth | the deepest `pool.depth` of those evaluations                                                                                                                                                                                                                                 |
| the qrels | the filled qrels for `judge` (the human qrels with every judgments file of the judge's folder, `filledCollection`), the human qrels for `judge-check`                                                                                                                         |
| the pool  | `new DepthPool({ depth }).pool(collection, runs)` of `@zukhruf/evals/ranking`: each run's top `depth` documents for each query, without the query's own document when the collection sets `ignoreIdenticalIds`; a graded pair keeps its grade, a pair no one graded gets `-1` |
| the pairs | `pool.select('to-grade')` for `judge`, each grade below 0; `pool.select('graded')` for `judge-check`, each grade of 0 or more                                                                                                                                                 |
| the file  | none: the pool is a step of its judge stage, and capricious writes no pool file                                                                                                                                                                                               |
