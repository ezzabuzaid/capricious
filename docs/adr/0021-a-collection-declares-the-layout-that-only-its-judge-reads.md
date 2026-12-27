# A collection declares the layout that only its judge reads

Superseded in part on 2026-12-27 (#11345) for decision 5 and for the second consequence: a layout names the columns that it reads in `columns()`, apart from its `toJSON()`. The definition of each stage that renders a prompt holds those of the `judgeLayout`, as `judgeColumns`, when they are not the default ones, so a change of the column is in the definition ([ADR 0011 of collections](../../packages/collections/docs/adr/0011-one-row-format-reads-and-writes-the-row-of-a-query-and-of-a-document.md)).

Superseded in part on 2026-12-27 (zukhruf #11270) for the name of a layout in the consequences. `HfDatasetLayout` of `@zukhruf/evals` is `MtebLayout` of `@capricious/collections` now ([ADR 0010 of collections](../../packages/collections/docs/adr/0010-a-test-collection-is-a-package-of-its-own-above-the-scorer.md)). Its `toJSON()` still does not name the columns that it reads.

Status: Accepted 2026-12-27 (backlog #10429).

Decision-makers: Ezz, on the declaration, its name and its place (2026-12-27, by dialog through the coordinating session of agent-backlog); the implementer session, on where the refusal is and on the types.

The systems and the judge read one text of a query and of a document: the one that the collection's layout reads. That is wrong when the text that a search system meets says what the judge should decide alone. agent-backlog's duplicate search is such a collection: a ticket is searched as it stands today, and its text can hold a note that names its duplicate, written after someone found it. The judge must read the ticket as it was filed. A second collection file over the filed texts does not do: its runs would be another collection's, and its judge would grade the pool of systems that searched another text.

The leaders keep one row with several texts, and each reader names its own. A TREC topic has a title, a description and a narrative: a system searches the title, and the assessor reads the narrative. ir_datasets gives a record all three fields, and its default text is the title. MTEB reads the instruction of a query from a second config of the same dataset.

## Decision

1. **`CollectionLoader` takes an optional `judgeLayout`, `(split) => Layout<JudgedQuery>`.** It reads the same file system as `layout`: the same row, another column. It is the collection's, as the loader is the one object that owns a split's files and layouts ([ADR 0012](./0012-a-collection-loader-composes-its-file-system-its-layout-and-its-grades.md)). The loader reads it with `readTopics`, so a judge never gets a grade of people.
2. **Every prompt of a judge is rendered from it.** That is the judge and judge-check stages, the agreement, a check, and the filling of holes in `score`, `confirm`, `qrels` and a smoke run. Each loads its split with `loadForJudge` (`packages/declarations/src/load-collection.ts`), which gives the split and its `judgeTopics`. With no `judgeLayout` they are the collection's own topics.
3. **Which pairs are the collection's is the collection's to say.** The pool, the membership of a graded pair and the scores read `layout`. `JudgedCollection` and `UngradedTopics` of `@capricious/assessor` have `judgeTopics` as a required field of its own, so a caller cannot leave out which text the judge read.
4. **A `judgeLayout` that lacks a query or a document of its split is refused whole.** `loadForJudge` compares the two and throws a `DeclarationError` of the collection's file before a prompt is rendered. A stage loads its split only after the systems before it have run, which can call a paid model too. So each pass of a command asks for the refusal before its first stage (`refuseGaps` in `packages/stages/src/root.ts`), for each stale `judge` and `judge-check` stage of its plan: every stage that reads a judge's grades has the one that writes them there, and one that is up to date has no gap. A `run` plans no such stage and pays no read. `plan` asks for it on its own steps, and `run --limit`, which has no plan, for each split that it scores.
5. **It is in the definitions of the stages that render a prompt, as `judgeLayout`: its `toJSON()`.** Those are the judge, judge-check, agreement and check stages, and the score and confirm stages of an evaluation with a judge. It is in no run's definition and in no key of a confirmation record, as no system reads it. A collection that declares none has no such key, so its definitions stay as they were, and each stored grade keeps its request.

## Considered Options

- **On the evaluation.** Two evaluations that share a collection, a split and a judge share one judge stage and its grades ([ADR 0002](./0002-a-declared-evaluation-is-evaluations-and-comparisons-run-by-a-runner-that-only-orders-public-pieces.md)), and could then name two texts for one grade.
- **On the judge.** A judge grades many collections, and a check asks one judge about several, so its file would name the columns of each.
- **A record with both texts, whose `query` is the judge's.** `JudgedQuery` allows it for a query, and a document has no such field; a system would also get the text that it must not read.
- **A refusal at the first pair whose text is missing.** The pairs of a later pool would find the gap after others were paid.
- **`judgeLayout: null` in the definition of a collection with none.** It makes the judge stages of every root stale for an option that they do not use.

## Consequences

- The line is in the collection's file, and that file is in the code of each of its run stages. So to add or edit it makes the runs of that collection stale once, though their definitions stay.
- A layout whose `toJSON()` does not name the columns that it reads, such as `HfDatasetLayout`, gives one description to two of its columns. A change of the column is then seen by the code of the collection's file, not by the definition.
- To declare it for a collection that a judge graded makes each grade whose text changed a hole again: the judge is paid for it again.
