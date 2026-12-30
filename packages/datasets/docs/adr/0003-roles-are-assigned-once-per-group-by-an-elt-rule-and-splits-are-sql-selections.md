# 3. Roles are assigned once per group by an elt rule, and splits are SQL selections

Superseded in part on 2026-12-21 (#9457) for the release of a query. A query's release is the first release whose build saw it, not the first cut-off on or after its first-seen time, so a query that reaches bronze late joins the next open release and a closed release never changes ([ADR 0006](./0006-a-query-joins-the-first-release-whose-build-saw-it.md)).

Superseded in part on 2026-12-22 (#9608) for "adding queries never moves an old one". A group's key was its smallest text, so a new query could change the key and with it the role of older queries (since #9616 eval-dataset-builder's key is the session). A released query keeps the role that its published release gives it ([ADR 0007](./0007-a-closed-release-is-its-published-copy-and-the-next-build-reads-its-roles-from-there.md)).

Superseded in part on 2026-12-22 (#9609) for the splits. Each subset holds its own splits, and a split has no minimum ([ADR 0008](./0008-a-builder-describes-one-dataset-and-each-subset-holds-its-own-splits.md)).

Superseded in part on 2026-12-22 (#9393) for the declared releases. `build` makes the release and names it by its date, with no cut-off ([ADR 0009](./0009-build-makes-the-release-and-the-upload-freezes-it.md)).

Superseded in part on 2026-12-23 for the elt rule. The roles are no elt rule any more: `GroupRoles` is a plain class that `build` asks for the role of each group, since no pipeline ran it as a rule after [ADR 0009](./0009-build-makes-the-release-and-the-upload-freezes-it.md) moved the sides into `build`. The hash is the same.

Superseded in part on 2026-12-30 (#12105) for relating rows in SQL. `LinkedGroups` joins linked queries with a JavaScript rule of elt, since a recursive query takes the square of the size of a group ([ADR 0016](./0016-linked-groups-join-the-queries-that-share-a-source-directly-or-through-others.md)).

Status: accepted, 2026-12-18 (Ezz ruled on the paper, #8990).

## Context

48 of 91 search test pairs of the published dataset share a session with a dev pair (fa8776b, probed 2026-12-18). Leaders split by the group that carries shared knowledge: CodeSearchNet by repository, SWE-bench and SWE-Gym by disjoint repositories, sklearn `GroupShuffleSplit`. Ezz ruled (2026-12-18) that the role is hashed by group. A hash needs code (SQLite has no sha256); relating rows is SQL (the per-row/relating rule of the framework doc).

## Decision

The project declares a silver table of `(query_id, group_key)`. `GroupRoles` is an elt `UniformRule` that writes `role = sha256(salt + ":" + group_key)[0] < devShare × 256 ? "dev" : "test"` once per query; its fingerprint is its salt and share, so the role never moves unless they change. A query's release is SQL: the first declared cut-off on or after its first-seen time. Each `Split` is a `View` over role and release, with a `minimum` checked before writing. `devShare` is one value for every release: the hash decides each query alone, so a new release feeds dev and test alike, and `fresh` is the test role of the newest release.

## Consequences

Adding queries never moves an old one. Releases are declared in code (TFDS `VERSION`, dbt seeds), so git shows when each closed.
