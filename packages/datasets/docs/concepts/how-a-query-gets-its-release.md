# How a query gets its release

A **release** is one frozen edition of a dataset ([GLOSSARY.md](../../GLOSSARY.md)). Each query belongs to exactly one release: **the first release whose build saw it**. `build` makes a draft named by the date of the data it read, and the upload freezes it. The next build takes only the queries that no frozen release holds. So a query that reaches bronze late joins the next release, and a frozen release never gains or loses a query. [ADR 0006](../adr/0006-a-query-joins-the-first-release-whose-build-saw-it.md) records the rule, and [ADR 0009](../adr/0009-build-makes-the-release-and-the-upload-freezes-it.md) who makes the release.

## An example: a session that arrives late

1. On 2026-12-30 an agent on devbox runs a search. Syncthing does not yet share that session with the Mac, so bronze does not have it.
2. On 2026-12-31 a build on the Mac makes the draft `2026-12-31`, and it is uploaded. The devbox query is not in it. The release is frozen.
3. On 2027-01-03 Syncthing brings the devbox session to the Mac, and the next copy puts it into bronze.
4. On 2027-01-31 a build makes the draft `2027-01-31`. No frozen release holds the devbox query, so it goes into this one.

| Query                           | Search ran | In bronze  | Release      |
| ------------------------------- | ---------- | ---------- | ------------ |
| A search of 2026-12-20, on time | 2026-12-20 | 2026-12-20 | `2026-12-31` |
| The devbox search, late         | 2026-12-30 | 2027-01-03 | `2027-01-31` |
| A search of 2027-01-10, on time | 2027-01-10 | 2027-01-10 | `2027-01-31` |

The published `2026-12-31` stays as it was. A reader who measured on it gets the same queries next month.

## Why not the time of the search

The search time is the event time: the time the agent ran the search. With the event time, the late devbox query would belong to `2026-12-31`, because it ran before that day. But `2026-12-31` is frozen and published. The query would then change a closed release, or the build would need a guard that finds such queries. With the rule of this page, bronze needs no freshness or reconciliation checks, so #9457, which asked for them, is closed (ruling of 2026-12-21, [docs/dataset-framework.md](https://github.com/ezzabuzaid/agent-backlog/blob/main/docs/dataset-framework.md)).

## Why not the time the query reached bronze

Bronze has a time for each row: the commit that wrote it (`committed_in`). That time could place a query too, but it is not stable. A reset of bronze, or a re-read after a new reader version, sets every row's `committed_in` again. On 2026-12-21, 19,894 of 19,943 sessions in bronze showed the reset of 2026-12-19. With this time, a reset would move old queries into the newest release.

The rule uses neither time. It uses the releases themselves: a query that an earlier release holds stays there. Only a query that no release holds yet goes into the next open release.

## The cost

A late query sits in a release that is dated after its search. In the example, a search of 2026-12-30 is in `2027-01-31`. A reader who groups the queries by the month of the search sees a few queries one release late. The rule accepts this cost, because a closed release that changes costs more: each result measured on it would no longer be reproducible.

## Evidence

- agent-backlog's [docs/dataset-framework.md](https://github.com/ezzabuzaid/agent-backlog/blob/main/docs/dataset-framework.md), the rulings of 2026-12-21 and 2026-12-22: a query's release is the first release whose build saw it, and `build` creates the release by itself. Bronze arrival time is not the record, because 19,894 of 19,943 sessions show the reset of 2026-12-19; #9457 is closed.
- `src/draft/draft-release.ts` takes the queries of the frozen releases first, and a row of the View only when none holds its id. `src/frozen-releases.test.ts` checks it with a frozen release and new rows.
- agent-backlog commits `2466d42` and `762a7b4`: the docs and both ADRs take this rule (Ezz, 2026-12-21).
