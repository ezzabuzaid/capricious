# 15. The queries of a dataset can be the tool calls that a product recorded

Status: accepted, 2026-12-30 (Ezz ruled on the paper, #12051). Amended on 2026-12-31 by [ADR 0018](./0018-a-battery-makes-a-view-for-a-place-of-the-core-and-the-core-knows-no-battery.md): the classes are in `src/batteries/tool-calls`, and import nothing of the core.

## Context

A search tool that a model calls, over MCP or inside an agent, gets its query as an argument of the call. A dataset of real questions reads them from where the calls were recorded. Today each host writes that in SQL: one private project parses JSON-RPC bodies in one view, tags the failed and empty calls in a second and groups them by conversation in a third.

Langfuse, LangSmith and Phoenix each make a dataset from recorded traces. This package has nothing for it.

## Decision

Three classes extend elt's `View`, so `Subset`, `GroupRoles` and the command take them as they are. They are the subpath `@capricious/datasets/tool-calls` (Ezz, 2026-12-30), and the main entry does not export them: it says what a dataset is, and this subpath is one origin of its queries. The subpath may import the rest of the package, and the rest never imports it.

```ts
import {
  ConversationGroups,
  InactivityGap,
  ToolCallQueries,
  ToolCalls,
} from '@capricious/datasets/tool-calls';

// silver/tool-calls.ts: the host maps its own record to tool calls
export default new ToolCalls({ into, name, description, sql });

// silver/query-groups.ts: the groups view of GroupRoles
export default new ConversationGroups({
  name: 'silver_query_groups',
  calls,
  withoutConversation: new InactivityGap({ minutes: 15 }), // or new OwnGroup()
});

// gold/article-search/queries.ts: the queries view of a subset
type SearchArguments = { question: string; corpus: 'articles' | 'tickets' };

export default new ToolCallQueries<SearchArguments>({
  name: 'gold_article_search_queries',
  calls,
  tool: 'search',
  query: 'question',
  where: { corpus: 'articles' },
});
```

**`ToolCalls` is the input: one row for each call, from any record.** It fixes the columns and their descriptions, so the other two cannot take a view of something else.

| Column            | Holds                                                      |
| ----------------- | ---------------------------------------------------------- |
| `call_id`         | the id of the call, unique in the view                     |
| `at`              | when it was made, ISO time with its offset                 |
| `tool`            | the name of the tool                                       |
| `arguments`       | the arguments as a JSON object; NULL when not recorded     |
| `conversation_id` | the conversation; NULL when not known, never an empty text |
| `user_id`         | who made it; NULL when not known. It is never published    |
| `failed`          | 0 when the call succeeded; any other value is a failure    |

**`ToolCallQueries` keeps each call of the tool that `where` does not exclude, and tags what it cannot publish.** The first reason that applies is given, in this order:

1. `call_failed`
2. `arguments_not_recorded`, or `arguments_unreadable` when they are not a JSON object
3. `filter_argument_missing`: a key of `where` is absent, so the call cannot be tested
4. `query_not_text`: the argument is absent or is not text
5. `empty_query`

`query` takes only a key whose value is text. `where` is equality on text, numbers and booleans, by JSON type and value. A host with a richer rule filters in its `ToolCalls` view.

**`ConversationGroups` groups every call, of any tool.** A builder has one `GroupRoles`, so a groups view of one tool would leave the queries of a second subset with no group.

- A known conversation has the key `conversation:<id>`, which a late call never moves.
- `withoutConversation` is a strategy with no default. `OwnGroup` gives each call its own group, so one conversation can be on both sides. `InactivityGap` joins the calls of one user until a pause, and its key is `call:<id of the first call>`. Calls with no `user_id` count as one user, so it can join several people.

**This package reads no trace store and no name says MCP.** A source of elt reads a store, and maps OpenTelemetry's names to these columns (elt #12052). An MCP server is the first recipe in the docs.

## Consequences

- [ADR 0002](./0002-a-dataset-builder-composes-an-elt-pipeline-and-owns-no-sql-engine.md) says that a project's tables run without this package. That ends for the views that use these classes, and 0002 gets a status paragraph.
- When a host moves from a request log to traces, only its `ToolCalls` view changes.
- The conversation id is published in the column `group`, as agent-backlog publishes its session id.
- A late call can join two gap groups that a release froze on different sides. The check `query-on-two-sides` then stops the build.
- One call is one query. agent-backlog's searches do not fit, since one Bash call can hold several.
- A host adds features with its own `View` over `ToolCallQueries`.

## Rejected

- **A primitive for MCP.** MCP says how a call is made, not where it is stored.
- **A class here that maps spans.** A store decides where an attribute is and what a missing one looks like: ClickHouse gives an empty text (probed 2026-12-30), so every call without a conversation would share one.
- **A package of its own.** Both outputs are this package's own shapes, and no other package may import this one ([ADR 0017](../../../../docs/adr/0017-the-dataset-framework-is-capricious-datasets-and-no-other-package-imports-it.md)), so one contract would live in two packages that cannot see each other.
- **`tool` on `ConversationGroups`.** On a real log, groups over every tool leave the searches without a conversation in the same groups as groups over that one tool.
