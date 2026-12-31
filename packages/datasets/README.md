# @capricious/datasets

Builds a versioned evaluation dataset from raw sources in three layers, and writes each release as a Hugging Face dataset folder with a lock file. The layers are bronze (the source as it was copied), silver (facts of the domain) and gold (one consumer's shape). [elt](https://github.com/ezzabuzaid/elt) runs the copies and the derived tables; `MtebLayout` of [`@capricious/collections`](../collections) writes the Hugging Face layout, and `@zukhruf/hugging-face` the card. This package adds what turns tables into a dataset release: the sides (`dev` and `test`), splits, subsets, releases, the checks and the lock file. That is its core, the main entry. [Batteries](#batteries) make some of the views that a dataset needs, and each has an entry of its own.

The words in these documents have one meaning each. See the glossary in [GLOSSARY.md](./GLOSSARY.md).

The standing guide is agent-backlog's [docs/dataset-framework.md](https://github.com/ezzabuzaid/agent-backlog/blob/main/docs/dataset-framework.md).

## Install

```sh
npm install @capricious/datasets @eltjs/elt @eltjs/elt-sqlite
```

`@eltjs/elt` and `@eltjs/elt-sqlite` are peer dependencies: the host installs them itself, one copy of each. elt and this package recognise each other's objects by `instanceof`, so a second copy breaks a declaration.

## Declare a dataset

One file declares one dataset and default-exports it. It imports the SQL views that hold the corpus, the queries and the answers.

```ts
import {
  Corpus,
  DatasetBuilder,
  GroupRoles,
  Split,
  Subset,
} from '@capricious/datasets';

import duplicateGroups from '../../silver/duplicate-groups.ts';
import corpus from './corpus.ts';
import qrels from './qrels.ts';
import queries from './queries.ts';

export default new DatasetBuilder({
  name: 'ticket-duplicates',
  roles: new GroupRoles({
    salt: 'ticket-duplicates',
    devShare: 0.5,
    groups: duplicateGroups, // a silver view: (query_id, group_key)
  }),
  subsets: [
    new Subset({
      name: 'duplicate',
      corpus: new Corpus({ view: corpus }),
      queries,
      qrels, // leave it out when the dataset ships no answers
      splits: [
        new Split({ name: 'dev', role: 'dev' }),
        new Split({ name: 'test', role: 'test' }),
      ],
    }),
  ],
  repo: 'example/ticket-duplicates',
});
```

A dataset reads these views and owns none, so two datasets can import one view. A file default-exports each view, or the battery that holds it ([Build the datasets of a project](#build-the-datasets-of-a-project)).

A view gives these columns, by name:

| View    | Columns                                                                       |
| ------- | ----------------------------------------------------------------------------- |
| corpus  | `_id`, `title` (or NULL), `text`                                              |
| queries | `_id`, `text`, `at` (ISO time), `reason` (NULL, or why the query is left out) |
| qrels   | `query-id`, `corpus-id`, `score`                                              |
| groups  | `query_id`, `group_key`                                                       |

Each view is SQL that you write, or comes from a [battery](#batteries). A dataset can use one for its groups and your own SQL for its queries: a build sees views and not where they come from.

### Publish more facts of each query

A published query has `_id`, `text`, `at`, `release`, `role` and `group`. A subset can add its own facts, so that an evaluation can filter by them:

```ts
new Subset({
  name: 'search',
  corpus: new Corpus({ view: corpus }),
  queries, // the view also gives the columns project and automated
  features: { project: 'string', automated: 'bool' },
  splits,
});
```

The queries view gives one column for each feature: text for `string`, 0 or 1 for `bool`, and NULL when the fact is not known. The build publishes them as columns that can be null, in the order of the declaration, and gives them no meaning of its own.

A name has letters, digits and `_`, and starts with no digit. `id` and the columns of a query (`_id`, `text`, `at`, `release`, `role`, `group` and `reason`) are taken, in upper case too, and `__proto__` is refused.

### Publish more facts of each document

A published document has `_id`, `title` and `text`. Its corpus can add facts, so that an evaluation can show its judge another text than the one that the systems search:

```ts
const tickets = new Corpus({
  view: corpus, // the view also gives the columns filed and proven
  features: { filed: 'string', proven: 'bool' },
});
const subsets = [
  new Subset({ name: 'duplicate', corpus: tickets, queries, qrels, splits }),
  new Subset({
    name: 'merged-later',
    corpus: tickets,
    queries: laterQueries,
    qrels: laterQrels,
    splits,
  }),
];
```

The rules of a feature are those of a query's. Here the taken names are `_id`, `id`, `title` and `text`. Subsets that share a corpus have one corpus file, so they name one `Corpus`: two corpora over one view are refused, unless they give the same features with the same types in the same order.

An evaluation reads the columns with a `documents` format of [`MtebLayout`](../collections), such as `new TextDocument({ text: 'filed' })`, which refuses a document whose `filed` is null.

## Batteries

A battery is a ready-made class for a job that many datasets have. It makes an elt `View`, or a composite that holds one, with the columns that one place of a dataset reads ([the table](#declare-a-dataset)).

| Entry                                | Gives                                                     | Use it when                                         |
| ------------------------------------ | --------------------------------------------------------- | --------------------------------------------------- |
| `@capricious/datasets/linked-groups` | [the groups](#keep-linked-queries-on-one-side)            | you know which queries share a source               |
| `@capricious/datasets/tool-calls`    | [queries and groups](#use-recorded-tool-calls-as-queries) | the queries are arguments of calls to a search tool |
| `@capricious/datasets/sample`        | [fewer rows](#publish-a-sample-of-the-rows)               | you want to publish or label a part of the rows     |

When none fits, write the view yourself.

### Keep linked queries on one side

`GroupRoles` keeps each group on one side. Often the project does not know the groups, but it knows links: questions 1 and 2 were written from article A, and questions 2 and 3 from article B. All three belong on one side. `LinkedGroups` finds such groups:

```ts
// src/silver/question-groups.ts
import { LinkedGroups } from '@capricious/datasets/linked-groups';

import questionArticles from './question-articles.ts';

// a view: (query_id, group_key)

export default new LinkedGroups({
  name: 'silver_question',
  description: 'Questions that share an article, directly or through others.',
  from: [questionArticles],
});
```

The dataset takes its view `groups`:

```ts
const roles = new GroupRoles({
  salt: 'help-desk',
  devShare: 0.5,
  groups: questionGroups.groups,
});
```

A view of `from` has one row for each link, so a query can have several rows. `from` takes any groups view, such as `ConversationGroups` or the `groups` of other linked groups. A file default-exports each of them. A key counts within its own view: conversation `12` and article `12` do not join.

| Input                                                                         | Result                                                        |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `group_key` is NULL                                                           | the row links nothing; a query with no other link is alone    |
| a query is in no view                                                         | `missing-or-doubled-row` refuses the build and names it       |
| `group_key` is empty or not text, or `query_id` is missing, empty or not text | the refresh fails, and the message names the view and the row |
| a row is there twice                                                          | one link                                                      |

The key of a group is the smallest id of its queries, the shorter id first. The release publishes that key and no link. The key can be the id of a query that the release leaves out, so keep a query whose id is private out of the views of `from`. Keep the links of a frozen query in the views: without them, a new query of the same source can get the other side with no error.

It is an elt `CompositeDataset` of `<name>_links`, `<name>_components` and `<name>_groups`. The last one has one row for each query, and any view can read it. The decisions are in [ADR 0016](./docs/adr/0016-linked-groups-join-the-queries-that-share-a-source-directly-or-through-others.md).

### Use recorded tool calls as queries

When a model calls a search tool, the query is an argument of the call. `@capricious/datasets/tool-calls` makes the queries and the groups of a dataset from such calls, wherever a product recorded them. This example reads the request log of an MCP server, which bronze copied to the table `mcp_requests`.

First, one view maps the log to tool calls, one row for each call:

```ts
// src/silver/tool-calls.ts
import { ToolCalls } from '@capricious/datasets/tool-calls';

import { destination } from '../destination.ts';

export default new ToolCalls({
  into: destination,
  name: 'silver_tool_calls',
  description: 'Each tools/call request of the MCP server.',
  sql: `
    SELECT
      CAST(id AS TEXT) AS call_id,
      at,
      request ->> '$.params.name' AS tool,
      request -> '$.params.arguments' AS arguments,
      nullif(session_id, '') AS conversation_id,
      user_id,
      status IS NOT 200 AS failed
    FROM (
      SELECT *, CASE WHEN json_valid(body) THEN body END AS request
      FROM mcp_requests
    )
    WHERE request ->> '$.method' = 'tools/call'
  `,
});
```

| Column            | Holds                                                      |
| ----------------- | ---------------------------------------------------------- |
| `call_id`         | the id of the call, as text, unique in the view            |
| `at`              | when it was made, ISO time with its offset                 |
| `tool`            | the name of the tool                                       |
| `arguments`       | the arguments as a JSON object; NULL when not recorded     |
| `conversation_id` | the conversation; NULL when not known, never an empty text |
| `user_id`         | who made it; NULL when not known. It is never published    |
| `failed`          | 0 when the call succeeded; any other value is a failure    |

An MCP server can answer a failed tool with status 200 and `isError` in the result. When the log has the response, read `failed` from it too.

Then the queries view of a subset takes the calls of one tool:

```ts
// src/gold/article-search/queries.ts
import { ToolCallQueries } from '@capricious/datasets/tool-calls';

import calls from '../../silver/tool-calls.ts';

type SearchArguments = { question: string; corpus: 'articles' | 'tickets' };

export default new ToolCallQueries<SearchArguments>({
  name: 'gold_article_search_queries',
  calls,
  tool: 'search',
  query: 'question', // the argument that is the text of the query
  where: { corpus: 'articles' }, // leave it out to take every call of the tool
});
```

`where` compares text, numbers and booleans, by JSON type and value. A call with another value is not in the view. For a richer rule, filter in the `ToolCalls` view. Without `SearchArguments`, any name is accepted.

A call that cannot be published stays in the view with its reason, and the lock counts it. The first reason that applies is given:

| Reason                    | When                                                                      |
| ------------------------- | ------------------------------------------------------------------------- |
| `call_failed`             | `failed` is not 0                                                         |
| `arguments_not_recorded`  | `arguments` is NULL                                                       |
| `arguments_unreadable`    | `arguments` is not a JSON object                                          |
| `filter_argument_missing` | the call does not have an argument of `where`, so it cannot be tested     |
| `query_not_text`          | the call does not have the argument of `query`, or it is not text         |
| `empty_query`             | the text of the query is empty, or has only spaces, tabs and line endings |

Last, the groups view of `GroupRoles` takes the calls of every tool, so all subsets of the dataset share it:

```ts
// src/silver/query-groups.ts
import {
  ConversationGroups,
  InactivityGap,
} from '@capricious/datasets/tool-calls';

import calls from './tool-calls.ts';

export default new ConversationGroups({
  name: 'silver_query_groups',
  calls,
  withoutConversation: new InactivityGap({ minutes: 15 }),
});
```

A known conversation is one group, with the key `conversation:<id>`. The key is published in the column `group`. `withoutConversation` says what to do with the other calls:

| Strategy                         | A group is                                                                                           | Its risk                                                |
| -------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `new InactivityGap({ minutes })` | the calls of one user, until a pause longer than `minutes`; its key is `call:<id of the first call>` | calls with no `user_id` count as one user               |
| `new OwnGroup()`                 | one call; its key is `call:<its id>`                                                                 | one conversation can be on both sides, `dev` and `test` |

The decisions are in [ADR 0015](./docs/adr/0015-the-queries-of-a-dataset-can-be-the-tool-calls-that-a-product-recorded.md).

### Publish a sample of the rows

`Sample` draws a part of the rows of a view, and draws the same ones again at the next build:

```ts
// src/gold/help-desk/sample.ts
import { Sample, StratumSize } from '@capricious/datasets/sample';

import supportQuestions from '../../silver/support-questions.ts';

// a view with _id, reason and the columns of the draw

export default new Sample({
  name: 'gold_help_desk_sample',
  from: supportQuestions,
  salt: 'help-desk-sample',
  draw: new StratumSize({ rows: 20, by: ['topic'] }),
});
```

Its view `rows` has every row and column of `from`. A row that is not drawn has the reason `not_drawn`, which the lock counts. When `from` gives the columns of a queries view, a subset takes `rows` as it is:

```ts
new Subset({ name: 'asked', corpus, queries: sample.rows, splits });
```

| `draw`                                         | Takes                                               | When rows arrive             |
| ---------------------------------------------- | --------------------------------------------------- | ---------------------------- |
| `new SampleRate({ share: 0.1 })`               | about 10 % of the rows                              | no drawn row leaves          |
| `new SampleSize({ rows: 100 })`                | 100 rows in all                                     | a new row can push a row out |
| `new StratumSize({ rows: 20, by: ['topic'] })` | 20 rows of each topic, or all of a topic with fewer | a new row can push a row out |

- **The number of a row depends on the salt and its `_id` alone.** An edited text and another order of the rows change no draw. A larger size with the same salt holds the smaller one. With `StratumSize`, a row that gets another value in a column of `by` moves to that stratum.
- **A row that has a reason already** keeps it and takes no place.
- **A cap and then a total** are two samples, each with its own salt: `StratumSize({ rows: 2, by: ['site'] })`, and `SampleSize({ rows: 100 })` from its `rows`. Two samples with one salt are refused.
- **A count holds for one draw.** A frozen query stays in the dataset, so after some releases it can hold more than the count. A rate has no such limit.
- **Give `GroupRoles` groups of all rows**, not only of the drawn ones, or a link through a row that is not drawn is lost.
- **Name a sample once in a query.** SQLite expands a view at each name, and refuses a statement that grows too large.

> **The plain mean over a `StratumSize` sample is not the score of all rows.** A topic with 20 rows counts as much there as one with 2,000. Report each topic alone, or weight it with its total:
>
> ```sql
> SELECT topic, count(*) FILTER (WHERE reason IS NULL) AS drawn,
>   count(*) FILTER (WHERE reason IS NULL OR reason = 'not_drawn') AS total
> FROM gold_help_desk_sample_rows
> GROUP BY topic
> ```
>
> The numbers are those of this draw, not of a dataset with earlier releases in it.

The decisions are in [ADR 0019](./docs/adr/0019-a-sample-gives-each-row-a-number-that-stays-and-draws-the-lowest.md).

### Write your own battery

When several of your datasets need the same view, put it in a class of your own. It needs elt alone, and nothing registers it:

```ts
// src/lib/author-groups.ts: a helper, so the command does not load it
import { type SQLiteDestination, View } from '@eltjs/elt-sqlite';

/** The groups of GroupRoles: the queries of one author. */
export class AuthorGroups extends View {
  constructor({
    into,
    name,
    from,
  }: {
    into: SQLiteDestination;
    name: string;
    from: View; // gives query_id and author
  }) {
    super({
      into,
      name,
      description: `Each query of ${from.name} with its author as its group.`,
      columns: { query_id: 'The query.', group_key: 'Its author.' },
      sql: `SELECT query_id, author AS group_key FROM "${from.name}"`,
    });
  }
}
```

A file of `src/silver` default-exports `new AuthorGroups({ … })`, and `GroupRoles` takes it. For a wrong option, throw a `TypeError` or a `RangeError` with one line that says what to do: the command prints it with the file. The decisions are in [ADR 0018](./docs/adr/0018-a-battery-makes-a-view-for-a-place-of-the-core-and-the-core-knows-no-battery.md).

## Build the datasets of a project

```sh
npx capricious-datasets build
```

In a project that also has `@capricious/cli`, `npx capricious datasets build` starts the same command. The command finds the declarations by their folder, refreshes every table in one run of elt, and builds each dataset:

| File                          | Its default export                                                                  |
| ----------------------------- | ----------------------------------------------------------------------------------- |
| `src/bronze/<name>.ts`        | a `Connection` of elt                                                               |
| `src/silver/<name>.ts`        | a derived dataset of elt, such as a `View`, a `ComputedDataset` or a `LinkedGroups` |
| `src/gold/<folder>/<name>.ts` | the same, or a `DatasetBuilder` with `card.md` beside its file                      |

A file one folder deeper is a helper, and the command never loads it. A file directly in `src/gold` is refused, with the place to move it to. Two datasets with one name or one `repo` are refused, since they would replace each other. A folder of `src/gold` can be a symbolic link; Node then finds the imports of its files from their real place. A file default-exports each view and table that a dataset or another view reads, or the battery that holds it, as no refresh makes it otherwise. The command checks the views of each dataset before the refresh. After it, the command asks elt what the declared views and tables read, at any depth. It refuses the build when no file declares one of them, for example because its file was deleted, and names what reads it. Every declaration writes one SQLite file, whose folder the command closes to other users (mode 0700). elt puts each table after what it reads.

| Command   | What it does                                                                                         |
| --------- | ---------------------------------------------------------------------------------------------------- |
| `build`   | refreshes every table and writes the draft of each dataset                                           |
| `stage`   | uploads each draft to a trial server on this machine ([Try a draft](#try-a-draft-on-a-trial-server)) |
| `publish` | uploads one draft to Hugging Face and writes its record ([Publish a draft](#publish-a-draft))        |

| Argument            | What it does                                                                                                                |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `[dataset...]`      | `build` and `stage` take only the datasets of these names; `build` still refreshes every table. `publish` takes exactly one |
| `--no-refresh`      | `build` alone: builds again from the tables of the last refresh, and reads no source                                        |
| `--yes`             | `publish` alone: uploads. Without it, `publish` shows what it would do                                                      |
| `--root <folder>`   | the folder of the project (default: the working directory)                                                                  |
| `--env-file <file>` | loads the variables of a file before the declarations load; relative to the working directory                               |

A dataset goes to `output/<dataset>`, and its upload records are in `releases/<dataset>`, a folder that must be there. Results are on stdout and errors on stderr.

For each dataset, `build` prints the queries of each split, then each warning that has rows, with its count and its first five rows ([The checks](#the-checks)), then what was left out, the digest and the folder:

```
help-desk
  asked: dev 2, test 1
  warn group-holds-most-queries: 1
    - The group 12 of silver_question_groups has 2 of the 3 queries of the subset asked, so it alone decides the side of most of them.
  left out of gold_help_desk_queries: empty 1
  digest 7e48…
  output/help-desk
```

`--no-refresh` is refused when the last refresh did not finish, or when a `.ts` file of `src` changed since; `card.md` can change. The command keeps what it refreshed in `<warehouse>.refreshed.json`. It does not see a change of a package, of an environment variable or of any other file, so run without `--no-refresh` after one.

| Exit code | When                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0         | every dataset is built, or staged. For `publish`: the dataset is published, was published before, or its plan is shown                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 1         | nothing is built, as a file does not declare what its folder holds, the refresh failed, the datasets read a view or table that no file declares, or `--no-refresh` is refused; or a dataset failed, which does not stop the others. For `stage`: a file is wrong, the trial server did not start, or a dataset is not built, its lock is not as the build wrote it or its upload failed, which does not stop the others. For `publish`: the draft or the repository is refused, or the upload failed or cannot be read back; the message says what to do |
| 2         | a wrong command line, such as a name that no dataset has, `stage --no-refresh`, or `publish` with no name                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 9         | Node cannot read the file of `--env-file`, which it reads itself before the command starts                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

Ctrl-C stops the run and ends the command by SIGINT. When a declaration leaves something open, such as a server, the command names it on stderr one second after the work, and ends. The decisions are in [ADR 0011](./docs/adr/0011-one-command-finds-the-declarations-by-their-folder-refreshes-every-table-and-builds-the-datasets.md).

## What a build writes

`build` writes a draft into `output/<dataset>`, named by the date of the data it read:

```
output/ticket-duplicates/
  README.md                       the card: the prose, and the files of each split
  corpus.parquet
  queries/duplicate/dev.parquet   and test.parquet
  qrels/duplicate/dev.parquet     and test.parquet
  release.lock.json               counts, the sha256 of each file, what was left out and why, the checks
```

`build` asks elt's `readDerivedStatus` for the views of the dataset (each corpus, queries and qrels view, and the groups) and for all that they read. It refuses the warehouse (`WarehouseNotReady`) in two cases:

- One of them is missing, is not `current`, or has failed or pending inputs. Rows would be missing with no sign of it, so run the pipeline to the end first.
- One of them is complete but has no fingerprint, so the lock could not say how it was made. Run the pipeline again: this occurs after a run that ended well, when a view gave no answer in time, and when an older elt refreshed the warehouse last. If the same names come back, elt cannot trace them. Declare a dataset that no pipeline declares any more, or drop its table, and look for datasets that read each other. A computed dataset also has no fingerprint while it keeps a row that an older rule may have made, such as the row of an input that is gone, for example a file that the storage lost. Bring the input back, or remove its row, and run again.

A table or view that the dataset does not read stops nothing.

`build` does not see rows that were copied after the last refresh (elt #11794). A program that calls `build` itself must run the whole pipeline first, as the command does.

The lock keeps the fingerprint of each view of the dataset. It covers the definition of the view and of all that the view reads. The digest can move when nothing of the dataset changed: `asOf` moves with each run of the pipeline, and a changed comment in the SQL of a view moves its fingerprint.

The next build replaces the draft. When a build fails or a check refuses it, the folder stays as it was.

## Try a draft on a trial server

```sh
npx capricious-datasets stage
```

It uploads `output/<dataset>` of each dataset, or only of those that are named, to a trial server on this machine. An evaluation then reads the draft as it would read the published dataset. It refreshes and builds nothing, so run `build` first:

```
started the trial server at http://127.0.0.1:18182
ticket-duplicates
  release 2026-12-26, digest <the digest of the lock>
  <the URL of the commit>
1 staged, 0 failed
```

The command needs a Docker engine on this machine and the `hf` CLI on the PATH. It starts the server itself, in the container `capricious-dataset-hub`, and the next run finds it there. The server keeps running after the command, and starts again with Docker. An engine over `ssh://` is refused.

An evaluation reads the server at `http://127.0.0.1:18182`, with no token. The command gives `hf` the address and the token of the server, and tells it to use no proxy for that address. What the shell has in `HF_ENDPOINT`, `HF_TOKEN` or `HTTP_PROXY` is not used, so a trial cannot leave this machine.

After the upload, the repo on the server holds the files of the draft and no others. All projects of a machine share the server, and a `repo` there holds the last draft that was staged.

To remove the server, run `docker rm --force capricious-dataset-hub`; its data is in the volume of the same name. The decisions are in [ADR 0012](./docs/adr/0012-stage-uploads-a-draft-to-a-trial-server-that-the-command-starts-itself.md).

## Publish a draft

```sh
npx capricious-datasets publish ticket-duplicates
```

It shows what it would do, and uploads nothing:

```
ticket-duplicates 2026-12-26 -> example/ticket-duplicates (private)
  duplicate: dev 26, test 22
  digest <the digest of the lock>
  7 files to upload, 0 to delete
Nothing is uploaded. Run it again with --yes to publish.
```

The plan also names each file that the upload deletes. For a first release it names each file that the repository has already and that the upload replaces. For a later one it names `README.md` when someone changed it after the last release, such as on the website.

With `--yes` it prints the same plan, uploads the draft with the `hf` CLI, downloads the commit again, compares each file, and writes the record:

```
  published https://huggingface.co/datasets/example/ticket-duplicates/commit/<commit>
  wrote releases/ticket-duplicates/2026-12-26.json: commit it to git
  a consumer reads example/ticket-duplicates@<commit>
```

Commit the record. A machine that does not have it cannot publish the next release.

The `hf` CLI must be on the PATH and logged in, or have its token in `HF_TOKEN`. The repository must exist. Make it once, private: `hf repos create <repo> --repo-type dataset --private`.

`publish` refuses, before it uploads:

- a draft that is not as the build wrote it: a changed or missing file
- a draft that was built without the newest release, such as one that another machine published, or from older data than it
- a repository that holds a release with no record in `releases/<dataset>`, or that has another name now
- `HF_ENDPOINT` or `HUGGINGFACE_CO_STAGING` that names another server

It uploads a copy of the files that the lock names, and nothing else that is in `output/<dataset>`. It deletes only the files that the last release had and the new one does not have. Other files in the repository stay.

When a run stops or fails, run the same command again. It uploads only what is missing, and writes the record.

### A release that no record names

A run that stopped after the upload leaves a release with no record. The same command writes it. After another `build` the draft is gone, so `publish` refuses, and no machine has the record. Take the published files back as the draft, with the commit that the message names, and publish again:

```sh
rm -r output/ticket-duplicates
hf download example/ticket-duplicates --repo-type dataset --revision <commit> \
  --include README.md --include release.lock.json --include '*.parquet' \
  --local-dir output/ticket-duplicates
npx capricious-datasets publish ticket-duplicates --yes
```

It uploads nothing new, and writes the record. Then build again.

The decisions are in [ADR 0013](./docs/adr/0013-publish-uploads-a-draft-with-hf-and-writes-its-record.md).

## Freeze a release

An upload to Hugging Face freezes the draft. `stage` uploads to a trial server, leaves no record and freezes nothing. `publish` leaves one record in the `releases` folder, `<release>.json`: `{ "commit": "<the commit on Hugging Face>", "lock": <release.lock.json> }`. From then on, `build` reads that release at its commit with the `hf` CLI, which must be on the PATH and logged in, compares each file with the record, and keeps each of its queries with its text, side, group, features and answers. A feature that the frozen release does not have is null for its queries.

A document that only a frozen answer still names stays in the corpus. Its title, text and features are those of the newest release that holds it, in any subset of the corpus. That release can hold it in two corpora, when it was in two views whose subsets share a corpus now: the corpus that the release declared first gives the row, and when that one does not hold it, the others follow by the name of the first subset of each. So a column that this release does not have is null for it, also when an older release had the column. A query is different: it keeps the values of its first release, since its answers were given to that text. A document is not frozen, and each release publishes it as the view has it on that day. The newest release is then the last state of a deleted one.

The lock says what was declared, so a later declaration can add a subset, add a feature or drop one, and nothing else. A frozen subset stays declared under its name, with answers or without them as it was frozen, and its features and those of its corpus keep their types and the spelling of their names. Another shape is another dataset with its own `repo`. Only a query that no frozen release holds gets a side, and it follows its group when the group has a frozen query. A second draft on the day of a frozen release is `<date>.2`.

## The checks

`build` runs its checks before it writes. These refuse the draft with `ReleaseRefused`:

| Check                    | Fails when                                                                                                          |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `query-on-two-sides`     | a query is on `dev` and on `test`                                                                                   |
| `missing-or-doubled-row` | an id is there twice, a query has no group or no answer, or an answer names a query or a document that is not there |
| `subset-with-no-query`   | the view of a subset keeps no query, and no frozen release has one of it                                            |
| `published-copy-changed` | a file of a frozen release, the card too, is missing or differs from its record                                     |

`query-on-two-sides` names the group of each side, and the frozen query that put it there, when there is one.

These warn. The lock counts their rows, and the command `build` prints each count that is not 0, with the first five rows:

| Warning                        | Counts                                                                                                                                                                                                                                                                               |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `near-duplicates-on-two-sides` | the pairs of queries with almost the same words (token Jaccard 0.6 or more) on different sides                                                                                                                                                                                       |
| `group-holds-most-queries`     | the subsets in which one group of two or more queries has more than half of the queries, frozen ones too, so it alone decides the side of most of them. It does not look at a split that takes only the `newest` release. Often one default source or one shared template links them |

## Errors

| Error                | When                                                                                                                                                                                                                                                                                   |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ReleaseRefused`     | a check found rows that must not be in a release. `failures` names each check and its rows. Fix the data or the rule that made it.                                                                                                                                                     |
| `InvalidDeclaration` | a declaration, or the `output` that `build` gets, makes no sense. It is a family: the class of the error names one situation, such as `MissingColumnsError`, and its message says which part to change.                                                                                |
| `InvalidReleaseLock` | the record of an upload in the `releases` folder is not one, or the content of its lock does not hash to its digest. Take the file from git.                                                                                                                                           |
| `WarehouseNotReady`  | the warehouse cannot be built from: nothing was loaded into it, or a view of the dataset, or a table or view that it reads, is missing, is not complete or has no fingerprint. Run the pipeline to the end; for a missing fingerprint, run it again, and read the message if it stays. |

`build` rejects with Node's `ENOENT` when `card.md` or the `releases` folder is not there. A person can fix each error of the table, so `report` of `@zukhruf/errors` gives its message and no stack.

Catch `InvalidDeclaration` for each refused declaration of the core, or one class of the family when its next step matters. The main entry exports them all. A battery refuses a wrong option with the `TypeError` or `RangeError` of JavaScript, as elt refuses a wrong `View` ([ADR 0017](./docs/adr/0017-a-declaration-that-makes-no-sense-is-refused-by-a-family-with-one-leaf-for-each-next-step.md)).

## Prove a build is deterministic

```sh
npx capricious-datasets build --no-refresh
```

It prints the digest of the build before it.

Two builds from one point of the warehouse give one digest and the same bytes. Each run of the pipeline moves the point, also when it copies nothing new.

## What the package does not do

- **It does not copy, refresh tables, read as of a point or redact.** elt does these ([ADR 0002](./docs/adr/0002-a-dataset-builder-composes-an-elt-pipeline-and-owns-no-sql-engine.md)). A battery holds the SQL and the rule of its relations, and elt runs them.
- **It does not write the Hugging Face layout or card.** `@capricious/collections` writes the layout and `@zukhruf/hugging-face` the card (card metadata fields: zukhruf #9389).
- **It has no client of Hugging Face, and it does not judge.** `stage` and `publish` start the `hf` CLI, and the evaluation judges.
- **It does not look for secrets yet** (#9395). `publish` does not stop for one, so do not publish a dataset whose data can hold a secret before it does.

## Who uses it

| Consumer                                          | How                                                      | Record |
| ------------------------------------------------- | -------------------------------------------------------- | ------ |
| agent-backlog `apps/eval/dataset-builder` (first) | the main entry, with the command                         | #8990  |
| a private repo                                    | the main entry, the command and the subpath `tool-calls` | #12060 |
| agent-plugin memory-curator eval (later)          | `DatasetBuilder`, `GroupRoles`                           | #10136 |

## The same concepts in other systems

| Here             | Hugging Face `datasets`    | TFDS                        | Dagster / dbt                                                       |
| ---------------- | -------------------------- | --------------------------- | ------------------------------------------------------------------- |
| `DatasetBuilder` | `DatasetBuilder`           | `DatasetBuilder`            | `Definitions` / dbt project                                         |
| `build`          | `download_and_prepare`     | `tfds build`                | materialize / `dbt build`                                           |
| a release        | `Version`                  | `VERSION` + `RELEASE_NOTES` | —                                                                   |
| `ReleaseLock`    | `download_checksums`       | `checksums.tsv`             | DVC `dvc.lock`                                                      |
| `Subset`         | `BuilderConfig`            | `BuilderConfig`             | —                                                                   |
| `Corpus`         | config `<subset>-corpus`   | —                           | —                                                                   |
| `Split`          | `Split`, `ReadInstruction` | split dict                  | —                                                                   |
| `features`       | `Features`                 | `FeaturesDict`              | —                                                                   |
| `GroupRoles`     | —                          | —                           | sklearn `GroupShuffleSplit(groups)`, ML.NET `samplingKeyColumnName` |
| the checks       | `VerificationMode`         | —                           | Dagster asset checks, dbt tests                                     |

## Why no npm package does this

Searched on 2026-12-18 (`registry.npmjs.org/-/v1/search`): `keywords:stdlib dataset`, `medallion architecture`, `dataset pipeline bronze silver gold`, `software-defined assets typescript`, `data asset graph typescript`, `huggingface dataset builder`, `eval dataset pipeline`, `data contracts checks typescript`. No hit builds versioned datasets from sources; `@huggingface/hub` uploads files, which the `hf` CLI already does. Node has no such module (built-in exports searched for dataset, medallion, lineage, asset, pipeline: only `stream.pipeline` and `node:sea` assets).

## API

```ts
export class DatasetBuilder {
  constructor(options: {
    name: string;
    roles: GroupRoles;
    subsets: readonly Subset[]; // one or more, with views of one warehouse
    repo: string; // owner/name on Hugging Face
  });
  readonly views: readonly View[]; // each view that it reads, once: a Pipeline of your own has to refresh them
  readonly roles: GroupRoles;
  build(options: {
    output: string; // the folder that an upload sends
    releases: string; // the folder with one record for each frozen release
    card: { prose: string }; // path of card.md
  }): Promise<{
    lock: ReleaseLock;
    warnings: readonly FailedCheck[]; // the lock has only their counts
  }>;
}

export abstract class InvalidDeclaration extends Error {} // a family: only its leaves are thrown

export class WarehouseNotReady extends Error {}

export class ReleaseRefused extends Error {
  readonly failures: readonly FailedCheck[];
}
export type FailedCheck = {
  readonly check: string;
  readonly rows: readonly string[];
};

export class GroupRoles {
  constructor(options: { salt: string; devShare: number; groups: View });
  readonly groups: View;
  readonly rule: string; // what made the roles: the lock stores it as roles
  // sha256(salt + ':' + group)[0] < devShare * 256 ? 'dev' : 'test'
  assignRole(group: string): Role;
}
export type Role = 'dev' | 'test';

export class Split {
  constructor(options: {
    name: string;
    role: Role;
    releases?: SplitReleases; // default 'all'
  });
}
export type SplitReleases = 'all' | 'closed' | 'newest' | readonly string[];

export class Corpus {
  constructor(options: {
    view: View;
    features?: Features; // more facts of each document
  });
}

export class Subset {
  constructor(options: {
    name: string;
    corpus: Corpus; // one object for the subsets that share it
    queries: View;
    qrels?: View; // absent when the dataset ships no answers
    features?: Features; // more facts of each query
    splits: readonly Split[]; // one or more, each name once
  });
}
export type Features = Readonly<Record<string, FeatureType>>;
export type FeatureType = 'string' | 'bool';

export type ReleaseLockContent = {
  release: string;
  previous: string | null; // the digest of the newest frozen release, null when there is none
  asOf: string; // the point of the warehouse that was read
  fingerprints: Readonly<Record<string, string>>; // view of the dataset → its fingerprint
  roles: string; // GroupRoles.rule
  card: string; // the sha256 of README.md
  tables: Readonly<Record<string, { rows: number; sha256: string }>>; // by file
  // what was declared: features of the queries, documentFeatures of the corpus
  subsets: Readonly<
    Record<
      string,
      { features: Features; documentFeatures: Features; answers: boolean }
    >
  >;
  splits: Readonly<Record<string, Readonly<Record<string, number>>>>; // subset → split → queries
  funnel: Readonly<Record<string, Readonly<Record<string, number>>>>; // view → reason → rows left out
  checks: readonly {
    name: string;
    severity: 'warn' | 'error';
    failing: number;
  }[];
};

// Each field of its content is a readonly field of the lock too.
export class ReleaseLock {
  constructor(content: ReleaseLockContent);
  readonly digest: string; // sha256 of the content
  write(path: string): Promise<void>;
}
```

A split takes the queries of its role from `all` releases, from the frozen ones (`closed`), from the draft alone (`newest`), or from the releases it names. A split with no query is not in the folder, and the lock counts 0 for it. When the subsets have queries and no split takes one, `build` writes no draft and throws `The release <name> is not a Hugging Face dataset: README.md: the config "default" names no data_files, and the search of datasets finds no data file`. A kept query that no split takes is in the funnel, as `no_split`.

`@capricious/datasets/linked-groups`:

```ts
export class LinkedGroups extends CompositeDataset<SQLiteTable> {
  constructor(options: {
    name: string;
    description: string; // of the view groups
    from: readonly [View, ...View[]]; // views of query_id and group_key
  });
  readonly groups: View; // one row for each query, for GroupRoles
}
```

`@capricious/datasets/sample`:

```ts
export class Sample extends CompositeDataset<SQLiteTable> {
  constructor(options: {
    name: string;
    from: View; // _id, reason and the columns that draw reads
    salt: string; // of this sample alone
    draw: Draw;
  });
  readonly rows: View; // the rows and columns of from, with the reason not_drawn
}

export interface Draw {
  readonly description: string; // the rule as a sentence
  readonly reads: readonly string[]; // columns of from
  selectDrawn(names: { row: string; number: string }): string; // an SQL condition
}
export class SampleRate implements Draw {
  constructor(options: { share: number }); // above 0 and below 1
}
export class SampleSize implements Draw {
  constructor(options: { rows: number });
}
export class StratumSize implements Draw {
  constructor(options: { rows: number; by: readonly [string, ...string[]] });
}
```

`@capricious/datasets/tool-calls`:

```ts
export class ToolCalls extends View {
  constructor(options: {
    into: SQLiteDestination;
    name: string;
    description: string;
    sql: string; // gives the columns of a tool call
  });
}

export class ToolCallQueries<
  Arguments extends object = AnyArguments,
> extends View {
  constructor(options: {
    name: string;
    calls: ToolCalls;
    tool: string;
    query: TextArgument<Arguments>; // the name of an argument that is text
    where?: ArgumentFilter<Arguments>; // argument → its text, number or boolean
  });
}

export class ConversationGroups extends View {
  constructor(options: {
    name: string;
    calls: ToolCalls;
    withoutConversation: WithoutConversation;
  });
}

export interface WithoutConversation {
  readonly description: string;
  selectFirstCalls(calls: string): string; // SQL: call_id, first_call_id
}
export class InactivityGap implements WithoutConversation {
  constructor(options: { minutes: number });
}
export class OwnGroup implements WithoutConversation {}
```

## Documentation

**Concepts**

- [How a query gets its release](./docs/concepts/how-a-query-gets-its-release.md)

**Recipes**

- [Build a dataset end to end](./docs/recipes/build-a-dataset-end-to-end.md)

**Decisions**

- [ADR 0001](./docs/adr/0001-the-package-is-named-datasets-and-its-classes-follow-hugging-face-tfds-dagster-and-dbt.md): the package is named datasets, and its classes follow Hugging Face, TFDS, Dagster and dbt (superseded in part on 2026-12-24: the later name is `@capricious/datasets`).
- [ADR 0002](./docs/adr/0002-a-dataset-builder-composes-an-elt-pipeline-and-owns-no-sql-engine.md): a dataset builder composes an elt pipeline and owns no SQL engine (superseded in part by ADR 0008: a builder takes no pipeline; and by ADR 0015: the views of tool calls need this package).
- [ADR 0003](./docs/adr/0003-roles-are-assigned-once-per-group-by-an-elt-rule-and-splits-are-sql-selections.md): roles are assigned once per group by an elt rule, and splits are SQL selections (superseded in part by ADR 0006 to ADR 0009, on 2026-12-23: the roles are no elt rule, and by ADR 0016: linked queries are joined in JavaScript).
- [ADR 0004](./docs/adr/0004-a-build-reads-bronze-as-of-the-release-point-and-writes-a-release-lock.md): a build reads bronze as of the release point and writes a release lock (superseded in part by ADR 0007 to ADR 0009).
- [ADR 0005](./docs/adr/0005-rules-tag-rows-and-a-blocking-check-stops-the-build-before-it-writes.md): rules tag rows, and a blocking check stops the build before it writes (superseded in part on 2026-12-22: the checks run in `build`, and the list of blocking checks changed; ADR 0016 adds a warning).
- [ADR 0006](./docs/adr/0006-a-query-joins-the-first-release-whose-build-saw-it.md): a query joins the first release whose build saw it.
- [ADR 0007](./docs/adr/0007-a-closed-release-is-its-published-copy-and-the-next-build-reads-its-roles-from-there.md): a closed release is its published copy, and the next build reads its roles from there.
- [ADR 0008](./docs/adr/0008-a-builder-describes-one-dataset-and-each-subset-holds-its-own-splits.md): a builder describes one dataset, and each subset holds its own splits (superseded in part by ADR 0009, and on 2026-12-26: `build` gets the output, the releases folder and the card).
- [ADR 0009](./docs/adr/0009-build-makes-the-release-and-the-upload-freezes-it.md): build makes the release, and the upload freezes it (superseded in part on 2026-12-23: the builder has no `warehouse` option, and on 2026-12-26: `build` gets the output, the releases folder and the card; amended by ADR 0013: `publish` uploads and writes the record; superseded in part by ADR 0020: the builder brings no views).
- [ADR 0010](./docs/adr/0010-a-subset-declares-the-extra-fields-of-its-queries-as-features.md): a subset declares the extra fields of its queries as features (amended by ADR 0014: `build` refuses a feature that its view has no column for).
- [ADR 0011](./docs/adr/0011-one-command-finds-the-declarations-by-their-folder-refreshes-every-table-and-builds-the-datasets.md): one command finds the declarations by their folder, refreshes every table and builds the datasets (superseded in part by ADR 0012: `build` is not the one verb; amended by ADR 0018: a view that no file declares is refused after the refresh, and by ADR 0020: each view of a dataset is checked before it).
- [ADR 0012](./docs/adr/0012-stage-uploads-a-draft-to-a-trial-server-that-the-command-starts-itself.md): stage uploads a draft to a trial server that the command starts itself.
- [ADR 0013](./docs/adr/0013-publish-uploads-a-draft-with-hf-and-writes-its-record.md): publish uploads a draft with hf and writes its record.
- [ADR 0014](./docs/adr/0014-a-corpus-declares-the-extra-columns-of-its-documents-once-for-the-subsets-that-share-it.md): a corpus declares the extra columns of its documents, once for the subsets that share it.
- [ADR 0015](./docs/adr/0015-the-queries-of-a-dataset-can-be-the-tool-calls-that-a-product-recorded.md): the queries of a dataset can be the tool calls that a product recorded.
- [ADR 0016](./docs/adr/0016-linked-groups-join-the-queries-that-share-a-source-directly-or-through-others.md): linked groups join the queries that share a source, directly or through others (superseded in part by ADR 0018: they have an entry of their own).
- [ADR 0017](./docs/adr/0017-a-declaration-that-makes-no-sense-is-refused-by-a-family-with-one-leaf-for-each-next-step.md): a declaration that makes no sense is refused by a family with one leaf for each next step (superseded in part by ADR 0018: a battery refuses with `TypeError` or `RangeError`).
- [ADR 0018](./docs/adr/0018-a-battery-makes-a-view-for-a-place-of-the-core-and-the-core-knows-no-battery.md): a battery makes a view for a place of the core, and the core knows no battery.
- [ADR 0019](./docs/adr/0019-a-sample-gives-each-row-a-number-that-stays-and-draws-the-lowest.md): a sample gives each row a number that stays, and draws the lowest.
- [ADR 0020](./docs/adr/0020-a-dataset-reads-views-and-owns-none.md): a dataset reads views and owns none.

**Copied code**

- [Copied code](./docs/copied-code.md)
