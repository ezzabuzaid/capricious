# A slice of a collection is scored beside the whole and decides nothing

Status: Accepted 2026-12-27 (backlog #11597). It adds to [ADR 0002](./0002-a-declared-evaluation-is-evaluations-and-comparisons-run-by-a-runner-that-only-orders-public-pieces.md) (the files of a score, a comparison and a report) and to [ADR 0007](./0007-a-decision-confirms-one-change-once-on-a-held-out-split.md), point 4 (what a record holds).

Changed 2026-12-28 (#11644, Ezz gave the go on 2026-12-28), decision 2: the file of a system is the file of `systems/` that exports it, as its default export, by a name, or as a value of an object that it exports. Before, only a default export counted, so an added slice ran again each system of an exported object, such as a grid. Only a system that no file of `systems/` exports is keyed by the evaluation's file.

Decision-makers: Ezz, on 2026-12-27 by dialog: "Start #11597 now" and "Approve as shown". The implementer session of this change, on where the columns are read, on a slice with no query to score and on the form of the files.

A dataset can publish a fact of each row beside its text. agent-backlog's search for duplicates has one, `proven`: whether the text of a ticket is known to be the text on the day it was filed. A text that is not proven can hold words that were written later, so its owner wants two numbers: one for all pairs, and one for the pairs whose two texts are proven. An evaluation had one collection and one list of scores, and nothing in a root could name a part of it. [ADR 0012 of collections](../../packages/collections/docs/adr/0012-a-pair-slice-scores-a-run-as-if-each-document-outside-it-were-not-in-the-collection.md) decided what the number is: the evaluation's own measures on the part of the collection whose query row and document row both match. This record decides where it is declared, what it makes stale, what is printed and what it may decide.

The number is weak. On the stored judging of 2026-12-24 (65 systems, 23 queries) the slice rested on 6 queries and could not tell the best system from 59 of the other 64. On the judging of 2026-12-27 (69 systems, 28 queries) it rests on 10, and 22 systems share its best nDCG@10. Its level is no level of the whole split either: it was up to 0.27 higher only because documents left the lists.

| Leader                    | What it does                                                                                                          | Source                                                                   |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| TensorFlow Model Analysis | Declares a slice in the config of the evaluation, by the key and the value of a feature                               | `proto/config.proto:154`, `:234`                                         |
| Zeno                      | A slice is a name and predicates on columns, and its result has a `size`                                              | `classes/slice.py:23`, `:30`                                             |
| MTEB                      | Gives a subset scores of its own beside the others                                                                    | `abstasks/abstask.py:271`                                                |
| TREC Robust 2004          | One run, four means, and a topic with no relevant document is left out                                                | [overview](https://trec.nist.gov/pubs/trec13/papers/ROBUST.OVERVIEW.pdf) |
| TREC-COVID                | Removes documents by a property from the runs and the qrels before the scoring                                        | [overview](https://arxiv.org/pdf/2104.09632)                             |
| Inspect                   | A sample that lacks the key of a group is an error                                                                    | `scorer/_metrics/grouped.py:85`                                          |
| trec_eval                 | Slices nothing itself: `-q` prints each query, and the mean is over the queries that the qrels file and the run share | `trec_eval.c:69-75`                                                      |

## Decision

1. **An evaluation declares `slices`**, a list of `PairSlice` of `@capricious/collections`, as the config of TensorFlow Model Analysis does. The loader refuses a value that is not one, two slices of one name, and a name that no system could have, as a slice names a folder.
2. **Only what computes a slice holds it.** The definition of the score stage holds each slice's `toJSON()`, and so do those of a past run's score, of a confirmation and of a judge's agreement; a comparison's holds the names. With no slice there is no key, so such an evaluation keeps the definitions that its lock holds. The definitions of a run, a judge and a judge check hold none, and neither does the key of a held-out split. So a slice that is added, changed or removed runs the score again and what reads it, and asks no grade again. It runs no system again either, with one exception, which holds for any edit of the evaluation's file: a system that no file of `systems/` exports, such as one that the evaluation's file builds itself, is keyed by the evaluation's file. An edit of a slice makes the runs of such a system stale, those of a held-out split too, and they run again. If such a system then finds other documents, the judge has new holes to grade.
3. **The columns are read through the layout that systems read**, not through `judgeLayout`, though `proven` describes a text that only the judge reads. The rows that are scored are those of `layout`: a `judgeLayout` can read other files and more rows ([ADR 0021](./0021-a-collection-declares-the-layout-that-only-its-judge-reads.md)), and an evaluation with no judge has none. A column belongs to a row, whichever of its texts a layout reads.
4. **The whole split comes first.** The score stage writes and prints it as with no slice. Then it scores each slice into `scores/<evaluation>/<split>/slices/<slice>/`: a scores file and a coverage file for each system, in the form of the whole, and `counts.json`, how much of the split the slice holds.
5. **A slice with no query to score is a result, not an error.** Its files hold the line that names the run and no measure, which `TrecRes` reads as a run with no value, its `counts.json` holds the reason with the counts of what matches, and the stage ends well. That is the `EmptySliceError` of `PairSlice.of` and nothing else: a stage calls `of`, catches that class and gives its message. As an error it would keep `compare` and `report` from the whole split, so a description would decide. A slice that names a column that the files lack, a value of another type, or a value that no row has is a mistake of the declaration, also when the slice has no relevant pair: the stage fails after the whole split is written and shown, in one line that names the evaluation and the slice. A confirmation fails before its record is written, so the split is not spent, and no final record holds a typo as the reason of a slice.
6. **`score` prints the counts, then the table with the coverage of each system.** With 5 queries or fewer a line says that no two systems can be told apart at 0.05: the least p of a two-sided sign-flip test is 2/2^n, 0.0625 at 5 and 0.031 at 6.
7. **`compare` and `report` give each change's difference on the slice, with no p, no interval and no verdict.** A tested slice would join the family of tests that the design corrects. The verdicts file holds them under a key of its own, `slices`, beside the keys of `JsonVerdicts`, and no other byte of it changes.
8. **A judge's agreement is counted by slice**: of the known pairs that were checked, how many the judge graded as people did, inside the slice, outside it, and where a null leaves the pair unknown. A pair is counted here also when its query has no score, since no list changes. A slice that no known pair is in has its counts, `0 of 0 pairs in it`. A value that no row has is the mistake of decision 5 here too: the stage fails in the line that `score` gives, after the agreement of every pair is written and shown.
9. **A slice is no part of a decision.** It is no pass mark and no part of a rule, and it is not in the hash of the declaration: with it there, a slice that is added later would turn a confirmed split into one that another declaration spent. `confirm` writes each declared slice into the record under `confirmation.slices`, as it was declared, with its counts and the means and differences of the rule's measures. A record with no such key was confirmed with no slice. So a slice that is added later cannot pass as one that was declared before, and it has nothing to run on, as a confirmed split has no stage.

## Considered Options

- **`slices` on the collection.** On agent-backlog's root it would make 69 runs and the judge stage stale. `judgeLayout` is there because two evaluations share a judge stage; a score stage is not shared.
- **A second evaluation or collection file for the slice.** It has runs of its own and another judge stage, so the judge is asked again.
- **An option of a measure.** A measure sees grades and no rows.
- **The refusal of an empty slice as the error of the score stage.** See decision 5.
- **A question before `of`, whether the slice has a relevant pair.** It answers in place of `of` and drops its refusals: a mistyped value and a row of another type both read as an empty slice.
- **A p-value on the slice, in the family of the comparison.** It would make each correction of the whole split stricter for a number that describes.
- **The slice in the hash of the declaration.** See decision 9.

## What stays out

Anything that changes what the judge is asked or what the pool holds; judging the documents of a slice that no one graded; a pass mark on a slice; condensed lists, which favour a system that was not pooled, and which a root can already write as `judgedOnly: true` in a measure. A smoke run (`run --limit`) scores no slice: its means are not a result.

## Consequences

- `score` runs each measure once more for each slice, on runs that it has read already.
- The files of a slice that is no longer declared stay until `capricious prune` deletes them, as those of a dropped system do ([ADR 0020](./0020-capricious-prune-deletes-the-free-outputs-that-no-declaration-derives.md)).
- An older `capricious` cannot show a record that has slices, as it refuses a key that it does not know; it still counts the record, so the split stays spent.
- Two evaluations that share a judge can give one name to two slices. The agreement then names each with its evaluation.

## Confirmation

- `packages/cli/src/slices.test.ts` runs the bin on small roots: the refusals, an empty slice in a score, in an agreement and in a record, the definitions and files of an evaluation with no slice against those of the code before, what is stale after a slice is added, changed and removed, each printed form, a record with a slice, and a record that the code before slices wrote.
- The built packages give, on agent-backlog's judging of 2026-12-27, 10 of 28 queries, 254 of 1,140 judged pairs and 12 relevant, and the judge's agreement on 8 of 8 known pairs in the slice and 11 of 21 outside it.
