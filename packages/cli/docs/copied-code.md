# Copied code

This package keeps the copies below, each with its places, until the Rule of Three moves it.

**The load of one declared file (source code).**

- Places: `EvaluationLoader#load` in `src/evaluation-loader.ts` and `ComparisonLoader#load` in `src/comparison-loader.ts` (#7756, engine step).
- Same: the check that the name is a file's stem, the `import()` of its default export with a missing file read as not found, and the mapping of the schema's problems into the error.
- Changed: the error class (`DeclarationError` with `UnknownEvaluationError`, or with `UnknownComparisonError`) and the checks after the shape (an evaluation's systems and judge files; a comparison's evaluation by module identity and the checks its type cannot do).
- A fix to one copy is made in both, and the commit names both files. A third loader (for example of `judges/` or `collections/` on their own) moves the shared part into `src/declared-files.ts`, designed from the leaders, not from these copies.

**A temporary root that runs the bin (test code).**

- Places: `root` and `capricious` in `src/config.test.ts` (#7812) and `root` and `capricious` in `src/past-version.test.ts` (#7762). The second copy was `rootWith` and `score` in `src/expected-scores.test.ts` (#7760), deleted with the expected scores by #7762.
- Same: a temporary folder of `@zukhruf/fs` with the declared files written in it and a `node_modules` junction to the repository's, so the declarations' imports resolve; the bin run as `node src/cli.ts <command> --root <folder>` through `spawn`, with its exit code and output collected.
- Changed: the files each test writes (a config with `srcDir` and `outDir`, or one system whose run file a comparison names at a git revision) and the command it runs; `past-version.test.ts`'s root is also a git repository (`git init`, with no user or system git config), and its `capricious` also splits the output into lines.
- A fix to one copy is made in both, and the commit names both files. A third test that runs the bin on a temporary root moves the folder and the run into one test module of this package (backlog #7821), designed from the leaders' CLI test harnesses (Go's testscript), not from these copies.

**The read of a collection's files by its layout (source code).**

- Places: `CollectionLoader#read` in `src/collection-loader.ts` and `TopicsLoader#read` in `src/topics-loader.ts` (#8128).
- Same: the call of the layout on the file system, a `FileNotFoundError` read as the problem `<path> is missing` and a `RangeError`, `TypeError` or `SyntaxError` as its message, each a `TestCollectionError` that names the file system's root, with the refusal as its cause.
- Changed: the layout's method (`read`, which reads the qrels too, or `readTopics`, which opens no qrels file) and what it gives (`SplitData` or `TopicsData`).
- A fix to one copy is made in both, and the commit names both files. A third loader of a collection's files moves the mapping of a layout's refusal into one function of this package, designed from the leaders, not from these copies.
- Since ADR 0006 (2026-12-15) the same two classes also copy the split plumbing: the constructor's `layout` and `splits`, the `layout(split)` method, `snapshot()` of the file system, and the refusal of an undeclared split through `pickSplit` (`src/splits.ts`, shared, not copied). A fix to that plumbing is made in both classes as well; the third loader extracts it with the read.
