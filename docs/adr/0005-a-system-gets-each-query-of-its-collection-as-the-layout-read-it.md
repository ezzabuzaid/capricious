# A system gets each query of its collection as the layout read it

Superseded in part on 2026-12-27 (#11345) for a name: `QueryFormat` is `RowFormat` of `@capricious/collections` ([its ADR 0011](../../packages/collections/docs/adr/0011-one-row-format-reads-and-writes-the-row-of-a-query-and-of-a-document.md)).

Superseded in part on 2026-12-27 (zukhruf #11270) for the package that decision 6 names. `DepthPool`, `Topics`, `TestCollection`, `Layout` and `QueryFormat` are of `@capricious/collections` now, not of `@zukhruf/evals`, and the scorer that takes a `TestCollection<unknown>` is its `RetrievalEvaluator`, in place of `RelevanceEvaluator` ([ADR 0010 of collections](../../packages/collections/docs/adr/0010-a-test-collection-is-a-package-of-its-own-above-the-scorer.md)). The pool and the scorer still read ids only.

Status: Accepted 2026-12-14 (backlog #8168, step 2; step 1 is `@zukhruf/evals` ranking ADR 0019, zukhruf 703fbf91).

Changed 2026-12-27 (#10429, [ADR 0021](./0021-a-collection-declares-the-layout-that-only-its-judge-reads.md)): the `{query}` of decision 4 is the information need of the query as the judge's layout reads it, when the collection declares a `judgeLayout`. The systems still get the query of `layout`.

Changed 2026-12-25 (#9203): the message `{ kind: 'query', query: id }` of decision 3 is gone. The main thread calls the worker's method `answer` over `@zukhruf/rpc`, and the query id is the call's one parameter (`packages/run/src/protocol.ts`). The rule of decision 3 holds: only the id crosses, and the worker looks the query up in its own topics (`packages/run/src/serve.ts`).

Changed 2026-12-18 (#9220 step C2): `Runner.run` is gone. `InThread` and `OnWorkers` of `@capricious/run` ask each query, and pass it unchanged to `Runner.answer`, so decision 2 holds through that one path.

Decision-makers: Ezz, on the shape (2026-12-14, "build it now" and "go on the shape" of the #8168 design); the implementer session of step 2, on the rest from the evidence below.

A query of `@zukhruf/evals` was one string, so a host whose system searches with more than the text kept the rest in a side file. Meddit's evidence search takes a question, its keywords and a PubMed query: its Capricious host stored the question as the query text and joined the bundle back from `data/<collection>/bundles.jsonl` by the question. Since ranking ADR 0019, `Topics<Q>`, `TestCollection<Q>` and `Layout<Q>` are generic over the query, and a `QueryFormat<Q>` reads and writes one row of `queries.jsonl`; the default `TextQuery` reads the `text` of a row as before. The leaders keep a query as a record typed per collection that the system reads whole, while scorers read ids only: ir_datasets' `queries_cls()`, MTEB v2's query columns, PyTerrier's query frame that every transformer merges back. The design and its sources are in the #8168 research (`structured-queries-8168.md`, "Design" and "Leaders").

## Decision

1. **A system takes the queries of its collection's layout.** `System<Q extends QueryType = string>` gets `Topics<Q>` and returns `Retriever<Q, Passage, RankedPassage<Passage>>`; `Evaluation<Q>` declares a `CollectionLoader<Q> | TopicsLoader<Q>` and systems of that `Q`. `QueryType` is `@zukhruf/retrieval`'s, a string or a `QueryBundle` (`query`, `keywords`, `customEmbeddings`), so a host's record that is a bundle, such as Meddit's `ArticleQuery`, reaches the retriever with no adapter. The default `string` keeps every declaration that writes `satisfies Evaluation` as it is. **Caller-visible: the types `System`, `Evaluation`, `CollectionLoader`, `TopicsLoader`, `LoadedCollection` and `LoadedTopics` take a query type.**
2. **The runner passes the query unchanged.** `Runner.run<Q>(topics, systems)` and `Runner.answer<Q>(topics, retriever, [id, query])` call `retrieve(query)` with the value of `topics.queries`, a string or the record.
3. **A worker reads the query from its own topics.** The main thread posts the query id only (`{ kind: 'query', query: id }`), and the worker looks it up in the topics it loaded itself, as it builds its own system from them (ADR 0004). A record crosses no thread boundary, so it need not survive `structuredClone`, and the message is the same size for every collection.
4. **The judge's `{query}` is the query's information need.** `RubricJudge.prompts` takes `Topics<JudgedQuery>`, `JudgedQuery` being `string | { readonly query: string }`: the string itself, or the record's `query`, the field that `@zukhruf/retrieval` ADR 0013 names for whatever reads meaning (rerankers, language models). A string query renders the same prompt as before, so every request hash of a judgments file stays the same, and a record whose `query` is that string sends the same request too. `@capricious/assessor` declares the structural type rather than depend on `@zukhruf/retrieval`, whose `needOf` is not exported.
5. **The bin passes queries on and reads none.** It loads a declared evaluation as `Evaluation<QueryType>`: it hands each loaded query from the collection to the system and to the judge, which is true of any declared `Q`. A comparison names the systems and measures of an evaluation of any query (`Comparison<E>`'s bound reads only those).
6. **The pool and the scorers read ids.** `DepthPool` and `RelevanceEvaluator` take `Topics<unknown>` and `TestCollection<unknown>` in `@zukhruf/evals`; `answerOnWorkers` takes `Topics<unknown>` too (since 2026-12-15, the ids of the queries to ask, [ADR 0009](./0009-a-run-resumes-from-a-journal-keyed-by-its-stage-fingerprint.md)).

## Considered Options

- **`{ text, metadata: M }`, the #8168 note's shape, as a passage carries metadata.** Each system would need an adapter from it to the retriever's `QueryType`; a record that is the `QueryType` needs none.
- **The worker gets the record in the message.** It works for plain data, but the worker already holds the same topics, and a record with a member that cannot be cloned would fail at the first query instead of never.
- **`HoleFilling` takes `Topics<unknown>`.** It renders each hole's prompt to compare its request, so it reads the information need, and takes the judge's `JudgedQuery`.
- **`@zukhruf/retrieval` as a dependency of the assessor for `QueryType`.** It adds a dependency for one type, and the judge reads only `query`; the structural type accepts every `QueryType`.

## Consequences

- SciFact and every root with string queries change nothing: no declaration, run file or judgment changes, and `capricious qrels scifact-bm25` prints the same bytes.
- A host whose collection reads records declares `Evaluation<ItsRecord>` and writes systems that take the record; its lexical system matches the record's `keywords`, as `SqliteBM25Retriever` does by ADR 0013.

## Confirmation

- `packages/cli/src/config.test.ts`, through the bin on a temporary root: a collection whose `JsonQrelsLayout` reads each row with a host `QueryFormat` into `{ query, target }`, and a system that ranks the record's `target` first, writes a run whose first document of each query is its `target`, on 1 worker and on 2.
- `packages/assessor/src/judging/rubric-judge.test.ts`: a record's prompt holds its `query` and no other field; a string query's request is the hash it had before this change, and a record of the same need sends the same request.
