# A run leaves the query's own document out at retrieval

Status: Accepted 2026-12-24 (backlog #10026).

Changed 2026-12-25 (#10155): the `OwnDocumentError` of decision 2 is no longer a `RunError`. The two are sibling classes that extend `Error`, each with the same `failures` and the same form of message, and each with the operational mark of `@zukhruf/errors`, which only a class with no subclass takes. A `catch` that handles both names both. The line that the bin prints does not change. `OwnDocumentError` is in the bin's list of classes beside `RunError`, so the bin prints its whole message; `report` of `@zukhruf/errors` would leave the middle out of a message of more than 10,000 characters, which a run reaches at about 50 failed queries.

Changed 2026-12-26 (#10801, 1911393), the change of #10155 above: the message of a `RunError` or an `OwnDocumentError` lists the first 20 failed queries of each system and the count of the rest, so 50 failed queries no longer make it longer than 10,000 characters. The bin still prints the whole message. `failures` holds every failed query, and `run --json` and `repro --json` give every one with its reason.

Changed 2026-12-26 (#10155, fc273b1), the two changes above: the bin has no list of classes any more. It prints a `RunError` and an `OwnDocumentError` by `report` of `@zukhruf/errors`, which cuts the middle out of a message of more than 10,000 characters.

Decision-makers: Ezz, on failing the query when its own document comes back (2026-12-24); the main session, on the rest from the evidence below.

In a collection whose queries are documents of its corpus, such as a duplicate-question collection, the best match of a query is the query itself. The collection says so with `ignoreIdenticalIds`, and the score stage and the judge's pool drop the query's own document ([ADR 0002](./0002-a-declared-evaluation-is-evaluations-and-comparisons-run-by-a-runner-that-only-orders-public-pieces.md), #7845). `Runner.answer` held the flag and the query's id, but asked the system with `topK` and the signal alone, so the system retrieved the document and scoring dropped it later. In agent-backlog's `duplicate` collection it was in the answer of 23 of 23 dev queries, at rank 1 in nearly all. It cost three things:

- a place of the result: a system that pins 10 results was scored on 9, against 10 of a system that runs 100 deep;
- a place in each window of a fusion;
- one document of each paid rerank.

The leaders with a rule for it:

| Tool                                                                                                                                                                                                                                                                        | Where the own document leaves                                                                                                                                                  | Is its place filled                   |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------- |
| BEIR, [dense exact search](https://raw.githubusercontent.com/beir-cellar/beir/main/beir/retrieval/search/dense/exact_search.py) and [BM25](https://raw.githubusercontent.com/beir-cellar/beir/main/beir/retrieval/search/lexical/bm25_search.py)                            | at retrieval: it asks for `top_k + 1` and skips the query's id; [scoring](https://raw.githubusercontent.com/beir-cellar/beir/main/beir/retrieval/evaluation.py) drops it again | yes                                   |
| BEIR, [multi-GPU search](https://raw.githubusercontent.com/beir-cellar/beir/main/beir/retrieval/search/dense/exact_search_multi_gpu.py)                                                                                                                                     | before retrieval: it takes every query's id out of the corpus, then asserts that no result holds the query's own id                                                            | yes                                   |
| MTEB, [one stage](https://raw.githubusercontent.com/embeddings-benchmark/mteb/4a52107874781e69bf4902aa941412b19f4857ef/mteb/abstasks/retrieval.py)                                                                                                                          | it searches `top_k + 1` and drops the document at scoring                                                                                                                      | yes                                   |
| MTEB, reranking (the same file)                                                                                                                                                                                                                                             | before the cut to the rerank window: "scoring drops a query's own id, so it must not take a slot here"                                                                         | yes                                   |
| [Anserini](https://raw.githubusercontent.com/castorini/anserini/b274fa279a7a0c2e7083ec2e213953cbda56675a/src/main/java/io/anserini/search/BaseSearcher.java) and [Pyserini](https://raw.githubusercontent.com/castorini/pyserini/master/pyserini/search/lucene/__main__.py) | when the final list is written (`-removeQuery`, `--remove-query`)                                                                                                              | no: one place of the 1,000 they fetch |

(Read for #10026. BEIR's FAISS search has no rule at retrieval, only the drop at scoring. No leader read gives its retriever a filter.)

## Decision

1. **Under `ignoreIdenticalIds`, `Runner.answer` gives the retriever `filter: { field: 'source', operator: '!=', value: <query id> }`.** `source` is the document a passage comes from, so the filter leaves out every passage of the document. Without the flag the call holds no `filter`. Leaving out the query itself is a fact of the test collection and not of one host, so it passes the zero-consumer test.
2. **An answer that still holds the document fails its query at once.** The system did not give the filter to each of its retrievers, and asking again cannot mend that. The other queries still run, and the run ends in an `OwnDocumentError`, a `RunError` that names the system, the query and the document. No run file is written, so no score of fewer places than another system's passes in silence. BEIR's multi-GPU search asserts the same. The failure is marked on the outcome (`ownDocument`) because a class does not cross from a worker (ADR 0004).
3. **The score stage and the pool keep their drop**, as BEIR drops the document at retrieval and at scoring: a comparison can score a run of an older revision, which holds the document.
4. **The run stage's definition holds `ignoreIdenticalIds`**, as the score stage's does: the flag now changes what a run holds, so a change of it makes the run stale.

## Considered Options

- **Ask for `topK + 1` and drop the document in the runner, as BEIR and MTEB's first stage do.** It fills the final list only. The document keeps its place in each window of a fusion and in a paid rerank, a system that pins its own `topK` ignores the extra one, and a document indexed as several passages takes more than one place. MTEB's rule for reranking, out before the window, is the one that holds for a system with stages, and in `@zukhruf/retrieval` a filter does that: `FusionRetriever` and the rerankers hand it to each retriever they ask.
- **Drop the document from the answer and go on, or only note it.** The scores would still compare 9 places with 10.
- **Take every query's document out of the corpus, as BEIR's multi-GPU search does.** In a duplicates collection the document of another query can be an answer.
- **An option that turns the check off.** A system that cannot filter can ask its source for one more and leave the document out before its own fusion or rerank.

## Consequences

- Every system of a collection that sets the flag must give the call's `filter` to each retriever it asks. One that reads `topK` alone now fails.
- The runs of such a collection change, and the scores, comparisons and pools after them. A pool can gain pairs that no one graded, which a paid judge fills.
- The run stages of every collection are stale once, for their definition. The runs of a collection without the flag do not change.
- The filter leaves the document out of the answer, not out of BM25's word statistics.
- The runner proves only that the document is not in the answer. A system that drops it after its own window looks the same as one that filtered.

## Confirmation

- `packages/run/src/runner.test.ts`: at depth 2, a fusion of two retrievers over `q1`, `d1`, `d2`, `d3` answers query `q1` with `d1` and `d2`; an answer that holds `q1` fails the query after one retrieve, and its run is an `OwnDocumentError` that names the three; without the flag the call holds no filter and `q1` keeps its place.
- `packages/stages/src/root.test.ts`: a run made with the flag false is stale for its definition once the flag is true, and stays up to date when it is not.
