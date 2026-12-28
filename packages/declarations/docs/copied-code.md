# Copied code

This package keeps the copies below, each with its places, until the Rule of Three moves it.

**The load of one declared file (source code).**

- Moved at strike 3 (2026-12-15, #8014 step D3): the third loader, that of a decision, came beside those of an evaluation and of a comparison. The shared part moved into `importDeclared` of `src/declared-files.ts`, shaped as c12's `loadConfig` and Vite's `loadConfigFromFile` give a config with the file it came from: the default export of `<folder>/<name>.ts` with its file, or `missing` with the names the folder has, for which the loader throws an `UnknownNameError`. `loadConfig` in `src/config.ts` calls it too (#10875), with the root as the folder; for it, `missing` means the defaults.
- The rest moved at strike 4 (2026-12-28, #10705): the loader of a check (#8932) was the fourth class with the same steps around `importDeclared`: the list of the names, the unknown name, the parse, the clash of names and the one error. They are in `DeclarationLoader` of `src/declaration-loader.ts` now, and what differs for each kind is a strategy, `Kind` of `src/kind.ts` ([How a declaration is loaded](../README.md#how-a-declaration-is-loaded)).

**The evaluation that a declaration names, by module identity (source code).**

- Places: `resolve` in `src/comparison.ts` (#7756) and `resolve` in `src/decision.ts` (#8014 step D3).
- Same: `findOwners` of the declaration's `evaluation` in `evaluations/`, the `load('evaluation', <owner>)` of the loader with each problem of it prefixed `evaluation (<owner>):` and its error as the cause, and the problem `evaluation: is not the default export of a file in <folder>` when no file owns it.
- Changed: the schema and the checks after (a comparison's design and split; a decision's selection, held-out splits, baseline, change and rule).
- A fix to one copy is made in both, and the commit names both files. A third declaration that names an evaluation moves the part into one function of `src/declared-files.ts`, designed from the leaders, not from these copies.

**The schema of a judge's sampling (source code).**

- Places: `sampling` of the judge schema in `src/owned-pieces.ts` (the declaration) and `sampling` in `packages/assessor/src/judging/judgments-file.ts` (the judgments file), #8014 change 8 (assessor ADR 0003). The source is the assessor's `Sampling` type, which each schema mirrors.
- Same: a zod discriminated union on `kind`, `temperature` (a number of 0 or more, an optional whole `seed`) or `fixed` (no other key), each variant strict.
- Changed: the message of a missing sampling. The loader asks the declaration for one (`judge.sampling: is missing: declare …`); the file reader names a file written before judges declared their sampling and the fix (`judge.sampling: missing: … delete it and judge its pairs again`).
- A fix to one copy is made in both, and the commit names both files. A third place that parses a sampling moves the schema into `@capricious/assessor` beside its `Sampling` type, designed from the leaders' sampling parameters (OpenAI's `sampling_params`, the AI SDK's call settings), not from these copies.

**The form of a noun after its count (source code).**

- Moved at strike 3 (2026-12-25, #8944): places in three packages (declarations, stages and cli) chose the noun's form by hand, and `@capricious/run` always wrote the plural. The npm package `plur` chooses it now, and each place writes `${n} ${plur('<noun>', n)}` with its own noun, so capricious has no helper for it.

**The sentence of an error that lists problems (source code).**

- Places: `DeclarationError` and `TestCollectionError` in `src/errors.ts` (#8789, 2026-12-17).
- Same: `has <n> problems:` before the list of problems, one per line after `- `.
- Changed: what has the problems (a declared file, or the test collection at its location).
- A fix to one copy is made in both, and the commit names both. A third error that lists problems moves the sentence into one function, designed from the leaders' wording of a list of problems, not from these copies.

**A git command run through `@zukhruf/process` (source code).**

- Places: `git` in `packages/stages/src/git.ts`, which the stages call, and its copy `git` in `src/git.ts` of this package, which `movingRef` of `src/comparison.ts` calls (#9220 step C1, 2026-12-18, when the loaders left `@capricious/cli`; the first copy moved from `packages/cli/src/git.ts` with the engine in #9220 step C5).
- Same: the whole file, and the classes `OtherRepositoryError` and `MissingRepositoryError` of `src/errors.ts` that it throws. Git runs through `Command` with no `GIT_` variable of the caller but its git config and its way to a remote, with no replace ref and no graft file, and with `GIT_DISCOVERY_ACROSS_FILESYSTEM=1`, and gives the `Completed` for the caller to check. A `GIT_DIR` that names another repository than the folder is in, or that leads to none, is refused (#11094, 2026-12-26, ADR 0007).
- Changed: the `ErrorScope` of the classes, which is that of their package, and their comments, which say what each package reads from git. This package is a leaf and imports no module of `@capricious/stages`. Each package exports its two classes, and the helper is no part of either package's API.
- Why both: the loader decides with git whether a revision moves, and the engine reads that revision. When only one of them follows the caller's environment, the two read different repositories, and a comparison with a branch passes the loader.
- A third place holds one part, the match that an exit code of 128 with `not a git repository` means outside git: the `rev-parse` of `packages/stages/src/confirmation-ledger.ts` (about line 311), beside `repository` in both copies. A change of the match is made in all three, until the helper moves into one module (#11115).
- A fix to one copy is made in both, and the commit names both files. The one module is designed from `@zukhruf/process`' `Command`, not from these copies.

**The test that an error of another copy of the package is one of this copy (test code).**

- Places: `src/errors.test.ts` of `@capricious/stages` and its copy `src/errors.test.ts` of this package (#9220 step C1, 2026-12-18, when the loader errors moved here with their own `ErrorScope('@capricious/declarations')`; the first copy moved from `@capricious/cli` with the engine's errors in #9220 step C5).
- A third place holds a part, `otherCopy` and `isErrors` for one class: `src/empty-slice-error.test.ts` of `@capricious/collections` (#11597, 2026-12-27). What it changes is in [the ledger of that package](../../collections/docs/copied-code.md).
- Same in the two `errors.test.ts`: `otherCopy`, a second module record of `errors.ts` through a `?copy` query, `isErrors`, the type guard that checks that this record has every export of `errors.ts`, and the four tests of each case: an error of either copy is an instance of the class of the other, of no other class of the package, a plain `Error` with its name and fields is none, and `report` of `@zukhruf/errors` gives the message of an error of either copy (#10155).
- Changed between those two: the cases, one for each error class of the package, and what `otherCopy` throws when `isErrors` fails: an `Error` that names the file in this package, a `TypeError` with a fixed text in `@capricious/stages`.
- A fix to `otherCopy` or `isErrors` is made in all three, and the commit names the three files; a fix to another part is made in the two `errors.test.ts`. The move into one test helper is due (zukhruf #10254), designed from `@zukhruf/errors`' `ErrorScope`, not from these copies.
