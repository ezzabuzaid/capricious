# Copied code

This package keeps the copies below, each with its places, until the Rule of Three moves it. The files that moved here from `@zukhruf/evals/ranking` are no such copies: evals deleted its own in 0.8.828 (zukhruf #11270), so a fix to a moved file is made here alone.

In each entry, evals is `packages/evals` of the [zukhruf repo](https://github.com/JanuaryLabs/zukhruf).

## Copies in source files

**The sentence of an empty id (source code).**

- Places: `emptyId` of evals' `src/ranking/empty-id.ts` (source), which `Qrels`, `Run` and the scores of a run use, and its copy `emptyId` in `src/empty-id.ts` of this package (zukhruf #11270), which `MemoryCorpus`, `Topics` and `Pool` use.
- Same: the whole function, so that both packages refuse an empty id with one sentence: "`<which>` is a non-empty string, not """.
- Changed: the comment says that ranking ADR 0029 is one of `@zukhruf/evals`.
- `@zukhruf/evals/ranking` does not export it: an export would serve this package alone.
- A fix to one copy is made in both, and the commit names both files. A third place moves it into one package (zukhruf #11561).

**The text of a value in a refusal (source code).**

- Places: `valueText` of evals' `src/ranking/row.ts` (source), with the private `bigints` and `json` that it needs, and its copy in `src/value-text.ts` of this package (zukhruf #11270), which `TextQuery`, `TextDocument`, `TitledDocument` and `ParquetFile` use.
- Same: the three of them and their comments. A number is its string, so NaN and Infinity show; a bigint shows its digits with no quotes; and a value that has no JSON shows as `inspect` of `node:util` gives it.
- Changed: nothing but the file. evals uses `bigints` in `Row.fieldError` too, which this package calls and does not copy.
- `@zukhruf/evals/ranking` does not export it. zukhruf #10963 is a public function of `@zukhruf/errors` for this text; when it is released, both places use it and this copy goes.
- A fix to one copy is made in both, and the commit names both files.

The entries below moved here with their code from the [ledger of evals](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/evals/docs/copied-code.md) (zukhruf #11270). evals deleted the code and its entries. Each place in this package was a place in evals.

**The set of the errors of a read, so that a decoder does not call one a bad file (source code).**

- Places: `isReadFailure` of `OpenFile` in elt's `packages/codecs/parquet/src/open-file.ts` (source) and `#readErrors` of `Decoder` in `src/parquet-file.ts` of this package (copy, zukhruf #10865).
- Same: a set of the errors that the read of a range threw. hyparquet throws an `Error`, a `TypeError` or a `RangeError` for damaged bytes, so each error of a decode that is not in the set is a refusal of what the file holds.
- Changed: elt's also holds a `RangeError` of the decompressor, because it can be a lack of memory; here a good file whose page cannot be allocated is refused as bad data.
- The pair stays in two places on purpose: the two decoders give a lack of memory another meaning, and one class of `@zukhruf/fs` around each failed read would hide the code of the disk's error ([fs ADR 0025](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/fs/docs/adr/0025-a-random-access-file-fills-each-range-and-each-decoder-keeps-its-own-set-of-read-errors.md)). The reader of the ranges itself is `RandomAccessFile` of `@zukhruf/fs` (zukhruf #8994).
- A fix to one copy is made in both, and the commit names both files.

**The check that each column chunk of a Parquet file is in the bytes before the footer, and the checks of the counts of the footer (source code).**

- Places: `endsBeforeFooter`, `rowGroups`, `withLeaves`, `leavesIn` and `isCount` in elt's `packages/codecs/parquet/src/parquet-file.ts` (source, elt codec ADR 0002) and `assertChunksBeforeFooter`, `endsBefore`, `assertCounts`, `leavesIn` and `isCount` in `src/parquet-file.ts` of this package (copy, zukhruf #11465 and #11477).
- Same: the offset, the dictionary offset if there is one, and the size are whole numbers of 0 or more, the data starts at or before the footer, and the chunk ends at or before it. A dictionary offset of 0 means no dictionary. The row count of a row group is a whole number of 0 or more, a row group has one column chunk for each leaf of the schema, and a column chunk counts at least as many values as rows.
- Changed: elt throws its `DamagedParquetError`; here the refusal is a `RefusedDataError` that shows the count, and a chunk with no metadata or in another file is left to hyparquet, which refuses it. Only here does a leaf that is not in a repeated field have exactly as many values as rows (zukhruf #11477). `leavesIn` gives the name of a leaf and whether it is repeated here, and its schema tree and its repetitions in elt. Only here is a group with no children no leaf: elt counts it as one, so it refuses a file that holds such a group.
- A fix to one copy is made in both, and the commit names both files. A third place moves the checks into one package (zukhruf #11478; the ledger of elt: elt #11479).

**The name of a file before a refusal that knows no file (source code).**

- Places: `CollectionFiles.#parsed` of `src/layout.ts` (source) and `readQrels` of `src/mteb-qrels.ts` (copy), both of this package (zukhruf #11270, [evals ranking ADR 0028](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/evals/docs/adr/ranking/0028-qrels-are-also-built-row-by-row-and-a-layout-names-the-file-of-qrels-that-it-refuses.md)).
- Same: a `RefusedDataError` of the reader below becomes a new `RefusedDataError` "`<file>`: `<reason>`". Any other error passes as it is.
- Changed: `#parsed` puts the name of its one qrels file before each refusal of `QrelsFormat.parse`; `readQrels` puts the names of all its files, with a comma between them, before the refusal of `QrelsBuilder.build` alone, since a refused row names its file. `#parsed` keeps the `cause` of the first refusal, such as the `SyntaxError` of `JSON.parse`; no refusal of `QrelsBuilder.build` has one.
- A fix to one copy is made in both, and the commit names both files. Hosts do the same by hand in their own error classes: `packages/stages/src/files.ts` of this repo, and agent-plugin in `apps/coding/skills/optimize/scripts/ranking-files.ts`. zukhruf #9379 holds that open half and the shape that all of them would share.

**The documents that leave a run before it is scored (source code).**

- Places: `withoutQueryIds` of `src/retrieval-evaluator.ts` (source) and `SlicedCollection.#within` of `src/sliced-collection.ts` (copy), both of this package (capricious #11597, [ADR 0012](./adr/0012-a-pair-slice-scores-a-run-as-if-each-document-outside-it-were-not-in-the-collection.md)).
- Same: a new `Run` of the same name holds what is left of each query's list, in its order, and a query with nothing left leaves the run, since `Run` refuses an empty list.
- Changed: `withoutQueryIds` takes out the query's own document, and `#within` each document outside the slice.
- `DepthPool` leaves out the query's own document too, but from one list that it cuts, and makes no `Run`.
- A fix to one copy is made in both, and the commit names both files. A third place moves it into one, for which `Run` of `@zukhruf/evals/ranking` is the candidate, since it owns the lists (capricious #11621 waits for it).

**MTEB's names for the parts of a retrieval split (source code).**

- Places: `MtebLayout` of `src/mteb-layout.ts` and `PARTS` of `src/mteb-named-files.ts` in this package ([ADR 0003](./adr/0003-a-hugging-face-dataset-layout-reads-a-subset-and-split-by-mtebs-config-names-and-writes-as-push-to-hub-does.md)), and `#name`, `#queriesConfig`, `#loadQrels` and `#splitOf` of `packages/mteb/src/abstasks/retrieval-dataset-loaders.ts` in Ezz's [mteb repo](https://github.com/ezzabuzaid/mteb) (zukhruf #8021).
- Same: the configs `<subset>-corpus|queries|qrels`, or `corpus`, `query` over `queries`, and `default` then `qrels`; the asked split or the config's only split.
- Changed: `MtebLayout` reads the config `query` only with no subset, where mteb reads it for a subset too; mteb also reads the optional `top_ranked` and `instruction` configs; mteb reads one JSON Lines file for each split, where `MtebLayout` reads the list of a split's files, globs resolved, as JSON Lines or Parquet ([ADR 0007](./adr/0007-a-corpus-stays-on-disk-and-is-read-by-id-or-in-order.md)).
- The dataset card itself has one home, `DatasetCard` of `@zukhruf/hugging-face`, which both use.
- A fix to MTEB's config names is made in both.

**The text of a file that may not be there (source code).**

- Places: `readCleanShutdown` in zukhruf's `packages/election/src/sqlite/sqlite-election.ts` (source) and `readIfAny` in `src/mteb-layout.ts` of this package (copy).
- Same: the body, token for token.
- Changed: the name.
- A fix to one copy is made in both, and the commit names both files.

## Copies in test files

**The second copy of a package's error class (test code).**

- Places: `otherCopy` and `isErrors` of `src/errors.test.ts` of `@capricious/stages` (source) and of `@capricious/declarations`, and their copy in `src/empty-slice-error.test.ts` of this package (#11597, 2026-12-27, when `EmptySliceError` got its own `ErrorScope('@capricious/collections')`).
- Same: `otherCopy`, a second module record of the file of the errors through a `?copy` query, and `isErrors`, the type guard that checks what this record exports.
- Changed: `isErrors` looks for `EmptySliceError` alone, the one export of `empty-slice-error.ts`, where the others look for every export of `errors.ts`; the `TypeError` of `otherCopy` names that class. The tests are written for one class, with no list of cases, and `RefusedDataError` of `@zukhruf/evals` is the other class that they check.
- A fix to one copy is made in all three, and the commit names the three files. The move into one test helper is due (zukhruf #10254). [The ledger of `@capricious/declarations`](../../declarations/docs/copied-code.md) has the entry of the other two.

**The parts that a test builds from one query and one document (test code).**

- Places: `Parts`, `idsIn` and the ids of evals' `src/ranking/empty-id.test.ts` (source) and their copy in `src/empty-id.test.ts` of this package, since the tests of that file are split between the two packages (zukhruf #11270).
- Same: `ids`, `judged` and `qrels` of `Parts`, `idsIn`, `LATER` and `KEPT`.
- Changed: this copy has no `case`, `run` and `scores`, which only the tests that stay in evals use. The comment above `Parts` names the parts of a collection, where that of evals names the parts of `./ranking`.
- A test helper stays copied across packages. A fix to one copy is made in both, and the commit names both files.

**The files that BEIR, ranx and pytrec_eval read, and the script that records what they read (test data).**

- Places: `src/fixtures/test-collections` of evals (source), which its golden tests of `Qrels` and `Run` read, and its copy in `src/fixtures/test-collections` of this package (zukhruf #11270), which `src/test-collection.golden.test.ts` reads.
- Same: each file of `inputs` and each file of `written` but those of `written/json`; the values of `ranx/qrels.json`; in `expected.json`, the value of each key but `written/json`; and the code of `generate.py` but `json_layout`.
- Only here: the folder `written/json`, `json_layout` in `generate.py`, which reads it, and the key `written/json` in `expected.json`. evals deleted its own with `JsonQrelsLayout`.
- Changed: Prettier formats `expected.json` and `ranx/qrels.json` here, since this repo ignores no fixture; run `npx nx run collections:format` after the script. The comments of `generate.py` name its path in this package, and no `./ranking`; they say which golden tests are in evals, and that ranking ADR 0010 is one of `@zukhruf/evals`.
- The test here reads `expected.json`, `inputs/beir`, `written/beir` and `written/json`; the script reads the other files.
- A change to a part that both folders have is made in both, and each `expected.json` is made again by its script. A change to `written/json` or `json_layout` is made here alone.
