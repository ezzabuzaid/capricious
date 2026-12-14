# A collection declares its splits

Status: Accepted 2026-12-15 (backlog #8014, plan step D1).

Decision-makers: Ezz, on the shape (the approved plan step D1 of #8014: a split is a dimension of a collection, a breaking change with no path for the old names); the implementer session of D1, on the rest from the evidence below.

A collection was one split: `new CollectionLoader(fileSystem, new HfDatasetLayout({ subset, split: 'dev' }), scale, options)`. A dataset with a dev and a test split, or a subset with three splits, was declared once for each split. agent-backlog's root writes three collection files and three evaluations for each of its subsets, near copies that differ only in the split, and names each task after its split (`lookup-search-dev`). Each split's files hold the same file system, the same scale and the same `ignoreIdenticalIds`, and its evaluation the same systems, judge and measures.

The leaders keep the split apart from the collection's identity:

- **MTEB** declares one task for each dataset, with `eval_splits` in its `TaskMetadata`, and evaluates and reports each split of it apart; a task is not copied for each split.
- **DVC** expands one `foreach` stage of `dvc.yaml` into a stage for each item, named `<stage>@<item>`, so one declaration gives one stage for each item with a name that says which.
- **ir_datasets** names a split as part of the dataset's id (`beir/scifact/test`, `msmarco-passage/dev`): the corpus is the dataset's, and each split adds its queries and qrels.

Meddit's holdout is a held-out set with a corpus of its own, so it is not a split of its main collection: it stays a collection of its own.

## Decision

1. **A collection declares its splits.** `CollectionLoader(fileSystem, layout, scale, { ignoreIdenticalIds, splits })` and `TopicsLoader(fileSystem, layout, { ignoreIdenticalIds, splits })` take the layout as a function of the split, `(split: string) => Layout<Q>`, and `splits`, one or more names (`readonly [string, ...string[]]`). `load(split)` reads one split and refuses one that the collection does not declare with an `UnknownSplitError` that lists the splits. `snapshot()` stays one for the collection: the splits share the file system. **Caller-visible: every collection file changes, and `load()` takes a split.**
2. **A split names a stage, a folder and a part of a glob, so the evaluation's loader checks each name by the system key's rule**, `/^(?!\.{1,2}$)[\w.-]+$/`: letters, digits, `_`, `.` and `-`, not `.` or `..`, and declared once. Any other is a problem of the evaluation's `DeclarationError` at `collection.splits`. A looser rule would let a glob character into the score stage's judgments input, `judgments/<collection>/<split>/<judge>/*.json`: a split `d?v` would read the grades of `dev`.
3. **Each split is run, judged and scored apart, and its stages carry it after `@`, as DVC's `foreach` does:** `run:<collection>@<split>/<system>`, `judge:<collection>@<split>/<judge>`, `judge-check:<collection>@<split>/<judge>`, `score:<evaluation>@<split>`, and a past version's `score:<evaluation>@<split>:<system>@<blob 12>`. `compare:<comparison>` and `report:<comparison>` keep their names. Each stage of a split keys its result by the snapshot and the `toJSON()` of the split's layout. A judge stage pools the runs of every evaluation of its split and judge (`CollectionJudge` groups by collection, split and judge).
4. **Each split's outputs are in a folder of their own, beside the other splits':** `runs/<collection>/<split>/<system>.txt` and `.json`, `judgments/<collection>/<split>/<judge>/`, `judge-checks/<collection>/<split>/<judge>/`, `scores/<evaluation>/<split>/<system>.txt` and `scores/<evaluation>/<split>/unjudged/`. Sibling folders only: the engine refuses an output inside another stage's output.
5. **An evaluation runs every split of its collection**, and `run`, `judge`, `judge-check` and `score <evaluation>` target the stages of each split. A run's worker gets the split in its job and loads that split itself (ADR 0004).
6. **A comparison compares one split.** `split` of `Comparison` names it: needed when the evaluation's collection has more than one split, and the only split when it has one. The loaders take the splits as a literal tuple, `CollectionLoader<Q, const T extends Splits = Splits>` (and `TopicsLoader`'s alike), so `Comparison<typeof evaluation>` types `split` as one of them, required for a collection of several splits and optional for one, and `load(split)` and `layout(split)` take one of them; `layout` is a method, whose parameter is bivariant, so a loader of literal splits is still the `CollectionLoader` that `Evaluation` declares. For a declaration that skips the types, the loader refuses a comparison that names none of a collection of several splits, or one the collection lacks, with the splits in the problem. `qrels <evaluation>` takes `--split` by the same rule.

## Considered Options

- **The split in the evaluation**, a collection of every split and an evaluation that names one. An evaluation is still copied for each split, the near copies that this decision removes, and the runs and the judgments, which belong to the collection's split and not to an evaluation, would need the split from the evaluation to find their folder.
- **The split in the collection's id**, a collection for each split as before (ir_datasets' ids). It keeps three files for each subset that differ only in the split, and a fix of the file system or the scale goes into each.
- **A path for the old names.** Every stage name and path moves once, and a fallback that reads `runs/<collection>/<system>.txt` would keep two layouts alive; a root moves its committed files once instead.

## Consequences

- Every stage name and every output path moves once, so the first plan after this change sees every stage as new. A root moves its committed run files, judgments and judge checks to the folder of their split with `mv` (SciFact's to `test/`, its only split), and rewrites its lock; scores, verdicts and reports are derived and are written again.
- A past version is read from the new path only: `git rev-parse <at>:./runs/<collection>/<split>/<system>.txt`. A revision from before this change does not hold that file, so a comparison that names one is unresolved (`UnresolvedOperandError`) until it names a revision that holds the moved file. There is no fallback to the old path.
- A collection whose layout names no split, such as `JsonQrelsLayout`, declares one split, since each would read the same files.
- agent-backlog's root can declare one collection and one evaluation for each subset, with its splits, and one comparison for each split it compares.

## Confirmation

- `packages/cli/src/config.test.ts`, through the bin on a temporary root: a `BeirLayout` collection of the splits `dev` and `test` runs four run stages, `run:tiny@dev/<system>` and `run:tiny@test/<system>`, whose run files hold the queries of their split only, and `plan` shows a score stage for each split; a comparison of it with no `split`, or with a split it lacks, is refused with a problem that names `dev, test`; a split with `@`, `/` or a glob character, or one named twice, is refused at `collection.splits`; `qrels` with no `--split` exits 1 and names the splits.
- The same file, on that root: `run --workers 2` writes each split's run file with its own queries only; `score` writes each split's scores on its own queries only; `qrels --split dev` prints the dev qrels only; `compare` of a comparison of `dev`, and of `test`, tests 2 and 1 queries.
- `packages/cli/src/collection-loader.test.ts`: `load('train')` of a collection of `dev` and `test` is refused with an `UnknownSplitError` and is a type error; a comparison with no split, or with `split: 'train'`, of a collection of two splits is a type error (`@ts-expect-error`), and one of a collection of one split needs none.
- Every other test of `packages/cli` runs on a collection of one split, `test`, with the new stage names and paths.
