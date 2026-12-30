# Copied code

This package keeps the copies below, each with its places, until the Rule of Three moves it.

**A temporary root of declared files (test code).**

- Places: `temporaryRoot` in `src/testing/temporary-root.ts`, the source, and eight copies. Six are in `packages/stages/src`: `root` in `root.test.ts` (#9220 steps C5.2 and C5.3), `temporaryRoot` in `undeclared-judging.test.ts` (30ba2e4) and in `incomplete-judging.test.ts` (cb3455b), and, inline in one test each, `stages-places.test.ts` (11d9208), `confirmation-ledger.test.ts` (75c9177) and `one-call-each.test.ts` (384a6ef). Two are in other packages: `root` in `packages/declarations/src/one-call-each.test.ts` (384a6ef) and `datasetProject` in `packages/datasets/src/testing/dataset-project.ts` (59f3684). The counterpart entry is in [the ledger of `@capricious/stages`](../../stages/docs/copied-code.md).
- Same: a temporary folder of `@zukhruf/fs` with the declared files written in it and a `node_modules` junction to the repository's, so the declarations' imports resolve.
- Changed: the files, which the source and `datasetProject` take, since their callers declare different ones, and the other copies hold, in whole or in part; the prefix of the folder; and `root` of `packages/stages/src/root.test.ts` alone leaves the folder when the link fails.
- Gap: `TemporaryFiles` cannot link installed packages (zukhruf #7241).
- A fix to one copy is made in all nine, and the commit names the files. The count is past strike 3: the extraction is due, with #11308.

**A git command in a test's repository (test code).**

- Places: `git` in `src/testing/git.ts`, which the tests of the cli import, and its copy `git` in `packages/stages/src/root.test.ts`, the one of `@capricious/stages`, which cannot import from the cli. What is the same and what differs is in [the ledger of `@capricious/stages`](../../stages/docs/copied-code.md).
- A fix to one copy is made in both, and the commit names both files. A third package that needs it moves it into one test module (#10248).

**A root that declares a decision between two systems (test code).**

- Places: `root`, with its `finds`, in `src/confirm.test.ts`, the source; `decisionRoot`, with its `finds`, in `src/testing/decision-root.ts` (#11065, 2026-12-25); `root`, with its `finds`, in `src/evaluation-loaded-once.test.ts`; and the `files` of `packages/stages/src/stages-places.test.ts` (#11095, 2026-12-26), which cannot import from this package.
- Same: the collection `tiny` with the splits `dev` and `test`, a system `first` that finds `d1` and one, `second`, that finds `d2`, one evaluation of them by nDCG@10, and the decision `pick` between the two, which selects on `dev` and holds out `test`.
- Changed: the source has a fake judge, a pool and a third system with no run. In the other two people graded each pair, so they have no judge and no pool. `decisionRoot` takes no files, has a second decision, `twin`, of the other change on the same split, and ignores `node_modules` in git. The third is in no git repository, and has two documents, two queries, graded relevance and two comparisons.
- With four places, its move into one declared root is due (#11123). Until then a fix to one copy is made in all, and the commit names the files.

**The makers of a pipe, a socket and a link in place of an output (test code).**

- Places: `pipe`, `socket` and `linkTo`, with the type `Make`, in `src/decision-record-entries.test.ts`, the source, and their copies `pipe`, `socket`, `linkToNothing` and `linkToItself` in `src/output-places.test.ts` (#11095, 2026-12-26).
- Same: a pipe made with `mkfifo` through `Command` of `@zukhruf/process`; a socket that listens at a short path in a store and is then renamed to its place, as the path of a socket has at most 104 bytes on macOS; a link to nothing and one to itself.
- Changed: the source has one `linkTo` that takes the target, for links to files, folders and pipes too; the copy has a maker for each of its two links.
- A fix to one copy is made in both, and the commit names both files. A third test file that needs them moves them into `src/testing` (#11105).

**The engine's copies.**

- The git helper, the test of an error of another copy of the package, the choice of a declared system's Answering and the file named in a refusal of a text format moved with the engine into `@capricious/stages` (#9220 step C5); their entries are in [its ledger](../../stages/docs/copied-code.md).

**Three lines of the engine that the bin renders (source code).**

- Places: `shown` and `usd` in `src/render.ts` and `blockedLine` in `src/errors.ts` of this package, and their copies in `@capricious/stages`: `shown` in `src/files.ts`, `usd` and `blockedLine` in `src/errors.ts` (#9220 step C5, 2026-12-18). The entries are in [the ledger of `@capricious/stages`](../../stages/docs/copied-code.md).
- A fix to one copy is made in both, and the commit names both files.

**Third-party text made safe for one line of a terminal, in two repositories (source code).**

- Places: `foreign` in `src/render.ts` of this package (#10143) and `printable`, with its patterns `CONTROLS` and `BARE_KEY` and `redactSecrets` of `@zukhruf/errors`, in `packages/model-middleware/src/calls/model-call-error.ts` of the zukhruf repository (zukhruf #10748, 18ea63147; `redactSecrets` since zukhruf #11324, 642486528). Its entry is in `packages/model-middleware/docs/copied-code.md` there. The bound and the direction controls came from `printable` (#10790, 2026-12-25), and so did the place of the trim, after the control characters (#10847, 2026-12-25).
- Same: only the first 10,000 characters are read, `stripVTControlCharacters` of `node:util` removes the sequences, then a pattern removes the direction controls U+202A to U+202E and U+2066 to U+2069. The other control characters go before the trim, so one at either end of the text, or alone on its first or last line, prints nothing. No other control character stays, the result is one line, and an `…` ends a text that is cut. A text that only the bound of 10,000 characters cuts can end with no `…`.
- Changed: `foreign` ends at the first line break and cuts at 200 characters, for each of its callers: a batch that did not start, the status and the error of an ended batch, the reason of a failed pair, and the error of the AI SDK for which plan could not count. Its removal of the sequences, the direction controls and the other control characters is `withoutControls`, which `advice` also calls: that prints a reason that a person can fix whole, with its lines joined by `; `. `foreign` puts a space for each run of other control characters, tabs too and line breaks not, and leaves other white space as it is. `printable` makes one space of each run of white space, line breaks and tabs too, and removes every other control character, as a space inside a key hides the key from its mask; it masks keys and cuts at 400.
- A fix to one copy is made in both, and the commit names both files. A third consumer moves the rule into one package (zukhruf #10788).

**A sum with the calls that it covers.**

- Places: `cell` in zukhruf `packages/evals/src/report/cost.ts`, the source; `usageLine` in `src/render.ts`, with `spent` in `packages/assessor/src/judging/judging-routes.ts` (#11352, 2026-12-26).
- Same: the plain sum when every call knows the part, the sum with `(<n> of <m> calls)` when some do, and no number when none does.
- Changed: `cell` takes the value of each call and prints `—`; a judgments file has only the sums and `unknown`, and the bin prints `at list price` after the cost, or `cost unknown`.
- A fix to one copy is made in both, and the commit names both files. A third place moves it into one package (#11358).

**Two errors of a wrong command line, in two bins (source code).**

- Places: `CommandNameError` and `UnreadableArgumentsError` in `src/errors.ts`, the source, and their copies of the same names in `packages/datasets/src/command` (#12047, 2026-12-30).
- Same: the first says `give a command` or `unknown command "<name>"`, and the second has the message of `parseArgs`, with its error as the cause. Each is a leaf of a family `UsageError`, whose errors end the bin with 2.
- Changed: the scope that brands them, as each package has its own.
- A fix to one copy is made in both, and the commit names both files. A third bin moves them into one place.
