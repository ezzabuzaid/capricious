# Recipe: Fill the holes

**Use case.** SciFact's people graded 339 pairs of its test queries, and they graded a pair only when they found the document relevant. A run that returns a relevant document that no one graded gets no credit for it: the scorer reads a hole as not relevant. The judge graded the holes of the pool on UMBRELA's 0 to 3 scale. To score the runs with those grades, each judge grade is put on SciFact's 0 or 1 scale and added to the human qrels. The runs are then scored on the filled qrels.

**What you need.** A loaded collection from stage 1 (`{ snapshot, scale, collection }`, a `LoadedCollection` of `CollectionLoader.load(split)` in `@capricious/cli`), the judgments files of stage 3b read with `JudgmentsFile` and `HoleFilling` of `@capricious/assessor`, and `Qrels` of `@zukhruf/evals/ranking`. The example is SciFact, this repo's example root (`apps/scifact`); its outputs and numbers below come from runs there, each with its date, while the bin was still named `retrieval-eval`.

## The rule

| Part                       | Rule                                                                                                                                                                                                                                                                                                                                                                                                                           | Source                                                                                                                                                                                                                                                                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a pair with a human grade  | the human grade stays. The judge stage sends only holes, so a judge grade of the pair exists only when people graded it after the judge did, as a newer dataset commit can; that grade is skipped                                                                                                                                                                                                                              | Upadhyay et al. 2024 ([arXiv 2405.04727](https://arxiv.org/abs/2405.04727)), Eq. 1: the assessed label where there is one, the LLM label for a hole                                                                                                                                                                                |
| a hole with a judge grade  | in a binary collection, 1 when the grade is the scale's relevance level or more, else 0. SciFact's level is 2: UMBRELA 2 and 3 become 1, 0 and 1 become 0. In a graded collection, the judge's grade as given                                                                                                                                                                                                                  | TREC DL 2019 ([arXiv 2003.07820](https://arxiv.org/abs/2003.07820)), section 5: "only Highly and Perfectly Relevant were considered to be relevant for binary measures"; UMBRELA scores with `trec_eval -c -l 2` and binarizes its grades at 2 or more                                                                             |
| a hole with no judge grade | stays a hole, so the scorer reads it as not relevant. A failed pair has no grade                                                                                                                                                                                                                                                                                                                                               | Thomas et al. 2023 ([arXiv 2309.10621](https://arxiv.org/abs/2309.10621)): "we assume these unlabelled documents are not relevant"                                                                                                                                                                                                 |
| the scale                  | the collection's `scale` declares its human grades: `{ relevance: 'binary', relevanceLevel }`, where the level is trec_eval's `-l` on the judge's grades, one of them above the least (1 to 3 for UMBRELA's 0 to 3); or `{ relevance: 'graded' }`, the judge's grades, such as TREC DL's 0 to 3, which is UMBRELA's; `fill` refuses a graded collection's human grade that the judge cannot give, with a `GradesOffJudgeError` | one qrels holds one scale: trec_eval's docs map other grades by changing the qrels file, ir_measures by `gains`; ir_datasets declares each collection's grades in its `qrels_defs`. A graded collection's binary measures take `relevanceLevel` (`@zukhruf/evals/ranking`, ranking ADR 0005), and nDCG reads the grade as its gain |

Level 2 matches SciFact's meaning of relevant: an abstract that holds evidence that supports or refutes the claim, that is, an answer. UMBRELA's 1 means "seems related to the query but does not answer it", and its 2 means "has some answer for the query".

**The tension with the check.** On the 277 pairs that people graded relevant, DeepSeek V4.1 Flash, SciFact's judge, gave 174 a grade of 2 or more (62.8%) and 276 a grade of 1 or more (99.6%) in its judge check `f95026c0` of 2026-12-16, at temperature 0 (at the provider's default sampling, its check of 2026-12-12: 184, 66.4%, and 274, 98.9%; Claude Haiku 5.5, the judge until 2026-12-12: 197, 71.1%, and 273, 98.6%), so level 1 agrees with SciFact's people more often. Since 2026-12-15 the agreement stage that `capricious judge-check scifact-bm25` runs after the check writes these shares to `apps/scifact/output/agreements/scifact/test/umbrela-deepseek.json`, as the `truePositiveRate` at each level (`atRelevanceLevel`) of an agreement of kind `one-class` (GLOSSARY "Agreement"): 99.6% at 1, 62.8% at 2 and 46.2% at 3 on those 277 pairs. Since check `5b998dbe` of 2026-12-17, which graded the 1 pair that the Lucene BM25 rerank (`7be5978`) brought into the top 10s, the file held 278 pairs: 99.6% at 1, 62.9% at 2 and 46.4% at 3. Since check `47361cc4` of 2026-12-28 it holds all 339: 97.3% at 1, 55.8% at 2 and 40.1% at 3. The 61 new pairs are the ones that no run has in its top 10 (36 are at ranks 11 to 100, 25 are in no run), and the judge gave 14 of them 2 or more (23.0%), against 175 of the 278 (62.9%). So a check of the pairs in the top 10s alone made the judge look better than it is on all relevant pairs. But SciFact holds no human "not relevant" grade, so the check measures only how often the judge recognizes a relevant document, never how often it rejects one that is not relevant. A lower level always scores higher on such a check. Level 2 follows TREC DL, UMBRELA and SciFact's own definition. Its cost: DeepSeek graded 102 of the 277 relevant pairs 1 (36.8%; 141 of all 339, 41.6%, since `47361cc4`; Haiku 76 of the 277, 27.4%), so the filled qrels miss some relevant holes, and the filled scores are conservative, not inflated.

## The steps

1. **`new HoleFilling(new RoutedJudge(judge))`** takes the judge on its routes, or any `{ prompt, models }`: the `RubricJudge` (such as `UmbrelaJudge`) that grades the collection's holes now and a `JudgeModel` for each route of its sending (`RoutedJudge.models`), the model the route sends the prompts to, the sampling and the route's settings, so a grade of any route the judge declares fills its hole; the loaded collection's `scale` says how a judge grade enters its qrels.
2. **`await .fill({ collection, scale, judgeTopics }, judgments)`** gives `{ qrels, outside, changed }`. `judgeTopics` are the texts that the judge reads: the collection itself, or the topics of its `judgeLayout` ([A text that only the judge reads](../../../../docs/recipes/declare-an-evaluation-in-folders.md#a-text-that-only-the-judge-reads)). `qrels` are the filled qrels: it starts from the collection's qrels, then adds each judge grade of a pair that people did not grade, mapped to 1 or 0 at the relevance level of a binary collection, or as given in a graded one. A grade fills its hole only when the judge renders the pair's request from `judgeTopics`, as they are now, as the request the grade keeps: the SHA-256 of the whole request that the judge sent, the model, its sampling, its settings and the prompt, the judge's template with the query's text and the passage's text in it (`RubricJudge.prompts`, the one function that renders the prompts the judge stage sends). A pair whose query text, passage text, or judge model, sampling, settings or prompt changed since its grade, or whose grade is not one of the judge's grades now, is a hole again: it is left out of `qrels` and listed in `changed` as `{ judgments, query, document }`. So a rebuilt collection keeps the grade of each pair whose texts are unchanged, as autoqrels caches a grade by its pair (UMBRELA reuses only a whole qrels file by name), and a change of the judge's model, sampling or settings makes every pair a hole again; a judgments file holds no snapshot since #8181, as each grade's request records where it was made (ADR 0002, Changed 2026-12-14). A hole that two judgments files grade is refused with a `TypeError` that names the pair; `judge` grades only holes, so a judge's files never grade one hole twice. A judged pair whose query is not one of the collection's queries, or whose document is not in its corpus, is not part of the evaluation: it is left out of `qrels` and listed in `outside` as `{ judgments, query, document }`, the id of its judgments first. Added to the qrels, such a query scored 0 for every run and lowered each mean.
3. **`new JsonQrels().stringify(filled.qrels)`** gives the text of the filled qrels, to keep them as a file. capricious writes none: its judge and score stages compute them in memory.
4. The scoring of stage 4 takes the filled qrels in place of the collection's: a new `TestCollection` of `@capricious/collections` with the collection's corpus, queries and `ignoreIdenticalIds`, and `filled.qrels`. Stages 5 and 6 read only scores files and run files, so they run on the filled scores as they are.

## The program

`filling` of `packages/stages/src/score-stage.ts`, which the `judge` stage of a collection and a judge (`grading`) and the `score` stage of an evaluation (`filledCollection`) call: of a graded collection it fills the collection's qrels on the collection's scale (`{ relevance: 'binary', relevanceLevel: 2 }` in `apps/scifact/src/collections/scifact.ts`) from every judgments file in `<outDir>/judgments/<collection>/<split>/<judge>/`, the folder of the evaluation's collection and judge, by name: its `*.json` files, less a `pending.batch.json` that an earlier version left there, and not the judge check's files, which are in `<outDir>/judge-checks/<collection>/<split>/<judge>/`. For SciFact that is `apps/scifact/output/judgments/scifact/test/umbrela-deepseek/cd9ad259-217b-4de9-ad46-1a9a90f03fd3.json` (DeepSeek on the pairs to grade); each `capricious judge scifact-bm25` adds one `<judging id>.json`. With no judgments file, the filled qrels are the human qrels. It loads the split with `loadForJudge`, which gives the split and its `judgeTopics`. The stages of one command share one `loadCollection` (`loadEachCollectionOnce`), so the command parses each layout of a split at most once: a collection that declares a `judgeLayout` has two of each split.

```ts
async function filling(
  { name, evaluation, collection }: JudgedLoadedEvaluation,
  split: string,
  folder: string,
  loadCollection: LoadCollection,
): Promise<
  FilledSplit<QueryType> &
    Pick<SplitForJudge<QueryType, GradesName>, 'judgeTopics'>
> {
  const { sources, judgments } = await readJudgments(folder);
  const holeFilling = new HoleFilling(new RoutedJudge(evaluation.judge));
  // The split, and the texts that its judge reads.
  const loaded = await loadForJudge(
    collection,
    evaluation.collection,
    split,
    loadCollection,
  );
  // The grades part of the collection fills its own split.
  const filled = await evaluation.collection.grades.fill(
    holeFilling,
    loaded,
    judgments,
  );
  const { outside, changed } = filled;
  // Warnings, not refusals: the other grades of the file are still the
  // collection's, and they were paid for.
  for (const [at, { id }] of judgments.entries()) {
    const file = shown(sources[at]!);
    const away = outside.filter((pair) => pair.judgments === id);
    const [firstAway] = away;
    if (firstAway !== undefined)
      console.warn(
        `${file}: judged pairs not in the collection, so not scored: ${away.length}; the first is query ${firstAway.query} and document ${firstAway.document}`,
      );
    const holes = changed.filter((pair) => pair.judgments === id);
    const [firstHole] = holes;
    if (firstHole !== undefined)
      console.warn(
        `${file}: judged pairs that are holes again: ${holes.length}, as the query, the passage, or the judge's model, sampling, settings, prompt or grades changed since they were graded; the first is query ${firstHole.query} and document ${firstHole.document}; capricious judge ${name} grades them`,
      );
  }
  return { ...filled, judgeTopics: loaded.judgeTopics };
}
```

`fill` of `HumanGrades` (`packages/declarations/src/grades.ts`) puts each judge's grade on the scale and gives the filled collection, which the judge stage pools and the score stage scores:

```ts
async fill<Q extends JudgedQuery>(
  holeFilling: HoleFilling<number>,
  split: SplitForJudge<Q, 'HumanGrades'>,
  judgments: readonly Judgments<number>[],
): Promise<FilledSplit<Q>> {
  const { qrels, outside, changed } = await holeFilling.fill(
    split,
    judgments,
  );
  const { corpus, queries, ignoreIdenticalIds } = split.collection;
  const collection = new TestCollection({
    corpus,
    queries,
    qrels,
    ignoreIdenticalIds,
  });
  return { outside, changed, pooled: collection, scored: collection };
}
```

Of a collection that no one graded, one of `NoGrades`, its `fill` calls `fill({ topics, judgeTopics }, judgments)`, which gives the judge's grades as they are, with no scale, as a map: before the first judging it is empty, which `Qrels` refuses. The score stage scores a `TestCollection` of only the queries that they judge, and refuses topics with no grade yet ([Pool the runs to judge](../../../stages/docs/recipes/pool-the-runs-to-judge.md#pool-first-then-judge)).

A judgments file written before judges declared their sampling ([ADR 0003](../adr/0003-a-judge-declares-its-sampling-and-each-grade-keeps-its-rationale.md)), whose judge has no `sampling` and whose grades keep no rationale, stops the stage with exit 1 and one line, a `JudgmentsFileError` of `JudgmentsFile.read`: `<file> is not a judgments file: judge.sampling: missing: the file was written before a judge declared its sampling and each grade kept its rationale (ADR 0003 of @capricious/assessor); delete it and judge its pairs again`. Every command that fills the qrels stops so: the score stage (`score`, and `compare` or `report` when they run it), the score of a past version, `confirm`, `qrels` and `judge`; `judge-check` and the agreement stage stop so for a file of the check's folder. `plan` does not stop: the line of a held judge stage says `pairs unknown: <the refusal>` in place of its estimate.

Each judgments file that grades pairs outside the collection gets one line on stderr, for example `output/judgments/tiny/test/later.json: judged pairs not in the collection, so not scored: 2; the first is query q1 and document d-gone`; the `qrels` command prints the filled qrels on stdout as before. Each judgments file that holds changed pairs gets one line too, for example `output/judgments/tiny/test/judge/<id>.json: judged pairs that are holes again: 2, as the query, the passage, or the judge's model, sampling, settings, prompt or grades changed since they were graded; the first is query q1 and document d3; capricious judge tiny-eval grades them`.

`score` scores the runs against the filled qrels only, and `judge` pools them against the filled qrels too, so a hole a judge graded is not sent again. The human columns below were measured on 2026-12-09, when the scripts still scored both qrels.

The filled qrels of SciFact's two judgments files, counted on 2026-12-10 (Haiku graded the 3,664 holes, eval-SHB-2026-12-08T18:19:56, $0.76, with 40 bio refusals; a second judge, DeepSeek, graded those 40 and the check's 4. Ezz removed DeepSeek's two files on 2026-12-11, so those 40 pairs were holes again):

```text
judgments: eval-CjE-2026-12-08T18:47:51, eval-SHB-2026-12-08T18:19:56
4003 pairs: 339 human, 185 judged relevant (grade 2 or more), 3479 judged not relevant
```

All 185 judged-relevant holes come from Haiku (158 grade 2, 27 grade 3). DeepSeek graded no hole as relevant, so removing its grades left SciFact's scores unchanged (nDCG@10 0.7478), and its unjudged@10 was 0.009 and 0.01. On 2026-12-11 Haiku judged those 40 holes again (judging `8ba84b30-01a0-4d74-b268-5702a9148992`, `4bb0218`): it graded 18 pairs 0 and 4 pairs 1, and refused the other 18 again, which stay holes; 40 calls, 45,265 input and 198 output tokens, $0.0023. No new grade reached 2, so the scores and the verdicts were unchanged, and unjudged@10 was 0.0047 for both runs.

On 2026-12-12 DeepSeek V4.1 Flash replaced Haiku as SciFact's judge (`d31b9ca`). Its grades are in their own folder, `scifact/umbrela-deepseek/`, so SciFact's filled qrels hold only its grades. On 2026-12-16 its grades were made again at temperature 0 (`6d15376`): its judging `cd9ad259` graded all 3,664 holes, and none failed. `capricious qrels scifact-bm25` then gives 4,003 pairs, 447 of grade 1 and 3,556 of grade 0 ([Export an evaluation's filled qrels](../../../../docs/recipes/export-filled-qrels.md)): the 339 human pairs, 108 holes judged relevant (80 grade 2, 28 grade 3) and 3,556 judged not relevant.

Scores of the runs before the Lucene BM25 rerank (`7be5978`), on the human qrels and on the filled qrels of DeepSeek's grades of 2026-12-16 (`capricious score scifact-bm25` gives the filled columns, the `all` lines of its scores files, where MRR is named `RR` and unjudged@10 `Unjudged@10`):

| Run                   | nDCG@10 human | nDCG@10 filled | MRR human | MRR filled | R@100 human | R@100 filled | unjudged@10 human | unjudged@10 filled |
| --------------------- | ------------- | -------------- | --------- | ---------- | ----------- | ------------ | ----------------- | ------------------ |
| sqlite-bm25 (porter)  | 0.6863        | 0.7329         | 0.6509    | 0.7214     | 0.9177      | 0.9335       | 0.9093            | 0                  |
| sqlite-bm25-unicode61 | 0.6573        | 0.7032         | 0.6219    | 0.6887     | 0.8776      | 0.8984       | 0.9123            | 0                  |

Since `7be5978` Lucene BM25 reranks both runs, and the rerank brought 267 pairs that no one graded into the top 10s. On 2026-12-17 (`9296827`) DeepSeek's judging `4d9a9b56` graded them: 215 grade 0, 50 grade 1, 2 grade 2, and none failed. `capricious qrels scifact-bm25` now gives 4,270 pairs, 449 of grade 1 and 3,821 of grade 0. On these filled qrels `capricious score scifact-bm25` gives nDCG@10 0.7287 and 0.6981, `RR` 0.7180 and 0.6841, R@100 0.9363 and 0.9017, and `Unjudged@10` 0 for both, for porter and unicode61.

Verdict on the filled qrels of Haiku's grades, before 2026-12-12 (seed 42, 10,000 resamples, `capricious compare porter-vs-unicode61`, `ManyToOneVerdicts` of `@zukhruf/evals` 0.8.431, p from the paired permutation test), next to the human one:

```text
sqlite-bm25-unicode61 against sqlite-bm25: gate closed, family of 1
  nDCG@10: worse (primary), difference -0.0329 in [-0.0518, -0.0141], p 0.0008, adjusted p 0.0008
    48 improved, 64 regressed, 188 tied of 300 queries
  MRR: inconclusive, difference -0.0332 in [-0.0576, -0.0101], p 0.0062, adjusted p 1.0000
    34 improved, 48 regressed, 218 tied of 300 queries
  R@100: inconclusive, difference -0.0273 in [-0.0477, -0.0093], p 0.0040, adjusted p 1.0000
    2 improved, 16 regressed, 282 tied of 300 queries
```

On the filled qrels of DeepSeek's grades the `compare` stage wrote this verdicts file; a view of it, made with jq from the root of the retrieval-eval repo (2026-12-12):

```sh
jq -c '.verdicts[] | (.primary, .secondaries[]) | {name: .verdict.name, result, difference: .verdict.difference, p: .verdict.p, adjusted, improvements: .verdict.improvements, regressions: .verdict.regressions, ties: .verdict.ties}' apps/scifact/output/verdicts/porter-vs-unicode61.json
```

```text
{"name":"nDCG@10","result":"worse","difference":{"low":-0.049810970720049044,"high":-0.011633177506783688,"observed":-0.030352479845223934},"p":0.0015998400159984002,"adjusted":0.0015998400159984002,"improvements":42,"regressions":57,"ties":201}
{"name":"MRR","result":"inconclusive","difference":{"low":-0.05666333247690376,"high":-0.011659455494221526,"observed":-0.03355866708479127},"p":0.0033996600339966003,"adjusted":1,"improvements":30,"regressions":51,"ties":219}
{"name":"R@100","result":"inconclusive","difference":{"low":-0.05899999999999994,"high":-0.013888888888888729,"observed":-0.035111111111111204},"p":0.0023997600239976003,"adjusted":1,"improvements":2,"regressions":16,"ties":282}
```

Since 2026-12-15 each measure names itself ([ADR 0002](../../../../docs/adr/0002-a-declared-evaluation-is-evaluations-and-comparisons-run-by-a-runner-that-only-orders-public-pieces.md)): the scores and verdicts above name `RR` where they name `MRR`, and `Unjudged@10` where they name `unjudged@10`, with the same scores; each verdict's bootstrap is seeded by its measure's name, so the `RR` verdict's interval and p move ([Compare the runs of a comparison](../../../stages/docs/recipes/compare-the-runs-of-a-comparison.md#the-program)).

On the human qrels the verdict was nDCG@10 -0.0289 [-0.0472, -0.0112], p 0.0006. Filling the holes raises both systems' scores and keeps the verdict: unicode61 is worse than porter on nDCG@10, beyond chance. MRR and R@100 are inconclusive although their raw p is below 0.05: the primary measure is worse, so the gate stays closed and their adjusted p is 1 (rule (c), evals ADR 0013). On DeepSeek's grades of 2026-12-16 nDCG@10 was -0.0304 [-0.0498, -0.0116], p 0.0016: the same verdict. On the reranked runs and DeepSeek's judgings `cd9ad259` and `4d9a9b56` (2026-12-17) it is -0.0306, p 0.0016 (its interval [-0.0495, -0.0124] then, a percentile cut; [-0.0506, -0.0134] since the BCa interval of @zukhruf 0.8.661, evals ADR 0023), with 38 improved, 58 regressed and 204 tied: the same verdict again. Every top-10 result of both runs now has a grade: `unjudged@10` falls from 0.91 to 0. On Haiku's grades it fell to 0.0047, and the 14 holes left in each run's top 10 were pairs that Haiku refused to grade.

## The API

```ts
// Any judge's judgments fill: a grade that is not one of G is a changed pair.
class HoleFilling<G extends number> {
  constructor(
    judge: RubricJudge<G>,
    models: readonly [JudgeModel, ...JudgeModel[]],
  ); // the judge that grades the holes now, and the model of each route it sends its prompts on
  // The filled qrels on scale, and the judged pairs left out of them.
  fill(
    loaded: {
      readonly collection: TestCollection<JudgedQuery>; // of @capricious/collections
      readonly scale: GradeScale;
      readonly judgeTopics: Topics<JudgedQuery>; // the texts that the judge reads
    },
    judgments: readonly Judgments<number>[],
  ): Promise<Filled>; // a hole graded twice: a TypeError
  // The judge's grades of topics that no one graded, as given.
  fill(
    topics: {
      readonly topics: Topics<JudgedQuery>; // of @capricious/collections
      readonly judgeTopics: Topics<JudgedQuery>;
    },
    judgments: readonly Judgments<number>[],
  ): Promise<FilledTopics<G>>; // { grades, outside, changed }
}

type Filled = {
  readonly qrels: Qrels; // of @zukhruf/evals/ranking
  // Each in the order of the judgments, then of their pairs.
  readonly outside: readonly OutsidePair[];
  readonly changed: readonly ChangedPair[];
};

// A judged pair whose query is not one of the collection's queries, or whose
// document is not in its corpus: not in qrels.
type OutsidePair = {
  readonly judgments: string; // the id of its judgments
  readonly query: string;
  readonly document: string;
};

// A judged pair that the collection and the judge send now as another
// request than its grade's: a hole again, not in qrels.
type ChangedPair = {
  readonly judgments: string;
  readonly query: string;
  readonly document: string;
};
```

`Filled`, `OutsidePair` and `ChangedPair` are exported as types from `@capricious/assessor`.

| Part                   | What happens underneath                                                                                                                                                                                                                                                                                                              |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| the qrels map          | standard: query → document → grade, the qrels map that ranx and `ir_measures` read and stage 1's `qrels.json` holds. In a binary collection a judge grade is written as its mapped 0 or 1, never as the judge's raw grade, since trec_eval's nDCG takes its gains from the qrels file; in a graded collection it is written as given |
| the mapping            | our own choice, from two sources: TREC DL's level 2 and Thomas et al.'s rule of putting the judge's labels on the collection's meaning of relevant. No one standard writes the mapping of a graded judge onto a binary collection                                                                                                    |
| the provenance         | the collection declares its scale, and the evaluation the collection whose judgments folder fills the holes; the lock (`capricious.lock.json`) fingerprints the judgments files that a score read; the filled qrels are never written, so no file has to carry it                                                                    |
| the filled qrels file  | none in capricious. A hand script that keeps one writes the qrels map alone, in ranx's qrels JSON: `new JsonQrels().stringify(filled.qrels)` gives its text, 2-space indent and a final newline, and `new JsonQrels().parse(text)` reads it back                                                                                     |
| the filled qrels alone | our own (`docs/adr/0001-the-scifact-evaluation-runs-in-six-targets-and-the-judge-runs-by-hand.md`): the human qrels leave about 91% of each run's top 10 ungraded, so their verdicts are biased; UMBRELA's `evaluation.py` prints the nDCG of the original and of the modified qrels next to each other                              |
