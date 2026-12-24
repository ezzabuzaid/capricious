# The dataset framework is @capricious/datasets, and no other package imports it

Status: Accepted 2026-12-24 (backlog #10134).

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
