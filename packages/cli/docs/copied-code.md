# Copied code

This package keeps the copies below, each with its places, until the Rule of Three moves it.

**The load of one declared file (source code).**

- Moved at strike 3 (2026-12-15, #8014 step D3): the third loader, `DecisionLoader` in `src/decision-loader.ts`, came beside `EvaluationLoader` and `ComparisonLoader`. The shared part moved into `importDeclared` of `src/declared-files.ts`, shaped as c12's `loadConfig` and Vite's `loadConfigFromFile` give a config with the file it came from: the default export of `<folder>/<name>.ts` with its file, or `missing` with the names the folder has, for which each loader throws its own error. The three loaders call it.

**The evaluation that a declaration names, by module identity (source code).**

- Places: `ComparisonLoader#load` in `src/comparison-loader.ts` (#7756) and `DecisionLoader#load` in `src/decision-loader.ts` (#8014 step D3).
- Same: the name that is no other folder's file (an evaluation's; a comparison checks the decisions too, a decision the comparisons), `findOwners` of the declaration's `evaluation` in `evaluations/`, the `EvaluationLoader#load` of its owner with each problem of it prefixed `evaluation (<owner>):`, and the problem `evaluation: is not the default export of a file in <folder>` when no file owns it.
- Changed: the schema, the folder it clashes with, and the checks after (a comparison's design and split; a decision's selection, held-out splits, baseline, change and rule).
- A fix to one copy is made in both, and the commit names both files. A third declaration that names an evaluation moves the part into one function of `src/declared-files.ts`, designed from the leaders, not from these copies.

**A temporary root that runs the bin (test code).**

- Places: `root` and `capricious` in `src/config.test.ts` (#7812) and `root` and `capricious` in `src/past-version.test.ts` (#7762). The tests of a decision (#8014 step D3) run on the second, whose root is a git repository, as a spent split needs one, and add no third copy. The second copy was `rootWith` and `score` in `src/expected-scores.test.ts` (#7760), deleted with the expected scores by #7762.
- Same: a temporary folder of `@zukhruf/fs` with the declared files written in it and a `node_modules` junction to the repository's, so the declarations' imports resolve; the bin run as `node src/cli.ts <command> --root <folder>` through `spawn`, with its exit code and output collected.
- Changed: the files each test writes (a config with `srcDir` and `outDir`, or one system whose run file a comparison names at a git revision) and the command it runs; `past-version.test.ts`'s root is also a git repository (`git init`, with no user or system git config), and its `capricious` also splits the output into lines.
- A fix to one copy is made in both, and the commit names both files. A third test that runs the bin on a temporary root moves the folder and the run into one test module of this package (backlog #7821), designed from the leaders' CLI test harnesses (Go's testscript), not from these copies.

**The schema of a judge's sampling (source code).**

- Places: `sampling` of the judge schema in `src/evaluation-loader.ts` (the declaration) and `sampling` in `packages/assessor/src/judging/judgments-file.ts` (the judgments file), #8014 change 8 (assessor ADR 0003). The source is the assessor's `Sampling` type, which each schema mirrors.
- Same: a zod discriminated union on `kind`, `temperature` (a number of 0 or more, an optional whole `seed`) or `fixed` (no other key), each variant strict.
- Changed: the message of a missing sampling. The loader asks the declaration for one (`judge.sampling: is missing: declare …`); the file reader names a file written before judges declared their sampling and the fix (`judge.sampling: missing: … delete it and judge its pairs again`).
- A fix to one copy is made in both, and the commit names both files. A third place that parses a sampling moves the schema into `@capricious/assessor` beside its `Sampling` type, designed from the leaders' sampling parameters (OpenAI's `sampling_params`, the AI SDK's call settings), not from these copies.

**A judgments file written by hand for a collection of topics (test code).**

- Places: the test 'after a judgments file that grades two pairs of q1 in a collection of topics, …' in `src/past-version.test.ts` and the test 'run --limit 2 on a collection of topics whose judge graded only its third query …' in the same file (#8014 Tier 3 change 11, 2026-12-18).
- Same: a judgments file of the topics collection's judge, written as JSON under the judge's output path with the request each grade keeps, so the collection's filled qrels hold grades before any `judge` runs.
- Changed: the pairs it grades (q1's d1 and d2 in the first; q3's d3 in the second).
- A fix to one copy is made in both, and the commit names both tests. A third test that writes a judgments file by hand moves it into one test helper of this package (backlog #9263), designed from the judgments file's own writer (`packages/assessor/src/judging/judgments-file.ts`), not from these copies.

**The brand that makes an error class recognize an error of another copy of its package (source code).**

- Places: `brand` in `packages/pool/src/errors.ts` of `@zukhruf/pool` (the source, pool ADR 0027, after Temporal's `SymbolBasedInstanceOfError`) and `brand` in `src/errors.ts` (#8552): the bin from src beside a declaration whose `@capricious/cli/collection` resolves to dist held two copies of `TestCollectionError`, and its `exitCode` printed a stack trace in place of the one line.
- Same: the key `Symbol.for('<package>/<class name>')` on the prototype, which every copy and version shares and which never changes; a `Symbol.hasInstance` that reads the key when `this` is the class and the prototype chain for a subclass; false for a value that is no object; a call after each class, not a decorator, as Node's type stripping runs none.
- Changed: the key's prefix, `@capricious/cli/` in place of `@zukhruf/pool/`. Every error class of `src/errors.ts` carries it.
- A fix to one copy is made in both, and the commit names both files. A third package that brands its errors moves `brand` into a zukhruf package that each one imports, designed from the leaders (Temporal's `SymbolBasedInstanceOfError`), not from these copies.
- Strike 3 (2026-12-18): deepagents' `UnreadableSql` (`packages/text2sql/src/lib/adapters/policy/source-policy.ts`) is the third place, with its key as an own property. The shared package is `@zukhruf/errors` (zukhruf #9198, its code in zukhruf `packages/errors` since e7bc9985): a module-private `ErrorScope` per package, `override readonly name` and `static { errors.brand(this, '<Name>') }`. This cli moves onto it in #9239, which deletes this entry.

**The count-and-noun line of an error that lists problems (source code).**

- Places: `DeclarationError` and `TestCollectionError` in `src/errors.ts` (#8789, 2026-12-17).
- Same: `${n} ${n === 1 ? 'problem' : 'problems'}:` before the list of problems, one per line after `- `.
- Changed: what has the problems (a declared file, or the test collection at its location).
- A fix to one copy is made in both, and the commit names both. A third error that lists problems moves the line into one function, designed from the leaders' wording of a counted list (`Intl.PluralRules`), not from these copies (backlog #8944).
