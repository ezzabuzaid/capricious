# 4. A build reads bronze as of the release point and writes a release lock

Superseded in part on 2026-12-22 (#9583) for a closed release. `build` writes the open release only, and a closed release is its published copy ([ADR 0007](./0007-a-closed-release-is-its-published-copy-and-the-next-build-reads-its-roles-from-there.md)).

Superseded in part on 2026-12-22 (#9609) for the lock's splits, which count the queries of each split of each subset, with no minimum ([ADR 0008](./0008-a-builder-describes-one-dataset-and-each-subset-holds-its-own-splits.md)).

Superseded in part on 2026-12-22 (#9393) for `build({ release })` and `ReleaseClosed`. `build()` takes nothing and reads the newest data ([ADR 0009](./0009-build-makes-the-release-and-the-upload-freezes-it.md)).

Superseded in part on 2026-12-22 (#9393) for the card. The card holds the prose of `card.md` and the files of each split; the counts and the funnel are in `release.lock.json` only.

Amended on 2026-12-28 (#10455) for what the lock says of the roles and of the views. Ezz approved the three decisions.

- The text of `GroupRoles.rule` is in `roles`, a field of its own. Before, the text was an entry of `rules` with the name `roles`. It replaced the fingerprint of a computed table with that name, and nothing showed it.
- `GroupRoles.groups` takes a `View`, and a plain table does not compile. elt keeps no definition of a plain table, so the lock could not say what made the groups.
- `fingerprints` replaces `rules`. It has the fingerprint that elt gives to each view of the dataset: each corpus, queries and qrels view, and the groups. Before, `rules` had the rule of each computed table of the warehouse. So a changed rule of a table that only a neighbor dataset reads moved the digest, and a failed row of that table stopped the build. A changed SQL of a view of the dataset itself did not show in `rules`. The fingerprint of a view covers all that the view reads ([ADR 0065 of elt](https://github.com/ezzabuzaid/elt/blob/main/packages/elt/docs/adr/0065-the-pipeline-records-what-each-derived-dataset-is-made-from.md)), so the lock names nothing below the views. `build` refuses only what the dataset reads: a dataset that is missing, not complete or without a fingerprint.

No release was frozen before this change, so no record has the old form.

Status: accepted, 2026-12-18 (Ezz ruled on the paper, #8990).

## Context

Bronze grows on every copy, so "the same inputs" needs a fixed point. DVC writes `dvc.lock` (inputs, params, output hashes), Dagster tags each materialization with its provenance, datatrove writes per-step stats, TFDS writes `checksums.tsv`.

## Decision

`build({ release })` reads bronze as of that release's point and writes `release.lock.json` into the output folder: the as-of point, every rule fingerprint, each gold table's row count and sha256, each split's size and minimum, the funnel (rows not kept, by reason) and every check result, plus a digest of all of it. A release whose lock exists with another digest is refused (`ReleaseClosed`).

## Consequences

Determinism is checked by comparing two digests. The card's counts and funnel come from the lock, so the card never disagrees with the data.
