# Recipe: Pool the runs to judge

**Use case.** SciFact's qrels judge 339 pairs for 300 queries, but two systems' top 10 documents hold 3,946 pairs, and only 275 of them have a grade. A document that no one judged counts as not relevant in nDCG@10, RR and R@100, so a system that finds relevant documents the original judges never saw is scored down. Before a judge grades anything, the judge stages need the pairs to grade: TREC's depth-k pool of every run of the collection and the judge, with the judged pairs marked.

**What you need.** A root whose evaluations declare a collection, a judge and `pool: { depth }`, their run files, and the `capricious` bin. The pool itself is `DepthPool` and `Pool` of `@zukhruf/evals/ranking` ([recipe: Pool the pairs to judge](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/evals/docs/recipes/pool-the-pairs-to-judge.md)); this recipe covers which runs the judge stages pool, at which depth, and against which qrels. The example is SciFact, this repo's example root (`apps/scifact`); its outputs and numbers below come from runs there, each with its date, while the bin was still named `retrieval-eval`.

## The steps

1. Run `npx capricious plan --root <root>`. For each held judge stage it pools the runs as the stage would, and prints how many pairs it would send and what they would cost.
2. Run `npx capricious judge <evaluation> --root <root> --env-file <file>` to grade the pairs that no one graded, or `judge-check` to grade the pairs that people graded and that no file of `judge-checks/<collection>/<split>/<judge>/` holds with the request the judge sends now ([recipe: Judge the pool](../../../assessor/docs/recipes/judge-the-pool.md)). Both send paid calls.
3. When a code change or an `@zukhruf` bump stales a judge stage whose pool has no pair to send, as `0 pairs` in step 1, run `npx capricious repro --root <root>`, the command that `plan --check` names. `repro` brings each stale judge and judge-check stage that would send no request up to date in no-send mode: it counts the pairs from the disk alone, with no call to the provider, asks for no grade and rewrites the stage's lock entry. When a judge that stopped left every reply in its journal and no batch is recorded, the stage first writes those replies to their judgments files ([A judge that stops](../../../../docs/recipes/run-a-declared-evaluation.md#a-judge-that-stops)). A stage with a pair to send stays held for step 2 (#8387, `judgeWhatSendsNothing` in `root.ts`; [Bring every stage up to date](../../../../docs/recipes/run-a-declared-evaluation.md#bring-every-stage-up-to-date)).

## The program

`poolRuns` of `packages/stages/src/judge-stage.ts`, the first step of the two manual stages of a split of a collection and a judge. It pools the run file of each system of every evaluation that declares that collection and that judge, each system once, at the deepest pool depth among them (`pooledSystems` and `poolDepth` of `CollectionJudge`, `packages/stages/src/collection-judge.ts`): a grade belongs to a (query, document) pair, and a pool of depth k keeps every measure at a cutoff of k or less exact (TREC DL 2019). SciFact has one such evaluation, so its pool is `pool: { depth: 10 }` of `apps/scifact/src/evaluations/scifact-bm25.ts` on its two systems. The function is private to its module, and it prints nothing:

```ts
async function poolRuns(
  collectionJudge: CollectionJudge,
  paths: CollectionJudgePaths,
  topics: Topics,
): Promise<Pool> {
  const runs = await readRuns(collectionJudge.pooledSystems, paths);
  return new DepthPool({ depth: collectionJudge.poolDepth }).pool(topics, runs);
}
```

`DepthPool.pool` takes `Topics` and routes by type: `TopicsWithQrels` (a `TestCollection` is one, with every query judged) keeps each grade of its qrels in the pool and marks every other pooled pair a hole, and each pooled pair of plain `Topics` is a hole. `capricious judge scifact-bm25` pools against the filled qrels and grades `pool.select('to-grade')`, so a pair that a judge already graded is not sent again; `capricious judge-check scifact-bm25` pools against the collection's own qrels, the human ones, and grades `pool.select('graded')`, but each pair that a file of its check folder holds with the request the judge sends now (`JudgeCheck.unchecked` of `@capricious/assessor`, #8278) (`grading` and `checking`, the `JudgeStage` strategy of `packages/stages/src/judge-stage.ts`, and `filling` of `packages/stages/src/score-stage.ts`: before the first grade a collection of topics pools as plain `Topics`, after it as `TopicsWithQrels` of its grades). The stage's `judge` function then prints the pool's line, `<pairs> pairs: <judged> judged, <to grade> to grade`, or for the check `<graded> graded pairs: <checked> checked with the same request, <to check> to check` (`judge`, `packages/stages/src/judge-stage.ts`). `capricious plan` pools in the same way to estimate a held judge stage, and prints no pool line (`estimateJudging`, `packages/stages/src/judge-stage.ts`).

The pool line against the human qrels (the judge check's pool, 2026-12-10):

```text
3941 pairs: 277 judged, 3664 to grade
```

The pool line against the filled qrels (the judge's pool, 2026-12-10), when Haiku and a second judge, DeepSeek, had graded every hole (DeepSeek's grades were removed on 2026-12-11, so 40 pairs were holes again; the same day Haiku's judging `8ba84b30-01a0-4d74-b268-5702a9148992` (`4bb0218`) graded 18 of them 0 and 4 of them 1, and refused the other 18 again, which stay holes: 40 calls, 45,265 input and 198 output tokens, $0.0023):

```text
3941 pairs: 3941 judged, 0 to grade
```

SciFact's judge since 2026-12-12, DeepSeek V4.1 Flash, has its own judgments folder and started with no grade, so its first `judge` pooled against the human qrels alone: 277 judged and 3,664 to grade, as the first line shows. Its judging `13d98323` (`d31b9ca`) graded all 3,664, so its pool against the filled qrels had no pair to grade. Its judging `cd9ad259` (`6d15376`, 2026-12-16) graded the 3,664 again at temperature 0. Since `7be5978` (2026-12-17) Lucene BM25 reranks both runs, and the reranked top 10s brought 267 pairs that no one graded into the pool; its judging `4d9a9b56` (`9296827`) graded them, so the pool against the filled qrels again has no pair to grade. `plan` shows both pools without sending a call, run from `apps/scifact` and cut to the end of each judge stage's line (2026-12-13):

```sh
capricious plan | grep -E '^judge' | sed -E 's/: hold \(manual\): .*; / … /'
```

```text
judge:scifact@test/umbrela-deepseek … 0 pairs, 0 input tokens, $0.0000 to $0.0000
judge-check:scifact@test/umbrela-deepseek … 277 pairs, cost unknown: the judge has no counter
```

The check's 277 pairs were the 277 that its check `e5708928` holds already, with the requests the judge sends now. Since #8278 the judge check drops each such pair, and its estimate for the same pool is `0 pairs, 0 input tokens, $0.0000 to $0.0000` (2026-12-14, `estimateJudging` from the built bin on the run files as committed).

## Pool first, then judge

A collection that no one graded yet, such as questions and passages a product has but no person has judged, is declared with `new NoGrades()` as its `CollectionLoader`'s grades ([Load a test collection](../../../cli/docs/recipes/load-a-test-collection.md#a-collection-that-no-one-graded-yet)). It holds no qrels, so its pool holds every pooled pair as a hole, as trectools' `make_pool(runs)` pools from the runs alone before TREC's assessors judge. The judge grades them; its grades are the collection's only grades, as given, with no scale. After a judging, every query of the topics pools once, as `TopicsWithQrels` of the judge's grades, so a graded pair is no hole again and every other pooled pair is one; a pair the judge failed stays a hole, and is sent again only when something makes the stage stale, such as a changed run (#10181). The judge check has no pair: there is no human grade to check the judge against. The score stage scores only the queries that the judge graded, as trec_eval and BEIR score only the queries that the qrels judge; before the first judging it is refused in one line that names `capricious judge <evaluation>`.

Meddit's evidence search (`apps/backend/evals/evidence-search` in the Meddit repo) is that case: its questions and passages had no human grade. Before #8128 a collection needed a qrels file, and the loader refused a grade below 0, so the host gave each query one stand-in document, `seed:no-passage`, graded 0: a row that no system returns, that no person graded, and that every query's qrels held. With `NoGrades` the host declares no qrels file, and its collections load with no stand-in. `layout.write(topics, directory)` of `@zukhruf/evals` writes a bare `Topics`, with the qrels only of a `TopicsWithQrels` (zukhruf ranking ADR 0021, #8326), so the builder writes a new collection with no stand-in either: since Meddit #8193 (bb1c4d7), its builder writes a `Topics` through `HfDatasetLayout`, with no `seed:no-passage`.

On a root of three queries and three documents, one system of depth 3, no qrels file and no judgments, `plan` after `run` pools the 9 pairs of the run as holes and the judge check none (2026-12-14, from the sources; the judge names a model that genai-prices has no price for, so nothing is counted):

```text
run:tiny/words: skip (automatic): up to date
judge:tiny/judge: hold (manual): stale: never run; 9 pairs, not counted: genai-prices has no price for the model none of none
judge-check:tiny/judge: hold (manual): stale: never run; 0 pairs, 0 input tokens, $0.0000 to $0.0000
score:tiny-eval: run (automatic): never run
```

Since 2026-12-15 ([ADR 0006](../../../../docs/adr/0006-a-collection-declares-its-splits.md)) the same stages are named `run:<collection>@<split>/<system>` and `score:<evaluation>@<split>`, and their files sit under `<split>/` folders.

## What happens underneath

| Part      | What happens                                                                                                                                                                                                                                                                               |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| the runs  | the run file of each system of every evaluation of the collection and the judge, each system once, read with `new TrecRun().parse(text, { name })`, the system's key naming the run                                                                                                        |
| the depth | the deepest `pool.depth` of those evaluations                                                                                                                                                                                                                                              |
| the qrels | the filled qrels for `judge` (the human qrels with every judgments file of the judge's folder and, when no batch is recorded, the judgments of the journal that a stopped judge left, `filling`; of topics, the judge's grades alone), the human qrels for `judge-check` (of topics, none) |
| the pool  | `new DepthPool({ depth }).pool(topics, runs)` of `@zukhruf/evals/ranking`: each run's top `depth` documents for each query, without the query's own document when the collection sets `ignoreIdenticalIds`; a graded pair keeps its grade, a pair no one graded gets `-1`                  |
| the pairs | `pool.select('to-grade')` for `judge`, each grade below 0; `pool.select('graded')` for `judge-check`, each grade of 0 or more, less each pair that a check file or, when no batch is recorded, the journal that a stopped check left holds with its current request                        |
| the file  | none: the pool is a step of its judge stage, and capricious writes no pool file                                                                                                                                                                                                            |
