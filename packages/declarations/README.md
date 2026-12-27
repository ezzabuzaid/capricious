# @capricious/declarations

This package holds the types of the files that a capricious root declares, its collections, systems, judges, evaluations, comparisons, decisions, checks and `capricious.config.ts`, and the loaders that load each file and check its shape. It imports no stage and no command. It has four entries:

- `@capricious/declarations`: the declaration types, their errors, and the parts that read a loaded collection (`systemTopics`, `loadForJudge`, `pickSplit`). `loadForJudge` gives a split with the texts that its judge reads, and refuses a `judgeLayout` that lacks one with a `DeclarationError`. An `Evaluation` can declare `slices`, each a `PairSlice` of `@capricious/collections` ([ADR 0022](../../docs/adr/0022-a-slice-of-a-collection-is-scored-beside-the-whole-and-decides-nothing.md)).
- `@capricious/declarations/loaders`: `EvaluationLoader`, `ComparisonLoader`, `DecisionLoader`, `CheckLoader` and `loadConfig`. Each imports a declared file by an `import()` of its path, which `@zukhruf/incremental` cannot follow, so a stage whose code imports this entry is stale at every call. An `EvaluationLoader` loads each evaluation once in its life and keeps a failure too. A `ComparisonLoader` and a `DecisionLoader` are built with one, `new ComparisonLoader({ evaluations })`, so the evaluation of a loaded comparison or decision is the object that it gives.
- `@capricious/declarations/collection`: what a collection file imports, `CollectionLoader` and its grades parts `HumanGrades` and `NoGrades`. Its option `judgeLayout` declares the layout that only a judge reads ([ADR 0021](../../docs/adr/0021-a-collection-declares-the-layout-that-only-its-judge-reads.md)). Its `readColumns(split, names)` gives named columns of the rows that `load(split)` reads.
- `@capricious/declarations/folder-loader`: the loader of a folder of declared files, `declaredFiles`, `importDeclared` and `DeclarationError`, for a package that declares things of its own in folders, as `@capricious/datasets` does. It imports neither a judge nor `@capricious/assessor`.

Each entry exports every type of this package that its declarations use. A type of another package, such as `GradeScale` of `@capricious/assessor` or `Measure` of `@zukhruf/evals`, comes from that package.

The words in these documents have one meaning each. See the glossary in [GLOSSARY.md](../../GLOSSARY.md).

## Use it

A root imports these types and loaders from `@capricious/cli` and `@capricious/cli/collection`, which re-export them, as `jest` re-exports `@jest/types`. The bin of `@capricious/cli` loads a root's files with them. The recipes [Declare an evaluation in folders](../../docs/recipes/declare-an-evaluation-in-folders.md) and [Load declared evaluations](../../docs/recipes/load-declared-evaluations.md) give the files and the loaders, and [Check a judge against a pass mark](../../docs/recipes/check-a-judge-against-a-pass-mark.md) gives the file of a check.

## Errors

| Error                               | When                                                                                                                                                                                                  |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DeclarationError`                  | A declared file does not load, its default export does not have the declared shape, or the `judgeLayout` of a collection lacks a query or a document of its split. It lists each problem of the file. |
| `UnknownEvaluationError`            | No file of `evaluations/` has the name. `known` lists the names that the folder has.                                                                                                                  |
| `UnknownComparisonError`            | No file of `comparisons/` has the name. `known` lists the names that the folder has.                                                                                                                  |
| `UnknownDecisionError`              | No file of `decisions/` has the name. `known` lists the names that the folder has.                                                                                                                    |
| `UnknownCheckError`                 | No file of `checks/` has the name. `known` lists the names that the folder has.                                                                                                                       |
| `TestCollectionError`               | The parts of a collection do not agree, a file of its layout is missing, or the layout refuses what a file holds. It lists each problem, and names the file system.                                   |
| `UnknownSplitError`                 | A loader's `load(split)`, or `qrels --split`, names a split that the collection does not declare, or `qrels` names none of a collection of more than one. `known` lists the splits.                   |
| `OtherRepositoryError`              | A comparison names a revision, and `GIT_DIR` names another repository than the root's folder is in, or that folder is in none.                                                                        |
| `MissingRepositoryError`            | A comparison names a revision, and `GIT_DIR` leads to no repository from the folder of the process.                                                                                                   |
| `FileNotFoundError` (`@zukhruf/fs`) | The srcDir of a loader, or the root of `loadConfig`, does not exist or is a file, or a declared folder is a file or a link whose target is gone. `root` is that folder.                               |

## API

The API reports are [etc/declarations.api.md](./etc/declarations.api.md), [etc/declarations.loaders.api.md](./etc/declarations.loaders.api.md), [etc/declarations.collection.api.md](./etc/declarations.collection.api.md) and [etc/declarations.folder-loader.api.md](./etc/declarations.folder-loader.api.md).

## Documentation

- [Copied code](./docs/copied-code.md)
