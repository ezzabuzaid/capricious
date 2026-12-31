# The dataset framework is @capricious/datasets, and no other package imports it

Superseded in part on 2026-12-27 (backlog #11270) for what `@capricious/datasets` may import, in decisions 2 and 3. `@capricious/datasets` may now import `@capricious/collections` too, and still none of `run`, `stages`, `assessor` and `report`. The classes that hold a test collection and write its files moved from `@zukhruf/evals`, another repo, into that package of this repo ([ADR 0010 of collections](../../packages/collections/docs/adr/0010-a-test-collection-is-a-package-of-its-own-above-the-scorer.md)), so an import that the rule always allowed became one that it refused. Evaluation stays out of dataset sourcing: `@capricious/collections` also holds the pool and `RetrievalEvaluator`, and `@capricious/datasets` uses neither. `@capricious/collections` has the tag `scope:collections`, and the constraint of `scope:datasets` names it. No other project of this repo imports `@capricious/datasets`, as before.

Superseded in part on 2026-12-31 (#12123) for the reason of the one copy of elt. A `DatasetBuilder` is no part of a pipeline ([ADR 0020 of the package](../../packages/datasets/docs/adr/0020-a-dataset-reads-views-and-owns-none.md)); a second copy of elt still breaks the views that it reads.

Status: Accepted 2026-12-24 (backlog #10134). Decisions 2 and 3 are superseded in part on 2026-12-26 (backlog #11186), as the next paragraph says.

Revised 2026-12-26, after Ezz asked whether the boundary still made sense. **Still no other project of this repo imports `@capricious/datasets`, `@capricious/cli` included.** The reason is that a stage's lock tracks each package that its code reaches, through its dependencies and its peer dependencies. In the lock of agent-backlog's `apps/eval/search`, the judge stages track `@capricious/cli` and no `@eltjs` package. With datasets behind the cli, each release of elt (3 to 17 a day on 2026-12-21 to 26) would make them stale. The size of the install, which the options below give as the reason, is none: 4 packages and 3.4 MB on 98.9 MB. **`@capricious/datasets` may now import `@capricious/declarations`, and no other project.** Its command loads the files of a project with the loader of declared files, from the entry `@capricious/declarations/folder-loader`, so there is no second copy of it. A dataset project has no stage lock, and the packages of the judge that come with it are installed and never loaded. Evaluation stays out of dataset sourcing, which is Ezz's ruling of 2026-12-22: `run`, `stages`, `assessor` and `report` are refused as before. `@capricious/declarations` has the tag `scope:declarations`, and the constraint of `scope:datasets` names it.

Decision-makers: Ezz, on capricious as the home in place of littlebit (2026-12-24) and on the Apache-2.0 license (2026-12-25); the session of #10134, on the boundary from the evidence below.

The framework that builds a versioned evaluation dataset from raw sources (`DatasetBuilder`, `GroupRoles`, `Split`, `Subset`, `ReleaseLock` and the checks of a release) was agent-backlog's private `packages/datasets`. A ruling of 2026-12-18 gave it littlebit as its later home, but littlebit has no npm scope and publishes nothing. Five places in four repos build a retrieval evaluation dataset, and three of them do it by hand:

| Place                                                             | How         |
| ----------------------------------------------------------------- | ----------- |
| agent-backlog `apps/eval/dataset-builder`, the search dataset     | the package |
| agent-backlog `apps/eval/dataset-builder`, the duplicates dataset | the package |
| agent-plugin, the memory-curator eval                             | by hand     |
| a private repo                                                    | by hand     |
| Meddit `apps/backend/evals/evidence-search`                       | by hand     |

None of the four repos can import a private package of another, so the framework needs a home that publishes. Its source names nothing of agent-backlog's domain, so it needed no change of design to move.

## Decision

1. **The framework is the public package `@capricious/datasets`, in `packages/datasets`.** Its API, its glossary and its own ADRs moved as they were. The ADRs keep their numbers, since each package of this repo numbers its own.
2. **No other project of this repo imports it, and it imports none.** To source a dataset is not to evaluate a system: the engine reads a published dataset through `CollectionLoader`, whoever built it, and a dataset must not change when a system or a measure does.
3. **`@nx/enforce-module-boundaries` holds the rule.** The project has the tag `scope:datasets`. Every project is refused a dependency on that tag, and a project with the tag may depend on no project of this repo.

## Considered Options

- **zukhruf.** The framework runs on elt, and elt depends on `@zukhruf/*`, so the two repos would depend on each other.
- **littlebit, the ruling of 2026-12-18.** It has no npm scope, so the three builders written by hand would go on waiting.
- **Stay in agent-backlog.** The package is private there, so the other three repos could not install it.
- **A part of `@capricious/declarations` or `@capricious/cli`.** Every root would then install elt and its SQLite destination to read a collection that is already published.
- **`layer:island` of `@zukhruf/eslint` as the boundary.** It also refuses `process.env`, which the package gives to the `hf` process.

## Consequences

- This repo depends on `@eltjs/elt` and `@eltjs/elt-sqlite`, so the pre-push bump covers the `@eltjs` scope too.
- A host must install one copy of elt. elt recognises a `DatasetBuilder` in a pipeline by `instanceof`, and the builder recognises a `View` the same way, so a second copy breaks both. The package therefore takes `@eltjs/elt` and `@eltjs/elt-sqlite` as peer dependencies.
- The tests run the `hf` CLI offline, so CI installs it before the tests.
- An app of this repo that builds a dataset is refused too, until the constraint names it.

## Confirmation

- An import of `@capricious/datasets` in a file of `packages/run` fails lint, and so does an import of `@capricious/run` in a file of `packages/datasets`.
