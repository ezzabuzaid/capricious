# 16. Linked groups join the queries that share a source, directly or through others

Status: accepted, 2026-12-30 (Ezz ruled on the paper, #12105). Superseded in part on 2026-12-31 by [ADR 0018](./0018-a-battery-makes-a-view-for-a-place-of-the-core-and-the-core-knows-no-battery.md): `LinkedGroups` has the entry `@capricious/datasets/linked-groups`, and no longer the main one.

## Context

`GroupRoles` keeps each group on one side, but the host must know the groups. Often it knows links: question 1 and question 2 were written from article A, and question 2 and question 3 from article B. All three belong on one side, though 1 and 3 share nothing. These are the connected components of a graph.

Without help, a host groups by one key and misses the chain, or writes a recursive query. An evaluation outside this package split its queries with no look at their sources, and some sources had queries on both sides. agent-backlog walks its duplicate pairs with a recursive query.

NeMo Curator and datatrove follow links the same way to cluster near-duplicates. scikit-learn's `GroupKFold` takes ready groups and computes none.

## Decision

`LinkedGroups` is in the main entry. It takes one or more views of `(query_id, group_key)`, where a query can have several rows, and gives the groups view that `GroupRoles` takes.

```ts
// src/silver/question-groups.ts
export default new LinkedGroups({
  name: 'silver_question',
  description: 'Questions that share an article, directly or through others.',
  from: [questionArticles],
});

// src/gold/help-desk/help-desk.ts
roles: new GroupRoles({ salt: 'help-desk', devShare: 0.5, groups: questionGroups.groups }),
```

- **Each groups view is already an input.** `from: [conversations, callDocuments]` joins the `ConversationGroups` of tool calls with a view of shared documents.
- **A key counts within its own view.** Conversation `12` and document `12` do not join. A host that wants one space of keys writes one view.
- **Nothing links by itself.** The host lists every view, so repeated or similar texts are linked only when it says so.

It is a `CompositeDataset` of elt, whose relations are `<name>_links`, `<name>_components` and `<name>_groups`. The last one has one row for each query, so any other view can read it.

| Input                                          | Result                                                            |
| ---------------------------------------------- | ----------------------------------------------------------------- |
| `group_key` is NULL                            | the query has no such link; with no other link it is alone        |
| a query is in no view                          | `missing-or-doubled-row` refuses the build and names it           |
| `group_key` is empty, or `query_id` is missing | the refresh fails and names the view: an empty key would join all |
| a row is there twice                           | one link                                                          |

**The key of a group is the smallest id of its queries, the shorter id first.** A link can be an address or a private id, so no link is published. The key can be the id of a query that the release leaves out, so a host keeps a query whose id is private out of the views. With ids that count up, a new query then never takes over the key.

**The components are computed in JavaScript, not in SQL.** This departs from [ADR 0003](./0003-roles-are-assigned-once-per-group-by-an-elt-rule-and-splits-are-sql-selections.md), where relating rows is SQL. A recursive query collects each pair of a group, so its time grows with the square of the group: 1.7 s for 1,000 queries that share one source, 7 s for 2,000 and 29 s for 4,000. In JavaScript 20,000 queries take under 20 ms.

**The build shows what linking can do wrong.**

- A new warning, `group-holds-most-queries`: one group has more than half of the queries of a subset, so it alone decides the side of most of them. One default source or one shared template does that. Today the build reports success with `test 0`.
- `query-on-two-sides` names the group and one frozen query of each side.

## Proof

A prototype ran in `capricious-datasets build` on 2026-12-30: a chain is one group, a removed link splits it at the next refresh, one key in two views joins nothing, and an empty key stops the refresh. With 20,000 queries it adds 0.4 s to a build of 11.5 s.

## Consequences

- A host with one key changes nothing: it gives its view to `GroupRoles`.
- agent-backlog keeps its recursive query for now. The new key would move 27 of its 61 duplicate queries to the other side, and comparisons and judgments stand on the sides of today. It moves when that dataset gets a new release.
- A new link can join two groups that a release froze on different sides. The frozen queries stay, and a new query of that group stops the build, as [ADR 0007](./0007-a-closed-release-is-its-published-copy-and-the-next-build-reads-its-roles-from-there.md) rules.
- A release publishes the group of a query and not its links. The links of a frozen query must stay in the views, or a new query of the same source can land on the other side with no error.
- Following every link makes groups grow, so such stops become more frequent with time.

## Rejected

- **A view with a recursive query.** It hangs on a large group, the case where the user most needs an answer.
- **Several rows for a query in the groups view, joined by `build`.** A second dataset could not read the result, and a view that a wrong join doubled would merge groups in silence, where `missing-or-doubled-row` refuses it today.
- **Links as an input of `GroupRoles`.** No relation would hold the result, and the release lock, which fingerprints views, would not see the rule.
- **A subpath.** It knows only queries and groups, which are words of the main entry.
- **Ready keys, such as the site of a URL.** Hosts disagree on what one site is, so the key stays in their SQL.
