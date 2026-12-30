# One row format reads and writes the row of a query and of a document

Amended on 2026-12-30 (#12047): a row that the document format refuses is a `RefusedRowError`, a class under `RefusedCollectionError`, in place of a `RefusedDataError`. Its `cause` is still what `parse` threw ([ADR 0013](./0013-a-refusal-is-a-class-for-each-next-step-under-one-family-and-a-host-throws-its-own.md)).

Changed 2026-12-27 (#11597): `Layout` has one more required member, `readColumns`, which gives named columns by the id of their row and no text ([ADR 0012](./0012-a-pair-slice-scores-a-run-as-if-each-document-outside-it-were-not-in-the-collection.md)). It is in no `toJSON()` and no `columns()`, so decision 7 stands. A layout of a host's own has to give it too.

Status: Accepted 2026-12-27 (backlog #11345). It supersedes [ADR 0001](./0001-a-beir-folder-is-read-as-beirs-generic-data-loader-reads-it.md), rule 1, in part, [ADR 0005](./0005-a-query-is-a-string-or-a-hosts-record-and-a-query-format-reads-and-writes-its-row.md) for the name `QueryFormat`, and [ADR 0008](./0008-a-hugging-face-dataset-layout-writes-parquet-whose-schema-types-each-column.md), decision 1, for the columns of the corpus.

Decision-makers: Ezz, on 2026-12-27 by dialog: one type for both rows ("One RowFormat"), the classes `TextDocument` and `TitledDocument`, the option `documents`, and the id outside the format. The coordinating session of agent-backlog, that a description names no column and that only the definition of a stage holds them; it took back its first decision, that a description names its formats, after a review confirmed a held-out split twice. The implementer sessions of this change, on the form of `columns()` and on the refusals.

A layout read a query through a `QueryFormat` and a document as a fixed `title` and `text`. So a host could not say which column of a corpus is the text. agent-backlog's duplicate search needs that: a system searches a ticket as it stands today, and the judge reads the same row as it was filed, from another column, through a second layout ([ADR 0021 of Capricious](../../../../docs/adr/0021-a-collection-declares-the-layout-that-only-its-judge-reads.md)). A corpus could not keep a column beside the two either, so a fact of a document had no home in the row.

| Leader                | What it does                                                                                                                           | Source                                            |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| ir_datasets           | `JsonlDocs` and `JsonlQueries` are one `_JsonlBase(dlcs, cls, datatype, mapping)`, where `mapping` says which field fills which        | `formats/jsonl.py:13-21`, `:34-36`, `:77-79`      |
| ir_datasets           | A document is a class for each shape: `GenericDoc` has a text, and `BeirTitleDoc` has a text and a title. A corpus can declare its own | `formats/base.py:10-14`, `datasets/beir.py:16-26` |
| Hugging Face datasets | A reader renames a column to the one that it needs (`rename_column`)                                                                   | `arrow_dataset.py:2585`                           |
| MTEB                  | The corpus keeps each column of its file, and the id is renamed by the loader, not by the caller                                       | `abstasks/retrieval_dataset_loaders.py:151-165`   |

## Decision

1. **`RowFormat<T>` reads and writes the row of a query and of a document.** It has the three members of `QueryFormat<Q>`, which it replaces, with no alias: `fields`, `parse` and `stringify` hold the same knowledge for both.
2. **`TextQuery` takes the field that is the text**, `new TextQuery({ text: 'filed' })`, and `new TextQuery()` reads `text`.
3. **A document either has a title or has none, so there are two classes.** `new TitledDocument()` reads the `title`, which a row may lack, and the `text`; `new TitledDocument({ title, text })` names both fields. `new TextDocument({ text })` reads a document with no title. Its type says `title: undefined`, so its `stringify` does not compile for a document that has a title. TypeScript compares methods loosely, so a layout with a `TextDocument` is also a `Layout`, whose `write` takes any document. So `stringify` throws a `RangeError` for a document that has a title, and no title is lost in silence.
4. **Each layout takes `documents` beside `queries`.** With none it reads and writes each document with a `TitledDocument`, as before. A layout reads and writes a corpus through its format, `MtebLayout` types the columns of the corpus file with the format's `fields`, and a shared corpus file refuses a document that it holds with other fields, the extra ones too. A `write` that keeps rows of a corpus or a queries file is refused when the file has a column that the format does not name, since it would delete that column from each row, those of other splits too. The schema decides, also when each value of the column is null: it types the column for datasets, and the footer has it before a row is read. Two subsets share a corpus file with one document format. `BeirLayout` and `JsonQrelsLayout` merge no rows, so they need no such refusal.
5. **The id is the layout's**, one rule for the corpus, the queries and the qrels. A format that names `_id` or `id` as its title or its text is a `RangeError` when it is built, and a layout refuses a host's own format whose `fields` name one of them. `id` is refused for each layout, though only `MtebLayout` reads an id from it.
6. **The type of a document is a parameter with a default**, `D extends Document = Document`, of `Corpus`, `MemoryCorpus`, `Topics`, `TopicsWithQrels`, `TestCollection`, `TopicsData`, `SplitData` and the layouts, as `Q` is for a query. A layout of a wider `D` does not compile without `documents`, also when its extra field is optional.
7. **The `toJSON()` of a layout describes its files and names no column.** The columns are a member of their own, `columns()`, such as `{ queries: ['filed'], documents: ['title', 'filed'] }`. A format whose fields are those of the default gives no key, not a null. Capricious adds `columns()` to the definition of each stage that reads the texts, and to no key of a held-out split or of a confirmation record. A held-out split is the data's, and it is scored once ([ADR 0007 of Capricious](../../../../docs/adr/0007-a-decision-confirms-one-change-once-on-a-held-out-split.md)). With the columns in its key, a second collection file that reads another column could run and score a split that a decision holds out, and a confirmed split could be confirmed again.

## Considered Options

- **A `DocumentFormat<D>` beside `QueryFormat<Q>`.** No host renames, but one contract stands twice.
- **One document class whose title is optional.** `new Document({ text })` cannot say whether the caller left the title out or the corpus has none.
- **The id in the format.** The id is one rule for three files, so a format that names it gives the rule two owners.
- **The columns in `toJSON()`.** One description serves two needs, and they differ. A stage goes stale when the text that it reads changes; the data that a split holds out does not change with its reader. A review confirmed one split twice with it.
- **The class of a format in `columns()`.** A format can be an object with no class, and a class can be renamed by a bundler. The fields are what the format reads.
- **A key for every format, also the default.** Capricious hashes the columns into the definition of a stage, so every collection would go stale for an option that it does not use.
- **A refusal of a narrower `write` only when a value would be lost.** It reads each row to learn it, and still changes the schema of a file that other splits read.

## Consequences

- `QueryFormat` is a breaking change: each host that names it writes `RowFormat`. The migration `move-test-collection-to-capricious` of `@zukhruf/nx` 0.8.828 moves the import under the old name.
- No description changes, so no held-out split and no confirmation record gets another key. The definitions of a collection whose `queries` has other fields than `text` gain them, so its stages go stale once. A stored grade holds by its request, which does not change.
- A layout of a host's own has to give `columns()` too: it does not compile without it.
- Two formats that read the same fields in two ways have one `columns()`, such as two records over `text` and `keywords`. The code of the format is what tells them apart.
- A row that is refused by the document format is a `RefusedDataError` whose `cause` is what `parse` threw, as for a query.

## Confirmation

- `src/document-format.test.ts` writes documents with two more fields through each layout and reads them back; reads one row through a `TextDocument`, a `TitledDocument` and a layout with no `documents`; checks the refusal of a row that lacks the field or holds a number in it, and of a format that names an id; and compares the description and the files of each layout with those of the commit before this change, for Parquet by their SHA-256. It also writes a shared file with a narrower format, which is refused, and two subsets into one corpus.
- `packages/cli/src/layout-columns.test.ts` confirms a split, changes the column of its queries and confirms again; runs and scores a second collection file over a held-out split; and reads the definition of each stage.
