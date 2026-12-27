# A test collection is a package of its own, above the scorer

Superseded in part on 2026-12-27 (#11345) for a name: `QueryFormat` is `RowFormat`, which reads the row of a document too ([ADR 0011](./0011-one-row-format-reads-and-writes-the-row-of-a-query-and-of-a-document.md)).

Changed 2026-12-27 (zukhruf #11270, `@zukhruf/evals` 0.8.828): evals deleted its copy, so the code of a test collection is in this package only ([evals ranking ADR 0030](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/evals/docs/adr/ranking/0030-evals-holds-judgments-runs-and-measures-and-no-test-collection.md)). In "Consequences", "Until then the code is in both repos" is past: a fix to a moved file is made here alone, and the code that is still in both repos is the copies that [the copy ledger](../copied-code.md) shares with evals. A project that scores answers with evals 0.8.828 installs no Parquet package. `RelevanceEvaluator` of that version takes `Qrels` alone, and `./ranking` has none of the classes that moved, so only a host on evals 0.8.827 or older can still mix a `TestCollection` of evals with this package. The range `^0.8.827` of this package allows 0.8.828.

Changed 2026-12-27 (zukhruf #11270, capricious cc24bfc): the switch that the last entry of "The rulings that this changes" gives as future is done. Since that commit, `@capricious/assessor`, `@capricious/datasets`, `@capricious/declarations`, `@capricious/run` and `@capricious/stages` import this package, and `@capricious/cli` imports it in its tests only. `@capricious/holdout` and `@capricious/report` do not import it. The same commit changed [capricious ADR 0017](../../../../docs/adr/0017-the-dataset-framework-is-capricious-datasets-and-no-other-package-imports-it.md) and its lint constraint: `scope:datasets` may now depend on `scope:collections`.

Status: Accepted 2026-12-26 (backlog zukhruf #11270).

Decision-makers: Ezz, on 2026-12-26 (zukhruf #11270), on five splits that the evidence did not decide. The zukhruf session of #11270 decided the rest from the facts below.

- **What moves.** To "Qrels must stay with the metrics. What moves to capricious? (Moving the pool reverses your ruling of 2026-12-13.)" he answered "Collection and pool (Recommended)".
- **The name of the package.** To "What is the name of the new public package in capricious?" he answered "collections". The session had recommended `@capricious/test-collection`.
- **Who builds it.** "This session": the zukhruf session builds it here, since evals cannot delete its copy before this package is on npm.
- **The public names of evals that the package needs.** To "evals gets four public names, so capricious copies no rule: Row, parseRow, isJudged, QrelsBuilder. Go?" he answered "All four (Recommended)".
- **The name `MtebLayout`** for the class that was `HfDatasetLayout`.

A test collection is the documents, the queries and the graded pairs that a search evaluation runs on. A host that wanted to read one imported it from `@zukhruf/evals/ranking`, a package of metrics, under the name of a platform. `HfDatasetLayout` did not read any Hugging Face dataset: it reads a retrieval collection by the config names of MTEB ([ADR 0003](./0003-a-hugging-face-dataset-layout-reads-a-subset-and-split-by-mtebs-config-names-and-writes-as-push-to-hub-does.md)). In the other direction, a project that only scored answers installed three Parquet packages that it never called. Of the 9 runtime dependencies of evals, 5 served only the files of a collection: `@zukhruf/fs`, `@zukhruf/hugging-face`, `hyparquet`, `hyparquet-compressors` and `hyparquet-writer`.

The leading tools draw the line in one place:

| Tool                                | What the scoring takes                                                 | Where the collection is                                                                                    |
| ----------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| pytrec_eval, ranx                   | qrels and a run                                                        | nowhere                                                                                                    |
| ir_measures                         | qrels and a run                                                        | in ir_datasets, a package of its own                                                                       |
| BEIR, `EvaluateRetrieval.evaluate`  | qrels and results; it drops the identical ids, then pytrec_eval scores | in `beir.datasets`, which it does not import                                                               |
| MTEB, `RetrievalEvaluator.evaluate` | the same                                                               | in the loader, which it does not import; the class also gets the corpus and the queries, to run the search |
| trectools                           | qrels and a run                                                        | its pool is in the same package as its topics                                                              |

## Decision

1. **The collection, the readers and writers of its files, and the pool are the public package `@capricious/collections`.** It holds what reads or holds a corpus: `Corpus`, `Topics`, `TestCollection`, `QueryFormat`, the three layouts, `DepthPool` and `Pool`. The pool goes with the topics, since `DepthPool.pool` reads the queries, the earlier grades and `ignoreIdenticalIds` of the `Topics`, and tells `TopicsWithQrels` by its class.
2. **Qrels, runs, their formats and the measures stay in `@zukhruf/evals/ranking`.** The measures hold the qrels when they score, and zukhruf never depends on capricious. So the dependency goes one way: this package imports evals.
3. **`RetrievalEvaluator` is the scorer of a collection.** It applies the `ignoreIdenticalIds` of the `TestCollection`, then `RelevanceEvaluator` of evals scores the run on the qrels, as BEIR and MTEB do above pytrec_eval. The flag still lives only in a collection, so no host can write it beside qrels that it does not fit. The name is MTEB's. MTEB's class also runs the search, and this one does not.
4. **The package copies no rule of evals.** The id of a row, the refusal of a line, the meaning of a grade below 0 and the check of a qrels row are `Row`, `parseRow`, `isJudged` and `QrelsBuilder` of evals. Two small private functions are copied, each with an entry in [the copy ledger](../copied-code.md).
5. **`HfDatasetLayout` is `MtebLayout`, and its `toJSON()` gives `format: 'mteb'`.** The value says which layout it is. No record is migrated and no old value is read (on 2026-12-18, #9276, Ezz ruled that a committed decision record is no exception to the rule of no backward compatibility).
6. **The package follows two decisions that evals keeps, since they are for both sides**: the one shape of a refusal ([evals ranking ADR 0028](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/evals/docs/adr/ranking/0028-qrels-are-also-built-row-by-row-and-a-layout-names-the-file-of-qrels-that-it-refuses.md)), and that an id is never the empty string ([evals ranking ADR 0029](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/evals/docs/adr/ranking/0029-an-id-is-never-the-empty-string.md)).
7. **Never in this package**: a measure of its own, a download, a judge and a builder of datasets.

It is Apache-2.0, as every package of this repo is. Ezz chose that licence for `@capricious/datasets` on 2026-12-25 (#10134). It is public, since no other repo can install a private package of this one.

## The rulings that this changes

- **The pool in evals** (Ezz, "Scoring + pool", 2026-12-13; [evals ranking ADR 0016](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/evals/docs/adr/ranking/0016-a-relevance-evaluator-scores-runs-on-a-test-collection-and-a-depth-pool-pools-them-as-the-leaders-of-ranked-lists-do.md), decision 6). He reversed it for the pool, in answer to a question that said so. The scoring part stays. That ADR gave as a reason that `./ranking` owns the parts that a pool reads. One of the four that it names, the collection, is here now, and the pool cannot do without it. The meaning of a negative grade stays in evals, and the pool imports it as `isJudged`.
- **The files of a test collection in `./ranking`** (Ezz, "Build it", 2026-12-10; [evals ranking ADR 0006](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/evals/docs/adr/ranking/0006-test-collection-files-live-in-ranking-the-subpath-of-the-ranked-list-answer.md)). It rejected a package of its own, since that would depend on evals and "add nothing". The first is true, and is the allowed direction. The second was true when the only file access was `node:fs/promises`. The five dependencies above came after it.
- **The evaluator that takes qrels or a collection** (a session, 2026-12-17; [evals ranking ADR 0026](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/evals/docs/adr/ranking/0026-a-relevance-evaluator-also-scores-runs-on-qrels-alone-as-pytrec-eval-does.md), decision 1). Its reason, that a flag beside bare qrels could be wrong, holds, and decision 3 keeps to it.
- **`Judgments` is private** (a session, 2026-12-17; [evals ranking ADR 0024](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/evals/docs/adr/ranking/0024-qrels-and-a-run-are-also-json-lines-under-the-keys-a-host-names.md), decision 5). It still is. `QrelsBuilder` gives its checks to a reader of rows.
- **`@capricious/datasets` imports no project but `@capricious/declarations`** ([capricious ADR 0017](../../../../docs/adr/0017-the-dataset-framework-is-capricious-datasets-and-no-other-package-imports-it.md)). It writes its releases with the layout, so it will import this package too, for the classes that hold and write a collection. That ADR and its lint rule change in the commit that switches the packages of this repo.

[Evals ADR 0001](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/evals/docs/adr/0001-one-package-with-a-subpath-for-each-shape-of-answer.md) (Ezz, 2026-11-07) is not changed. Its one concept is that evals scores the answers of an eval against their labels, and to read a corpus scores nothing.

## Considered Options

- **Move the file readers alone.** `Corpus`, `Topics`, `TestCollection` and the pool stay in evals, as the ruling of 2026-12-13 says. A class and its reader would then be in two repos, and each new column of a document would need two releases in order.
- **Move the qrels too, and give the measures a plain map.** The measures would lose the checks of `Qrels` or repeat them, and hosts read qrels with no collection at all.
- **A new package in zukhruf.** Ezz chose capricious.
- **Move the ranking measures too.** The eval of `@zukhruf/relevance-filtering` imports them, and zukhruf never depends on capricious.
- **A part of a package that is here.** `@capricious/declarations` depends on `@capricious/assessor`, which reads a collection, so that is a cycle. `@capricious/assessor` holds the judges, which `run` and `datasets` do not need. No evaluation package may import `@capricious/datasets`.
- **`@capricious/test-collection`**, the term of TREC and of the glossary. Ezz chose the shorter name, which is also the folder `src/collections` of a root. The glossary keeps the term "Test collection" for the thing.
- **`@capricious/ir-datasets`**, after the Python package. It is easy to confuse with `@capricious/datasets`.
- **An npm package.** The search of 2026-12-07 (evals ranking ADR 0006) found none that reads these files as their owners do, and two searches of 2026-12-26 gave none.

## Consequences

- A host imports the classes from here under the same names, but for these:

  | In `@zukhruf/evals/ranking`                    | Here                                           |
  | ---------------------------------------------- | ---------------------------------------------- |
  | `HfDatasetLayout`, `HfDatasetSplitOptions`     | `MtebLayout`, `MtebSplitOptions`               |
  | `toJSON()` of that layout: `format: 'hf'`      | `format: 'mteb'`                               |
  | `new RelevanceEvaluator(collection, measures)` | `new RetrievalEvaluator(collection, measures)` |

- A project that scores answers will install no Parquet package, once evals deletes its copy. Until then the code is in both repos, and a fix to a moved file is made in both.
- A `TestCollection` of evals is no `TestCollection` of this package. The classes route by `instanceof`, so a host moves all its imports at once. A collection of evals that is given to `write` of a layout or to `DepthPool.pool` loses its qrels with no error, and TypeScript does not see it.
- A caller can still write `new RelevanceEvaluator(collection.qrels, measures)`. The flag of the collection is then ignored with no error, as it could be before.
- The new value of `format` is a new key for each stage of a root whose collection moves to `MtebLayout`, so those stages run again. Paid grades are kept, since a grade is found by its pair and its request. A held-out split that is spent stays spent, since a whole record is matched by its queries. The one exception is a record that was cut before the move: the README says not to answer it with `lost`.

## Confirmation

- The moved tests pass here with their imports and the new names changed (341362f): 488 tests, of which 487 pass and 1 is skipped. A comparison of 20,689 inputs with `@zukhruf/evals` 0.8.827 found no real difference, and 178 of 178 folders that one package wrote read back equal in the other.
- `src/retrieval-evaluator.test.ts`: with `ignoreIdenticalIds`, only the query's own document leaves the run, also when the qrels judge it relevant; without it, every document is scored.
- The API report `etc/collections.api.md` has 21 exports: the 20 that moved and `RetrievalEvaluator`.
- The sources of the leaders, each at the head of its default branch on 2026-12-26: [ir_measures](https://github.com/terrierteam/ir_measures/blob/cbd73f5dd8013f30deb41581e2c66596cd0db84f/ir_measures/util.py#L49-L50), [ranx](https://github.com/AmenRa/ranx/blob/7363db0c35e92e90d6fa6fe73907b760678f765e/ranx/meta/evaluate.py#L65-L77), [BEIR](https://github.com/beir-cellar/beir/blob/ef83d29307061c65d04b035b4f4e7c18bd8374af/beir/retrieval/evaluation.py#L69-L74), [MTEB](https://github.com/embeddings-benchmark/mteb/blob/23a6e61f207396edd452fb0b1ba6fd937598920c/mteb/_evaluators/retrieval_evaluator.py#L157-L164) and [pytrec_eval](https://github.com/cvangysel/pytrec_eval/blob/0d8571efc2dea5a792358410d5affbe0ad383602/py/__init__.py#L55-L64).
