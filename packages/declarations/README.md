# @capricious/declarations

This package holds the types of the files that a capricious root declares, its collections, systems, judges, evaluations, comparisons, decisions, checks and `capricious.config.ts`, and the loaders that load each file and check its shape. It imports no stage and no command. It has four entries:

- `@capricious/declarations`: the declaration types, their errors, and the parts that read a loaded collection (`systemTopics`, `loadForJudge`, `pickSplit`). `loadForJudge` gives a split with the texts that its judge reads, and refuses a `judgeLayout` that lacks one with a `DeclarationError`. An `Evaluation` can declare `slices`, each a `PairSlice` of `@capricious/collections` ([ADR 0022](../../docs/adr/0022-a-slice-of-a-collection-is-scored-beside-the-whole-and-decides-nothing.md)).
- `@capricious/declarations/loaders`: `DeclarationLoader` and `loadConfig`. Each imports a declared file by an `import()` of its path, which `@zukhruf/incremental` cannot follow, so a stage whose code imports this entry is stale at every call. A `DeclarationLoader` lists and loads the files of one kind, `list('check')` and `load('check', name)`: an evaluation, a comparison, a decision or a check.
- `@capricious/declarations/collection`: what a collection file imports, `CollectionLoader` and its grades parts `HumanGrades` and `NoGrades`. Its option `judgeLayout` declares the layout that only a judge reads ([ADR 0021](../../docs/adr/0021-a-collection-declares-the-layout-that-only-its-judge-reads.md)). Its `readColumns(split, names)` gives named columns of the rows that `load(split)` reads.
- `@capricious/declarations/folder-loader`: the loader of a folder of declared files, `declaredFiles`, `importDeclared` and `DeclarationError`, for a package that declares things of its own in folders, as `@capricious/datasets` does. It imports neither a judge nor `@capricious/assessor`.

Each entry exports every type of this package that its declarations use. A type of another package, such as `GradeScale` of `@capricious/assessor` or `Measure` of `@zukhruf/evals`, comes from that package.

The words in these documents have one meaning each. See the glossary in [GLOSSARY.md](../../GLOSSARY.md).

## Use it

A root imports these types and loaders from `@capricious/cli` and `@capricious/cli/collection`, which re-export them, as `jest` re-exports `@jest/types`. The bin of `@capricious/cli` loads a root's files with them. The recipes [Declare an evaluation in folders](../../docs/recipes/declare-an-evaluation-in-folders.md) and [Load declared evaluations](../../docs/recipes/load-declared-evaluations.md) give the files and the loaders, and [Check a judge against a pass mark](../../docs/recipes/check-a-judge-against-a-pass-mark.md) gives the file of a check.

## How a declaration is loaded

The load of a declared file is the Strategy pattern of the Gang of Four (_Design Patterns_, 1994; [ADR 0023](../../docs/adr/0023-one-loader-loads-each-kind-of-declaration-by-a-strategy.md)):

- **Context**: `DeclarationLoader` (`src/declaration-loader.ts`). It has the steps that are the same for each kind. It finds the file, imports it, parses it with the schema of the kind, and checks that no other declaration has its name. It throws one `DeclarationError` with every problem of the file, or an `UnknownNameError`.
- **Strategy**: the interface `Kind` (`src/kind.ts`), which the package does not export. It has the schema of the kind and `resolve(source, loader)`, which applies the rules of that kind only. The loader's own registry names the kind, so a strategy cannot read the folder of another one.
- **The four strategies**: `evaluationKind`, `comparisonKind`, `decisionKind` and `checkKind`, each in the file of its name in `src/`.

The context gives itself to `resolve`. So a comparison and a decision get their evaluation with `loader.load('evaluation', name)`, and no kind imports the module of another kind at run time. The schemas of a collection and of a judge, which an evaluation and a check both use, are in `src/owned-pieces.ts`.

A `DeclarationLoader` loads each declaration once in its life, and keeps a failure and an unknown name too: a host that adds, moves or changes a file makes a new loader. So the evaluation of a loaded comparison or decision is the object that `load('evaluation', name)` gives.

To add a kind, add its noun to `DeclarationKind`. The type checker then asks for its folder in `folders`, its type in `LoadedDeclarations` and its strategy in the constructor of `DeclarationLoader`.

## Errors

| Error                               | When                                                                                                                                                                                                  |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DeclarationError`                  | A declared file does not load, its default export does not have the declared shape, or the `judgeLayout` of a collection lacks a query or a document of its split. It lists each problem of the file. |
| `UnknownNameError`                  | No declared file has the name. `kinds` lists each kind that the name was looked up in, `declaration` is the name, and `known` lists the names of those kinds.                                         |
| `TestCollectionError`               | The parts of a collection do not agree, a file of its layout is missing, or the layout refuses what a file holds. It lists each problem, and names the file system.                                   |
| `UnknownSplitError`                 | A loader's `load(split)`, or `qrels --split`, names a split that the collection does not declare, or `qrels` names none of a collection of more than one. `known` lists the splits.                   |
| `OtherRepositoryError`              | A comparison names a revision, and `GIT_DIR` names another repository than the root's folder is in, or that folder is in none.                                                                        |
| `MissingRepositoryError`            | A comparison names a revision, and `GIT_DIR` leads to no repository from the folder of the process.                                                                                                   |
| `FileNotFoundError` (`@zukhruf/fs`) | The srcDir of a loader, or the root of `loadConfig`, does not exist or is a file, or a declared folder is a file or a link whose target is gone. `root` is that folder.                               |

## API

The API reports are [etc/declarations.api.md](./etc/declarations.api.md), [etc/declarations.loaders.api.md](./etc/declarations.loaders.api.md), [etc/declarations.collection.api.md](./etc/declarations.collection.api.md) and [etc/declarations.folder-loader.api.md](./etc/declarations.folder-loader.api.md).

## Documentation

- [Copied code](./docs/copied-code.md)
