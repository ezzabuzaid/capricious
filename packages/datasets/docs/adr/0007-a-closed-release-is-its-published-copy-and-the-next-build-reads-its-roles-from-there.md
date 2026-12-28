# A closed release is its published copy, and the next build reads its roles from there

Status: Accepted 2026-12-22 (backlog #9583, #9608).

Decision-makers: Ezz (the owner), in the session bd8d860f. He asked for a survey of the leading dataset sourcing frameworks first. To "Once a release is published, is the published copy its final record, never rebuilt?" he picked "Yes". To a second copy outside Hugging Face he picked "No, Hugging Face is enough".

[ADR 0004](./0004-a-build-reads-bronze-as-of-the-release-point-and-writes-a-release-lock.md) lets `build` make any release again, as of its point in bronze. That point does not last: elt keeps the replaced versions of rows for 30 days by default, and the warehouse may be reset at any time. [ADR 0003](./0003-roles-are-assigned-once-per-group-by-an-elt-rule-and-splits-are-sql-selections.md) computes a query's role from its group's key, which was the group's smallest text, so a new query could change it (eval-dataset-builder's key is the session since later that day, #9616). On the live warehouse of 2026-12-22, 9 of the 441 kept queries searched before 2026-11-30 have another role by 2026-12-21.

## Decision

`build` writes the open release only. A closed release is its published copy, at its pinned commit, checked against the sha256 in the lock that git holds. Each release publishes the id, the release, the role and the group of every query. The next build reads them, skips the queries a closed release holds, and never computes a released role again. A fix to a closed release is a new release.

## Considered Options

- **Every release stays buildable.** It needs endless history, no reset after the first release, and the old code too. TFDS refuses it for the last reason: "users may accidentally generate an old version using the code from newer versions" (`dataset_builder.py`).
- **One growing table with a release date and a removal date for each question**, as LiveBench has. An old release is then a filter, but nothing stops an edit of an old row, so the pinned commit is still needed.

## Consequences

The warehouse can be reset at any time, and the 30-day default does not matter for a release. An old release cannot be run again with corrected code. The published copy becomes an input of the next build: when the Hub loses it, its queries and roles are lost. Ezz accepted that, with no second copy.

A new query that links a released dev query and a released test query stops the build, with the check `query-on-two-sides`, until a person resolves it. No leader has a written rule for the case. Ezz decided it on 2026-12-28 (#9649), and did not take the other option, to leave the query out and count it.

`DatasetBuilder.build` does this since 2026-12-22 (#9393).

## Confirmation

- Survey of 18 leaders on 2026-12-22: published versions are read, not rebuilt. DVC can do both while its cache lives. MTEB makes a `.v2` from the published data (`scripts/data/clean_and_update_tasks.py`).
