# Copied code

This package keeps the copies below, each with its places, until the Rule of Three moves it.

**The load of one declared file (source code).**

- Moved at strike 3 (2026-12-15, #8014 step D3): the third loader, `DecisionLoader` in `src/decision-loader.ts`, came beside `EvaluationLoader` and `ComparisonLoader`. The shared part moved into `importDeclared` of `src/declared-files.ts`, shaped as c12's `loadConfig` and Vite's `loadConfigFromFile` give a config with the file it came from: the default export of `<folder>/<name>.ts` with its file, or `missing` with the names the folder has, for which each loader throws its own error. The three loaders call it.

**The evaluation that a declaration names, by module identity (source code).**

- Places: `ComparisonLoader#load` in `src/comparison-loader.ts` (#7756) and `DecisionLoader#load` in `src/decision-loader.ts` (#8014 step D3).
- Same: the name that is no other folder's file (an evaluation's; a comparison checks the decisions too, a decision the comparisons), `findOwners` of the declaration's `evaluation` in `evaluations/`, the `EvaluationLoader#load` of its owner with each problem of it prefixed `evaluation (<owner>):`, and the problem `evaluation: is not the default export of a file in <folder>` when no file owns it.
- Changed: the schema, the folder it clashes with, and the checks after (a comparison's design and split; a decision's selection, held-out splits, baseline, change and rule).
- A fix to one copy is made in both, and the commit names both files. A third declaration that names an evaluation moves the part into one function of `src/declared-files.ts`, designed from the leaders, not from these copies.

**The direction of each measure by its name (source code).**

- Places: the `higherIsBetter` map of the compare and report stages' definition in `Stages.from` of `src/stages.ts`, and the `higherIsBetter` map of the confirm stage's definition in `confirmStage` of `src/stages.ts` (#8014 change 6, 2026-12-15, when the measures became a list). The same knowledge, a measure's direction found by its name, is also in `score()` of `manyToOne` in `packages/report/src/report-page.ts`, which looks up one measure by its name; backlog #7927 counts these places.
- Same: `Object.fromEntries(measures.map(({ name, higherIsBetter }) => [name, higherIsBetter]))` over the evaluation's measures, so a stage's definition holds each direction and goes stale when one changes.
- Changed: the evaluation it reads (`evaluation.evaluation` of a loaded comparison, or `loaded.evaluation` of a decision's evaluation) and the definition it goes into.
- A fix to one copy is made in each, and the commit names `src/stages.ts` and `packages/report/src/report-page.ts`. A third place moves the lookup into one function, designed from the evals `Score` type (#7927), not from these copies.

**A temporary root that runs the bin (test code).**

- Places: `root` and `capricious` in `src/config.test.ts` (#7812) and `root` and `capricious` in `src/past-version.test.ts` (#7762). The tests of a decision (#8014 step D3) run on the second, whose root is a git repository, as a spent split needs one, and add no third copy. The second copy was `rootWith` and `score` in `src/expected-scores.test.ts` (#7760), deleted with the expected scores by #7762.
- Same: a temporary folder of `@zukhruf/fs` with the declared files written in it and a `node_modules` junction to the repository's, so the declarations' imports resolve; the bin run as `node src/cli.ts <command> --root <folder>` through `spawn`, with its exit code and output collected.
- Changed: the files each test writes (a config with `srcDir` and `outDir`, or one system whose run file a comparison names at a git revision) and the command it runs; `past-version.test.ts`'s root is also a git repository (`git init`, with no user or system git config), and its `capricious` also splits the output into lines.
- A fix to one copy is made in both, and the commit names both files. A third test that runs the bin on a temporary root moves the folder and the run into one test module of this package (backlog #7821), designed from the leaders' CLI test harnesses (Go's testscript), not from these copies.

**The read of a collection's files by its layout (source code).**

- Places: `CollectionLoader#read` in `src/collection-loader.ts` and `TopicsLoader#read` in `src/topics-loader.ts` (#8128).
- Same: the call of the layout on the file system, a `FileNotFoundError` read as the problem `<path> is missing` and a `RangeError`, `TypeError` or `SyntaxError` as its message, each a `TestCollectionError` that names the file system's root, with the refusal as its cause.
- Changed: the layout's method (`read`, which reads the qrels too, or `readTopics`, which opens no qrels file) and what it gives (`SplitData` or `TopicsData`).
- A fix to one copy is made in both, and the commit names both files. A third loader of a collection's files moves the mapping of a layout's refusal into one function of this package, designed from the leaders, not from these copies.
- Since ADR 0006 (2026-12-15) the same two classes also copy the split plumbing: the constructor's `layout` and `splits`, the `layout(split)` method, `snapshot()` of the file system, and the refusal of an undeclared split through `pickSplit` (`src/splits.ts`, shared, not copied). A fix to that plumbing is made in both classes as well; the third loader extracts it with the read.
