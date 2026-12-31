# Copied code

This package keeps the copies below, each with its places, until the Rule of Three moves it.

**The files of a Hugging Face repo at one commit (source code).**

- Places: `hfDownload` in `src/release/hf-download.ts`, its source `apps/eval/search/src/hf-download.ts` in agent-backlog, and the download inline in `apps/scifact/src/collections/scifact.ts` of this repo. agent-backlog deleted its `packages/datasets` on 2026-12-25 (#10139), so these three places are all.
- Same: `hf download <repo> --repo-type <type> --revision <commit> --format quiet`, an `ExitError` when it fails, and a `DirFileSystem` on the folder that it prints.
- Changed: this copy reads datasets only, takes the files that its globs name, gives `hf` the environment as it is, and ends the download when its signal does, for `publish`. agent-backlog's takes the Hub's URL and the type of the repo, and sends no token. SciFact's reads every file of one fixed commit.
- A fix to the same part is made in every place, and the commit names each file. Three places are strike 3, so the extraction is due: zukhruf #9363.

**The quiet end of a bin whose stdout is closed (source code).**

- Places: `endOfStdout` in `packages/cli/src/commands.ts`, the source, and its copy in `src/command/cli.ts` (#11186, 2026-12-26).
- Same: an `EPIPE` error of stdout ends the process with no text, and any other error of stdout is thrown.
- Changed: this copy ends with 1, as a build with a cut report is not said to be done. The source ends with the exit code that is set.
- A fix to one copy is made in both, and the commit names both files. A third bin moves it into one place.

**Two errors of a wrong command line, in two bins (source code).**

- Places: `CommandNameError` and `UnreadableArgumentsError` in `packages/cli/src/errors.ts`, the source, and their copies of the same names in `src/command/usage-error.ts` (#12047, 2026-12-30).
- Same: the first says `give a command` or `unknown command "<name>"`, and the second has the message of `parseArgs`, with its error as the cause. Each is a leaf of a family `UsageError`, whose errors end the bin with 2.
- Changed: the scope that brands them, as each package has its own.
- A fix to one copy is made in both, and the commit names both files. A third bin moves them into one place.

**The hash of each file of a folder (test code).**

- Places: `hashFiles` in `src/dataset-builder.test.ts`, the source, and its copy in `src/checks/release-checks.test.ts` (2026-12-22, agent-backlog 4a787ab, before this package moved here).
- Same: the sha256 of every file under a folder, by its path in the folder, in the order of the paths.
- Changed: nothing.
- Third place: `files`, inline in one test of `packages/collections/src/document-format.test.ts`. It takes the paths that have a dot and gives pairs, not a record.
- A fix to the same part is made in every place, and the commit names each file. Three places are strike 3, so the extraction is due.

**The documents of a written dataset with every column (test code).**

- Places: `everyColumn` and `readDocuments` in `src/dataset-builder.test.ts`, the source, and their copy in `src/frozen-releases.test.ts` (#10430, 2026-12-27).
- Same: a `RowFormat` that keeps the whole row of a document, and the rows of the corpus of one subset by id, as its `dev` split reads them.
- Changed: the name of the row type only, `Published` in the source and `Row` in the copy, since each file has its own.
- Why: these two files are all, so it waits for a third place. A fix to one copy is made in both, and the commit names both files. A third test file moves it into `src/testing`.

**A text as SQLite reads it in a query (source code).**

- Places: `literal` in elt's `packages/destinations/sqlite/src/sqlite-as-of.ts`, the source, which `@eltjs/elt-sqlite` does not export, and its copy in `src/batteries/literal.ts` (#12051, 2026-12-30). elt has the same line in four more files.
- Same: the text between apostrophes, with each apostrophe in it doubled.
- Changed: nothing.
- Why: `@zukhruf/sql` quotes a name and not a text. Its item zukhruf #12059 gives it the function, and this copy goes then.

**A draw of the lowest numbers (source code).**

- Places: `SampleSize` in `src/batteries/sample/sample-size.ts`, the source, and `StratumSize` in `stratum-size.ts` beside it (#12103, 2026-12-31).
- Same: `rows` is a whole number above 0, and the SQL ranks the rows with no reason by their number.
- Changed: `StratumSize` ranks inside each stratum.
- Why: these two classes are all, so it waits for a third draw of this kind. A fix to one is made in both, and the commit names both files.

**A test's bronze tables and refreshed views (test code).**

- Places: the load helpers of `src/dataset-builder.test.ts`, the source, `src/checks/release-checks.test.ts` and `src/batteries/tool-calls/tool-calls.test.ts` (#12051, 2026-12-30), `src/batteries/linked-groups/linked-groups.test.ts` (#12105, 2026-12-30), `src/batteries/sample/sample.test.ts` (#12103, 2026-12-31), and `src/testing/build-declaration.ts`.
- Same: an `IterableSource`, copied by a `Pipeline` that refreshes the views of the test.
- Changed: the streams and their columns.
- A fix to the same part is made in every place, and the commit names each file. Six places are past strike 3, so the extraction is due: #12063.

**A build in its own process, and the freeze of what it wrote (test code).**

- Places: the run and freeze steps of `src/frozen-releases.test.ts`, the source, and their copy in one test of `src/checks/release-checks.test.ts` (#12055, 2026-12-30).
- Same: `src/testing/build-declaration.ts` runs with its own cache of `hf`, and the folder that it wrote moves into that cache as a published commit, with its record in `releases`.
- Changed: the copy has one subset and one release.
- Why: these two files are all, so it waits for a third place. A fix to one copy is made in both, and the commit names both files.
