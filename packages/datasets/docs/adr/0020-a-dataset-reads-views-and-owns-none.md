# 20. A dataset reads views and owns none

Status: accepted, 2026-12-31 (Ezz ruled on the design, #12123). It supersedes point 4 of [ADR 0009](./0009-build-makes-the-release-and-the-upload-freezes-it.md), that the builder brings the views of its subsets into the pipeline.

## Context

`DatasetBuilder` was a `CompositeDataset` of elt, whose members were the views of its subsets. elt gives a view one owner, so a view of a dataset had no other place:

- The view that a battery makes, such as `rows` of a `Sample`, belongs to the battery. A subset could take it only through one more view that copied it.
- Two datasets with the same documents declared the corpus twice.

The claim gave nothing back. Each view of a dataset had a file of its own in every project, and the groups of a dataset were never owned: the command checked that a file declares them.

## Decision

**A `DatasetBuilder` is no part of the pipeline. It names the views that it reads.** A file default-exports each view, or the composite that holds it, and elt refreshes it once, whatever reads it.

```ts
new Subset({ name: 'asked', corpus, queries: sample.rows, splits });
```

**The command checks each view of a dataset before a refresh:** the corpus, the queries, the answers and the groups. When no file declares one, nothing is refreshed, and the message names the file of the dataset and the view. Without that check an old copy in the warehouse would be built, since the check after the refresh ([ADR 0018](./0018-a-battery-makes-a-view-for-a-place-of-the-core-and-the-core-knows-no-battery.md)) asks elt only what the SQL of a declared view reads.

**The command compares the names of tables, views and composites as SQLite does**, with no difference between `Desk` and `desk`. A composite is no relation, but it names its relations after itself, so `Links` and `links` would make `Links_groups` and `links_groups`, which are one table. It refuses two datasets of one name itself, in the same way, since elt no longer sees their names and they would share an output folder.

## Consequences

- A view that is written in the file of its dataset, or in a helper one folder deeper, is refused. It moves to a file of its own.
- Two files cannot export one view: another file imports it.
- A host with a `Pipeline` of its own gives it the views, and not the builder.
- The lock does not change: it holds the fingerprint of each view, by its name.

## Rejected

- **The command drops the views that it gave elt already.** A dataset would still claim them, and a pipeline outside the command would still refuse two datasets with one corpus.
- **elt takes one dataset with two owners.** It would have to say whose failure skips whom.
- **The extra view, with a line in the README.** Every user of a battery would write it.
