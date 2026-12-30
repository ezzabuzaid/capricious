# 18. A battery makes a view for a place of the core, and the core knows no battery

Status: accepted, 2026-12-30 (#12122). Ezz asked that batteries can be added without a change of the core, and approved this design. It changes the home of `LinkedGroups` in [ADR 0016](./0016-linked-groups-join-the-queries-that-share-a-source-directly-or-through-others.md) and the place of some errors in [ADR 0017](./0017-a-declaration-that-makes-no-sense-is-refused-by-a-family-with-one-leaf-for-each-next-step.md).

## Context

The core says what a dataset is: `DatasetBuilder`, `Corpus`, `Subset`, `Split` and `GroupRoles`, the checks and the command. A battery is a ready-made class for a job that many datasets have, such as finding the groups from links.

A build always read plain views, so it never knew a battery. Three things around it did. The command had `LinkedGroups` in its list of classes and checked its inputs, but not those of the other batteries. The error classes of the core held the sentences of the batteries. The main entry exported one battery, and a subpath the others. Each new battery would have changed all three.

## Decision

**A battery is a class that makes an elt `View`, or a composite that holds one, with the columns that one place of the core reads.**

| Place               | Columns                                     |
| ------------------- | ------------------------------------------- |
| `Corpus.view`       | `_id`, `title`, `text`, and the features    |
| `Subset.queries`    | `_id`, `text`, `at`, `reason`, and features |
| `Subset.qrels`      | `query-id`, `corpus-id`, `score`            |
| `GroupRoles.groups` | `query_id`, `group_key`                     |

A view written by hand and the view of a battery go in the same place. So a project uses a battery for one place and its own SQL for the next, and a battery can live in the project itself.

- **No interface and no registry.** Nothing in the core would read them: a file imports the battery that it uses, and elt's `View` is the type.
- **The command asks elt what is read.** After a refresh, `readDerivedStatus` with `of` names all that the declared datasets read, at any depth. The build is refused when no file declares one of them, since no refresh makes it and its old rows would be read. This holds for a view written by hand too.
- **A battery refuses a wrong declaration with `TypeError` or `RangeError`**, as elt refuses a wrong `View`. The command prints the file and the first line. The family `InvalidDeclaration` is for a declaration of the core.
- **Each battery has an entry of its own**, `@capricious/datasets/<battery>`, in `src/batteries/<battery>/`. The main entry is the core alone, so an import says which of the two it is.
- **Lint keeps the two apart.** No file of the core imports a battery, and a battery imports no file of the core and no other battery. So the batteries of this package stand where one from outside stands.

**The core changes only for a reason that holds with no battery at all.** A new way to fill a place is a battery. A new place, or a new kind of value in one, is the core.

## Consequences

- `LinkedGroups` moves from the main entry to `@capricious/datasets/linked-groups`.
- An input that no file declares is found after the refresh, not before it. On a new warehouse elt refuses it by itself, with the name of the missing table.
- A view that a person made in the warehouse by hand, outside elt, is still not found.
- One place is closed to a battery: only `GroupRoles` gives a group its side. An official split, or a split by time, needs a view of `group_key` and `role` there, which changes the release lock. It waits for the first dataset that has one (#12124).

## Rejected

- **A list `from` on each battery, which the command reads.** An author can forget it with no error, and it does not cover a view written by hand.
- **An error class for each mistake of a battery.** No code catches one, and the sentence at the throw site says what to do.
- **One subpath for all batteries.** Each new battery would change that shared entry.
- **A package for each battery.** None has a dependency or a version of its own.
