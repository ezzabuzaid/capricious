# A query joins the first release whose build saw it

Superseded in part on 2026-12-22 (#9393) for the cut-off. A release takes what its build saw and no frozen release holds; the rest of this decision stays ([ADR 0009](./0009-build-makes-the-release-and-the-upload-freezes-it.md)).

Status: Accepted 2026-12-21 (backlog #8990, #9457).

Decision-makers: Ezz (the owner), in the session f7061933, on the split between a check on each bronze copy (#9457) and a release rule that needs no such check. He asked "don't you think the problem is we are ytying to freeze data "silver" from moving source "bronze"?", then said "shift left". To the question "A late query goes into the next open release, so bronze needs no completeness checks. Record this rule and close #9457?" he picked "Record and close". The session f7061933 proposed the options from the evidence.

A release is a named set of queries closed at a cut-off ([GLOSSARY.md](../../GLOSSARY.md)). [ADR 0003](./0003-roles-are-assigned-once-per-group-by-an-elt-rule-and-splits-are-sql-selections.md) put a query in "the first declared cut-off on or after its first-seen time". Bronze does not receive each query at the time the agent ran it. A machine whose sessions Syncthing has not shared yet sends them to bronze later. With the rule of ADR 0003, such a late query changes a release that is already closed. ADR 0003 first recorded the new rule as an "Amended on 2026-12-21" paragraph.

## Decision

A query's release is the first release whose build saw it. A release takes the queries in bronze up to its cut-off that no earlier release holds. A query that reaches bronze late goes into the next open release, and a closed release never gains or loses a query. Bronze needs no freshness or reconciliation checks for this, so #9457 is closed (agent-backlog commit 2466d42, [docs/dataset-framework.md](https://github.com/ezzabuzaid/agent-backlog/blob/main/docs/dataset-framework.md), ruling of 2026-12-21).

## Considered Options

- **Event time: "first seen" is the time of the step that ran the search.** A query that reaches bronze after its release closed belongs to that closed release, so the closed release changes.
- **Bronze arrival time: "first seen" is the commit that stored the row (`committed_in`).** A reset or a reader-version re-read sets the commit of every row again. On 2026-12-21, 19,894 of 19,943 sessions showed the 2026-12-19 reset ([docs/dataset-framework.md](https://github.com/ezzabuzaid/agent-backlog/blob/main/docs/dataset-framework.md)).
- **Freshness and reconciliation checks on each bronze copy (#9457).** These are the leaders' checks: [dbt source freshness](https://docs.getdbt.com/docs/deploy/source-freshness) and Soda reconciliation checks. They serve a consumer that needs the truth by event time and can change its outputs. A benchmark release must never change, so it does not need them.

## Consequences

A closed release is stable by construction: data can arrive as late as it likes and lands in the next open release. Bronze stays a plain copy with no completeness gate. A query can be in a later release than the time its agent ran it. The rule replaces the release part of ADR 0003; the role and split parts of ADR 0003 stay true.

No code assigns a query to a release yet. `Release` declares only a `name` and a `cutOff` (`src/release.ts`, which ADR 0009 removed); the build that selects each release's queries implements this rule.

## Confirmation

- agent-backlog commit 2466d42 records the ruling in [docs/dataset-framework.md](https://github.com/ezzabuzaid/agent-backlog/blob/main/docs/dataset-framework.md), in the `Release` entry of [GLOSSARY.md](../../GLOSSARY.md), and in the comment on `cutOff` in `src/release.ts`, which ADR 0009 removed.
- #9457 is done without a build: the bronze checks it asked for are not needed.
- Precedent: the TREC Deep Learning track publishes one query set per year, and a query belongs to the year it was collected ([TREC DL](https://microsoft.github.io/msmarco/TREC-Deep-Learning.html)). Stream processing separates event time from processing time, and gives late data a rule of its own ([Flink: event time and watermarks](https://nightlies.apache.org/flink/flink-docs-stable/docs/concepts/time/#event-time-and-watermarks), [lateness](https://nightlies.apache.org/flink/flink-docs-stable/docs/concepts/time/#lateness)).
