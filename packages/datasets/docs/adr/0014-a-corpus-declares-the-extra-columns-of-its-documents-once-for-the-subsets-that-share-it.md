# A corpus declares the extra columns of its documents, once for the subsets that share it

Status: Accepted 2026-12-27 (backlog #10430). It amends [ADR 0010](./0010-a-subset-declares-the-extra-fields-of-its-queries-as-features.md) for a feature that its view has no column for.

Decision-makers: Ezz, on 2026-12-27 by dialog: "A Corpus object". He chose it over document features on each subset. The implementer session, for the checks in `DatasetBuilder` and for a corpus that is always a `Corpus`.

A published document was `_id`, `title` and `text`, and the build dropped every other column of the corpus view. A query could have more ([ADR 0010](./0010-a-subset-declares-the-extra-fields-of-its-queries-as-features.md)). agent-backlog's duplicate search needs one more text for each ticket: a system searches the ticket as it stands today, and the judge reads it as it was filed. The ticket as it stands can hold a later note that names its duplicate, and so the answer. `@capricious/collections` can read a document from any column since its [ADR 0011](../../../collections/docs/adr/0011-one-row-format-reads-and-writes-the-row-of-a-query-and-of-a-document.md). The dataset did not publish one.

| Leader                | What it does                                                                                                          | Source                                          |
| --------------------- | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| BEIR, in ir_datasets  | A corpus declares a document class of its own, with the metadata that its rows have beside the title and the text     | `datasets/beir.py:16-26`                        |
| MTEB                  | The corpus keeps each column of its file                                                                              | `abstasks/retrieval_dataset_loaders.py:151-165` |
| Hugging Face datasets | `Features` gives each column of one table its type. The corpus is a table of its own, which several subsets can share | `Features`                                      |

## Decision

1. **A corpus is an object, `new Corpus({ view, features })`, and `Subset` takes it as `corpus`.** A corpus with no features is `new Corpus({ view })`. So there is one way to declare a corpus: a bare `View` and a plain object with the same fields are not taken. The types refuse both, and so does the constructor of `Subset`, since the command runs a declaration with no typecheck. Its line names the subset and says what to write.
2. **The features are the corpus's, not a subset's.** Subsets that share a corpus have one corpus file, and `MtebLayout` refuses a write that names fewer columns than the file has. One object cannot disagree with itself.
3. **A document feature is the feature of ADR 0010.** It has the same types, the same names and the same null for "not known", and it goes through the same class, `DeclaredFeatures`. A name is a column of SQLite and of parquet, and a field of a JavaScript object. `__proto__` is the one name of letters and `_` that such an object cannot hold, and it is refused for both. Only the taken names differ: `_id`, `id`, `title` and `text`.
4. **A document that only a frozen answer still names has the row of the newest release that holds it**: its title, its text and its features. The row is looked up once for each corpus, in the corpus files of all the subsets that share it, so the order of the draft's subsets changes nothing. A feature that this release does not have is null, also when an older release had it: a column that a release dropped does not come back. A document that the view still gives has the values of the view.

   One release can hold the document in two corpora, when it was in two views whose subsets share a corpus now. The corpus that the release declared first then gives the row. When that one does not hold the document, the other corpora follow by the name of the subset that declared each of them first, in the order of their files `corpus/<subset>.parquet`.

   A query differs. It has the values of the first release that holds it, since its answers were given to that text ([ADR 0006](./0006-a-query-joins-the-first-release-whose-build-saw-it.md)). A document is not frozen: each release publishes it as the view has it on that day. The newest release is then the last state of a deleted document.

5. **The lock holds `documentFeatures` beside `features` for each subset.** A frozen document feature keeps its type and its spelling, and `build` refuses another one. SQLite takes `filed` and `Filed` for one column, and a read of a release does not, so another spelling would lose the frozen values. The same holds for a query.
6. **Three faults are refused before a file is written, each with one line that names the dataset, the view and the column.** `DatasetBuilder` refuses a taken name, and two corpora over one view, unless they give the same features with the same types in the same order. The order is the order of the columns in the corpus file, which would else follow the subset that is declared first. `build` refuses a view that lacks a column that it reads: a feature, or a column of the package itself. This holds for the views of the queries, the answers and the groups too. A `View` of elt does not give its columns to others, so `build` asks SQLite before each read, which reads no row for it.

## Considered Options

- **`documentFeatures` on each `Subset`.** Two subsets that share a corpus would declare the same columns twice, and could disagree on one file.
- **`corpus: View | Corpus`.** A dataset with no document features would not change. A corpus would then have two forms for good, and each reader of a subset would ask which one it has.
- **The refusal of a taken name in the constructor of `Corpus`**, as `Subset` does for a query. A corpus does not know its dataset, so the line could not name it.
- **Publish every column of the view, with no declaration**, or **one `metadata` column that holds JSON.** ADR 0010 rejects both for a query, and the reasons hold for a document.

## Consequences

- `corpus` of `Subset` is a breaking change: each declaration writes `new Corpus({ view })`.
- A lock with no `documentFeatures` is not read. No project has a release, so no record changes. `stage` and `publish` refuse a draft of an earlier version until the next `build`.
- A corpus with no features gives the same bytes as before in a project with no frozen release. After a release, a deleted document that an answer names has the row of point 4, and its place in the file follows the order of the release's file and no longer that of the answers. No project has a release yet. The recipe of the package was built before and after this change on 2026-12-27: its card and its five parquet files have the same sha256.
- A feature leaves a deleted document when it is no longer declared, as it leaves a query.

## Confirmation

- `src/dataset-builder.test.ts` publishes the features of a corpus that two subsets share and compares the files with the lock, refuses each of the three faults, and refuses each kind of view, and a table of groups, without a column of the package.
- `src/declaration/subset.test.ts` refuses a `View` and a plain object as a corpus, and `src/command/cli.test.ts` reads the line that the command prints for a `View`.
- `src/frozen-releases.test.ts` deletes an answered document after a release and finds it in the next draft with each declared column. It does the same after a release that lacks the columns. Two subsets that read other releases give one row and the same bytes in both orders of the declaration. The row comes from the release before the newest one when the newest has no corpus of the subset, a document id in two corpora keeps the row of each, and a document that one release holds in several corpora has the row that point 4 names. A frozen feature that has another type or another spelling is refused.
