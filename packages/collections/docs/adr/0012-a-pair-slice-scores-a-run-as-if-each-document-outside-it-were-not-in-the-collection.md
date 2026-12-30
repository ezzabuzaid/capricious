# A pair slice scores a run as if each document outside it were not in the collection

Amended on 2026-12-30 (#12047) for decisions 4, 6 and 8: a refusal of this package is no longer a `RefusedDataError` but a class of its own under `RefusedCollectionError`. A column that a file lacks is a `MissingColumnError`, columns that are not of the collection's files are an `OtherColumnsError`, and a value of another type or that no row has is a `SliceValueError`. `EmptySliceError` stays outside the family ([ADR 0013](./0013-a-refusal-is-a-class-for-each-next-step-under-one-family-and-a-host-throws-its-own.md)).

Amended on 2026-12-27 (#11597) for decision 4: `EmptySliceError` is a leaf of its own under `ErrorScope('@capricious/collections')`, and no longer a `RefusedDataError`. As a plain subclass it had no brand of its own, so a host that holds two copies of the package, such as one from `src` and one from `dist`, did not recognise the error of the other copy, and took an empty slice for a mistake. `RefusedDataError` is a leaf, and [errors ADR 0005](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/errors/docs/adr/0005-a-class-with-subclasses-is-an-abstract-family-and-only-a-leaf-is-thrown.md) allows no subclass of a leaf. The two also differ in kind: an empty slice is a fact of the data, and a refusal is a mistake. A host that caught `RefusedDataError` for both now names both. The text of decision 4 below is kept.

Status: Accepted 2026-12-27 (backlog #11597). It adds a member to the `Layout` of [ADR 0011](./0011-one-row-format-reads-and-writes-the-row-of-a-query-and-of-a-document.md).

Decision-makers: Ezz, on 2026-12-27 by dialog: "Start #11597 now" and "Approve as shown" for `slices` and `new PairSlice({ name, query, document })`. The implementer session of this change, on the inner shape: `readColumns`, `PairSlice.of` and `SlicedCollection`.

A dataset can publish a fact of each row beside its text ([ADR 0010](../../../datasets/docs/adr/0010-a-subset-declares-the-extra-fields-of-its-queries-as-features.md) and [ADR 0014](../../../datasets/docs/adr/0014-a-corpus-declares-the-extra-columns-of-its-documents-once-for-the-subsets-that-share-it.md) of `@capricious/datasets`). agent-backlog's search for duplicates has one, `proven`: whether the text of a ticket is known to be the text on the day it was filed. A text that is not proven can hold words that were written later, such as "closed as a duplicate of". So its owner wants two numbers: one for all pairs, and one for the pairs whose two texts are proven. No layout gave a column that is not a text, and nothing could score a part of a collection.

What the second number means is not obvious. A pair has no score: a measure scores the list of a query. So a filter on pairs must say what happens to a query, to a grade and to a document in a list. The research computed eight readings on the stored files of that evaluation, 65 runs and 868 judged pairs of 23 queries, with nDCG@10 of the best system, a middle one and a weak one:

| Reading                                                                                    | Queries | Judged pairs | Best  | Middle | Weak  |
| ------------------------------------------------------------------------------------------ | ------- | ------------ | ----- | ------ | ----- |
| A: all pairs, no slice                                                                     | 23      | 868          | 0.803 | 0.720  | 0.104 |
| B: a query that is not proven leaves; its list and its grades stay whole                   | 8       | 313          | 0.857 | 0.837  | 0.263 |
| C: as E, but a document that is not proven stays in the list as not relevant               | 6       | 129          | 0.879 | 0.877  | 0.267 |
| D: as E, but each document with no grade leaves the list too (a condensed list)            | 6       | 129          | 0.917 | 0.938  | 0.409 |
| **E: a query, and a document of the list and of the qrels, that is not proven leaves**     | 6       | 129          | 0.917 | 0.938  | 0.310 |
| F: the queries whose known pair is proven on both sides; their lists and grades stay whole | 4       | 151          | 0.980 | 1.000  | 0.329 |
| G: every query; a judge's grade of a pair that is not proven leaves, with its document     | 23      | 198          | 0.967 | 0.957  | 0.705 |
| H: as G, but such a document stays in the list as not relevant                             | 23      | 198          | 0.676 | 0.619  | 0.105 |

The leading tools:

| Leader                    | What it does                                                                                                                                               | Source                                                                                              |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| TREC-COVID                | Residual collection: documents with a property (already judged) are "conceptually removed from the collection before scoring", from the runs and the qrels | [overview](https://arxiv.org/pdf/2104.09632), [data page](https://ir.nist.gov/trec-covid/data.html) |
| ir_datasets               | A subset is a named dataset with filtered queries and qrels                                                                                                | `datasets/trec_robust04.py:55`                                                                      |
| BEIR                      | Removes a document from the results before every measure (`ignore_identical_ids`)                                                                          | `retrieval/evaluation.py:75`                                                                        |
| TREC Robust 2004          | One run, four means, over sets of topics. A topic was dropped "due to having no relevant documents"                                                        | [overview](https://trec.nist.gov/pubs/trec13/papers/ROBUST.OVERVIEW.pdf)                            |
| TensorFlow Model Analysis | A slice is declared in the config of the evaluation, by the key and the value of a feature                                                                 | `proto/config.proto:154`                                                                            |
| Zeno                      | A slice is a name and predicates on columns, and its result is a metric and a `size`                                                                       | `classes/slice.py:23`, `:30`                                                                        |
| Inspect                   | A sample that lacks the key of a group is an error                                                                                                         | `scorer/_metrics/grouped.py:85`                                                                     |
| trec_eval                 | `-J` removes the documents with no grade, and its help says "DO NOT USE, unless you really know what you're doing"                                         | `trec_eval.c:69-75`                                                                                 |

No tool that was read slices by a property of both sides of a pair. The closest is TREC-COVID, whose reading is E.

## Decision

1. **`PairSlice` is reading E.** `new PairSlice({ name: 'proven', query: { proven: true }, document: { proven: true } })` names the value of one or more columns of each side.
   - A query whose row does not match leaves the slice.
   - A document whose row does not match leaves the qrels and every run before any measure reads them, so the next document moves up a rank.
   - A document that matches and has no grade stays, and counts as not relevant, as on the whole collection.
   - A query that keeps no relevant pair (a grade of 1 or more, trec_eval's level) has no value. It leaves the mean and is counted. No caller gives another level: the qrels of a binary collection hold 0 and 1, also after a judge's grades are put on its scale, and a graded one declares no level. When a measure asks a higher level, `RetrievalEvaluator` scores a query with nothing at that level 0 and keeps it in the mean, on a whole collection and on a slice.
   - A null is not a match, since it means "not known". A row is counted as unknown when a null alone decides it, as SQL's `AND` reads a null: a row with another value in another column does not match, whatever the null would be.
2. **It is a class beside `RetrievalEvaluator`, not an input of it.** `slice.of(collection, columns)` gives a `SlicedCollection`, whose `evaluate(runs, measures)` hands the narrower collection and runs to the same `RetrievalEvaluator`. So a slice is a smaller collection, as in ir_datasets and TREC-COVID, and the scorer has one rule. The sliced qrels are not public: a caller that scored a whole run on them would get reading C with no error.
3. **It copies no measure.** `Unjudged` of `@zukhruf/evals/ranking` in the list of measures says how much of a run's top k in the slice has no grade. A removal pulls documents from below the pool into the top, so this share can be higher in a slice: 9% of a top 10 on average in the research, against 1% on all pairs.
4. **`counts` is on every `SlicedCollection`**: the queries that are scored, of how many, without a relevant pair and unknown; the judged pairs, of how many, and the relevant ones; the documents that match, of how many, and the unknown ones. A slice with no query to score is an `EmptySliceError`, a class of its own under `RefusedDataError`, since no measure has a mean over nothing. Its message has the counts of what matches: `1 of 4 queries match, and 1 of 5 documents`. The rows have the values and this collection has no relevant pair of them, so it is a fact of the data, and a host can report it. Any other refusal of `of` is a mistake, so a host catches this class alone and asks nothing before it calls `of`.
5. **`Layout` gets a required member, `readColumns(fileSystem, { queries, documents })`.** It gives the value of each named column by the id of its row, a string, a boolean or null, and no text. It reads the files of `readTopics`, by the same rules for the id. `MtebLayout` decodes only the columns that it needs of a Parquet file.
6. **A column that a file lacks is a `RefusedDataError` that names both, before any value is read**, as in Inspect. In a Parquet file the schema decides, so a column whose every value is null is there. A JSON Lines file has no schema: a field is there when one row has it, and another row that lacks it has a null, as Hugging Face datasets reads it. A JSON Lines file with no row, as one shard of a corpus can be, lacks no column: it is read as no rows, as `readTopics` reads it. A file whose rows all lack the column is refused, whatever the other shards hold. JSON has booleans and strings, so `BeirLayout` and `JsonQrelsLayout` read such columns as they are.
7. **The constructor refuses what needs no data**, with a `RangeError`: a name that cannot be the name of a folder, a side with no column, and `_id` or `id`, which a layout reads as the id of a row. Whether the rows have a column is in the files, so `readColumns` refuses that.
8. **`of` refuses columns that are not of the collection's files**, with a `RefusedDataError`: documents that are not those of the corpus, a query of the collection with no row, and a value of another type than the slice names, such as the string "true" in one JSON Lines row for `true`. Each would give a number with no word. When a slice is empty, a value that no row of its side has is refused too, and the message names the value, the column and how many rows were asked: a misspelled value would else read as a slice that is empty in fact. It is asked of every row that the layout gives, not of those of the collection alone, so a value that only a query of another split has leaves an `EmptySliceError`. Inspect refuses a sample that lacks the key. `min_slice_size` of TensorFlow Model Analysis leaves a slice out for its size, which says nothing of a value that no example has, so the strict reading stands. The columns can have more queries than the collection: BEIR keeps the queries of every split in one file, and a collection that no one graded is scored on its judged queries alone.
9. **`membership(pair, columns)` says of one judged pair whether it is inside, outside or unknown**, whatever its grade. A judge's agreement with people is a count of pairs, so it is split by the pair, and a query that `of` leaves out of the scores still has its pairs there. It refuses a value that no row of a side has, in the words of `of`: both match rows through one method, which holds that check, so no pair is called outside a slice that has a typo.
10. **`toJSON()` gives the name and the columns with their values**, sorted by name, so two declarations of one slice are one definition. The slice changes no `toJSON()` and no `columns()` of a layout, so it is in no key of a held-out split (ADR 0011, decision 7).

## Considered Options

- **Reading B.** Half of the pair is still not certain.
- **Reading C.** It is what a filter of the qrels file alone gives, so it is the easy mistake. It punishes a system for a ticket whose text is not certain, also when it is a true duplicate: 27% of a top 10 then has no grade, against 1% under A.
- **Reading D.** It gives the same order of the systems as E, but favours a system that was not pooled, and `trec_eval` warns against it: the weak system gets 0.409, not 0.310. A caller who wants it writes `judgedOnly: true` in a measure.
- **Reading F.** It leaves 4 queries, on which no two of the 65 systems can be told apart.
- **Reading G.** A query that is not proven keeps only its known answer, so finding it at any rank is a high score: the weak system goes from 0.104 to 0.705.
- **Reading H.** A fair lower bound for "what if each uncertain grade is wrong", which nobody asked. It has the fault of C.
- **A slice as an option of `RetrievalEvaluator`.** Each evaluator would need the columns, and the counts are of the collection, not of a list of measures.
- **A slice by the query alone.** No caller has one, so both sides are required.
- **The columns through a `RowFormat` of the host.** A format gives a text and is in `columns()`, so a slice would make each run and each grade of the collection stale.
- **An empty slice for a value that no row has.** A final record of a host would then say that no pair is relevant, where the declaration has a typo.
- **A null for a column that the file lacks.** A misspelled name would then be a slice with no query, or a smaller one with no word.

## Consequences

- A layout of a host's own has to give `readColumns`: it does not compile without it. No such class is known in the repos that use this package.
- The value on a slice is higher or lower because the list changed, not only because the queries did. Compare systems inside one slice, never a slice with the whole.
- A value that is right and that no row has yet is refused too, such as `proven: true` where the queries of a split are a file of their own and none is proven. The host drops the slice until a row has the value.
- A slice can hold few queries. The numbers above rest on 6 of 23, and on them the best system cannot be told from 59 of the other 64. With 5 queries or fewer, no two-sided sign-flip test can reach p < 0.05.
- A document of a run that the corpus lacks leaves the run, since no row says that it matches. A run of an older corpus can hold one.
- The rule that takes documents out of a run is in two places, `RetrievalEvaluator` and `SlicedCollection` ([the copy ledger](../copied-code.md)).

## Confirmation

- `src/pair-slice.test.ts` scores a small collection with and without the slice, with values worked out by hand, and fails for each of the readings B, C and D. It checks an empty slice, a value that no row has, each count, a null on each side, a query with no relevant pair, two slices of one collection, a measure of level 2, the membership of a pair, also with a value that no row has, and each refusal.
- `src/read-columns.test.ts` reads and refuses columns through `BeirLayout`, `JsonQrelsLayout` and `MtebLayout`, over JSON Lines and Parquet.
- The built package gives the numbers of reading E on the files of the research: 0.917, 0.938 and 0.310 over 6 queries, 129 judged pairs and 7 relevant ones.
