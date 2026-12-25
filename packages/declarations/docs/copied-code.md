# Copied code

This package keeps the copies below, each with its places, until the Rule of Three moves it.

**The load of one declared file (source code).**

- Moved at strike 3 (2026-12-15, #8014 step D3): the third loader, `DecisionLoader` in `src/decision-loader.ts`, came beside `EvaluationLoader` and `ComparisonLoader`. The shared part moved into `importDeclared` of `src/declared-files.ts`, shaped as c12's `loadConfig` and Vite's `loadConfigFromFile` give a config with the file it came from: the default export of `<folder>/<name>.ts` with its file, or `missing` with the names the folder has, for which each loader throws its own error. The four loaders call it: these three and `CheckLoader` in `src/check-loader.ts` (#8932). `loadConfig` in `src/config.ts` calls it too (#10875), with the root as the folder; for it, `missing` means the defaults.

**The evaluation that a declaration names, by module identity (source code).**

- Places: `ComparisonLoader#load` in `src/comparison-loader.ts` (#7756) and `DecisionLoader#load` in `src/decision-loader.ts` (#8014 step D3).
- Same: `findOwners` of the declaration's `evaluation` in `evaluations/`, the `EvaluationLoader#load` of its owner with each problem of it prefixed `evaluation (<owner>):` and its error as the cause, and the problem `evaluation: is not the default export of a file in <folder>` when no file owns it.
- Changed: the schema and the checks after (a comparison's design and split; a decision's selection, held-out splits, baseline, change and rule).
- A fix to one copy is made in both, and the commit names both files. A third declaration that names an evaluation moves the part into one function of `src/declared-files.ts`, designed from the leaders, not from these copies.

**The schema of a judge's sampling (source code).**

- Places: `sampling` of the judge schema in `src/evaluation-loader.ts` (the declaration) and `sampling` in `packages/assessor/src/judging/judgments-file.ts` (the judgments file), #8014 change 8 (assessor ADR 0003). The source is the assessor's `Sampling` type, which each schema mirrors.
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

- Places: `git` in `packages/stages/src/git.ts`, which the stages call, and its copy `git` in `src/git.ts` of this package, which `movingRef` of `src/comparison-loader.ts` calls (#9220 step C1, 2026-12-18, when the loaders left `@capricious/cli`; the first copy moved from `packages/cli/src/git.ts` with the engine in #9220 step C5).
- Same: `new Command('git', args, { env: { ...process.env, ...environment }, clock: globalThis, cwd }).run()`, giving the `Completed` for the caller to check.
- Changed: nothing. This package is a leaf and imports no module of `@capricious/stages`, and the helper is no part of either package's API.
- A fix to one copy is made in both, and the commit names both files. A third place that runs git moves the helper into one module, designed from `@zukhruf/process`' `Command`, not from these copies.

**The test that an error of another copy of the package is one of this copy (test code).**

- Places: `src/errors.test.ts` of `@capricious/stages` and its copy `src/errors.test.ts` of this package (#9220 step C1, 2026-12-18, when the loader errors moved here with their own `ErrorScope('@capricious/declarations')`; the first copy moved from `@capricious/cli` with the engine's errors in #9220 step C5).
- Same: `otherCopy`, a second module record of `errors.ts` through a `?copy` query, `isErrors`, the type guard that checks that this record has every export of `errors.ts`, and the four tests of each case: an error of either copy is an instance of the class of the other, of no other class of the package, a plain `Error` with its name and fields is none, and `report` of `@zukhruf/errors` gives the message of an error of either copy (#10155).
- Changed: the cases, one for each error class of the package, and what `otherCopy` throws when `isErrors` fails: an `Error` that names the file in this package, a `TypeError` with a fixed text in `@capricious/stages`.
- A fix to one copy is made in both, and the commit names both files. A third package with branded errors moves the tests into one test helper, designed from `@zukhruf/errors`' `ErrorScope`, not from these copies.
