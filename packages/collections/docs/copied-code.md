# Copied code

This package keeps the copies below, each with its places, until the Rule of Three moves it. The files that moved here from `@zukhruf/evals/ranking` are no such copies: evals deletes its own (zukhruf #11270). Until it does, a fix to a moved file is made in both repos.

In each entry, evals is `packages/evals` of the [zukhruf repo](https://github.com/JanuaryLabs/zukhruf).

## Copies in source files

**The sentence of an empty id (source code).**

- Places: `emptyId` of evals' `src/ranking/empty-id.ts` (source), which `Qrels`, `Run` and the scores of a run use, and its copy `emptyId` in `src/empty-id.ts` of this package (zukhruf #11270), which `MemoryCorpus`, `Topics` and `Pool` use.
- Same: the whole function, so that both packages refuse an empty id with one sentence: "`<which>` is a non-empty string, not """.
- Changed: the comment says that ranking ADR 0029 is one of `@zukhruf/evals`.
- `@zukhruf/evals/ranking` does not export it: an export would serve this package alone.
- A fix to one copy is made in both, and the commit names both files. A third place moves it into one package (zukhruf #11561).

**The text of a value in a refusal (source code).**

- Places: `valueText` of evals' `src/ranking/row.ts` (source), with the private `bigints` and `json` that it needs, and its copy in `src/value-text.ts` of this package (zukhruf #11270), which `TextQuery` and `ParquetFile` use.
- Same: the three of them and their comments. A number is its string, so NaN and Infinity show; a bigint shows its digits with no quotes; and a value that has no JSON shows as `inspect` of `node:util` gives it.
- Changed: nothing but the file. evals uses `bigints` in `Row.fieldError` too, which this package calls and does not copy.
- `@zukhruf/evals/ranking` does not export it. zukhruf #10963 is a public function of `@zukhruf/errors` for this text; when it is released, both places use it and this copy goes.
- A fix to one copy is made in both, and the commit names both files.

## Copies in test files

**The text of a JSON Lines file (test code).**

- Places: `lines` of evals' `src/testing/lines.ts` (source) and its copy in `src/testing/lines.ts` of this package (zukhruf #11270).
- Same: the whole function.
- Changed: nothing.
- A test helper stays copied across packages. A fix to one copy is made in both, and the commit names both files.

**The parts that a test builds from one query and one document (test code).**

- Places: `Parts`, `idsIn` and the ids of evals' `src/ranking/empty-id.test.ts` (source) and their copy in `src/empty-id.test.ts` of this package, since the tests of that file are split between the two packages (zukhruf #11270).
- Same: `ids`, `judged` and `qrels` of `Parts`, `idsIn`, `LATER` and `KEPT`.
- Changed: this copy has no `case`, `run` and `scores`, which only the tests that stay in evals use.
- A test helper stays copied across packages. A fix to one copy is made in both, and the commit names both files.

**The files that BEIR, ranx and pytrec_eval read, and the script that records what they read (test data).**

- Places: `src/fixtures/test-collections` of evals (source), which its golden tests of `Qrels` and `Run` read, and its copy in `src/fixtures/test-collections` of this package (zukhruf #11270), which `src/test-collection.golden.test.ts` reads.
- Same: the content of each file.
- Changed: Prettier formats `expected.json` and `ranx/qrels.json` here, since this repo ignores no fixture; run `npx nx run collections:format` after the script. The comments of `generate.py` name its path in this package, and no `./ranking`; they say which golden tests are in evals, and that ranking ADR 0010 is one of `@zukhruf/evals`.
- The test here reads `expected.json`, `inputs/beir`, `written/beir` and `written/json`; the script reads the other files.
- A change to the script is made in both, and each `expected.json` is made again by its script.
