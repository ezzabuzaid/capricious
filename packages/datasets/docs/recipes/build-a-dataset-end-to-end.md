# Recipe: Build a dataset end to end

**Use case.** You have an app with real questions in its database, and you want an evaluation dataset of them: the articles that a search can find, the questions that people typed, and the article that solved each one. This recipe builds one from the source to the Hugging Face folder. The words bronze, silver, gold, release and side have the meanings of the glossary in [GLOSSARY.md](../../GLOSSARY.md).

**What you need.** `@capricious/datasets` for the dataset, `@eltjs/elt`, `@eltjs/elt-sqlite` and a source of elt for the tables, `@capricious/collections` to read the dataset back, and one folder for each layer.

## The steps

1. Copy the source into bronze: one file for each `Connection`.
2. Write one silver file for each fact of the domain. Tag a row that does not count with a `reason`; do not filter it out.
3. Write a silver view of groups: which queries belong together and must be on one side.
4. Write one gold file for each table of the dataset: the corpus, the queries and, when you know the answers, the qrels. Gold reads silver only.
5. Tie them together in one `DatasetBuilder`, and write the text of its card in `card.md`.
6. Make the folder of its uploads, `releases/<dataset>`, with a `.gitkeep`. It is empty until the first upload.
7. Run `capricious-datasets build`. It finds each file by its folder, refreshes every table and builds the dataset.

## The program

The help desk has three articles and six questions. Ann asked two questions, so both must be on one side. One question is empty, and one was never solved.

Make an empty folder and, in it, install the packages that the program imports, and make the folder of the dataset's uploads:

```sh
npm init -y
npm pkg set type=module
npm install @capricious/datasets @capricious/collections @eltjs/elt @eltjs/elt-sqlite @eltjs/source-sqlite-database @zukhruf/fs
mkdir -p releases/help-desk-faq
```

Write the files below into the folder. `help-desk.ts` makes the source, the database of a help desk:

```ts title="help-desk.ts"
import { DatabaseSync } from 'node:sqlite';

using helpDesk = new DatabaseSync('help-desk.sqlite');
helpDesk.exec(`
  create table articles (id integer primary key, title text, body text);
  create table questions (
    id integer primary key, customer text, text text, asked_at text, article_id integer
  );
  insert into articles values
    (1, 'Reset your password', 'Open Settings, then Security.'),
    (2, 'Change your plan', 'Open Billing.'),
    (3, 'Export your data', 'Open Settings, then Export.');
  insert into questions values
    (10, 'ann', 'forgot password', '2026-12-01T09:00:00Z', 1),
    (11, 'ann', 'cannot log in', '2026-12-01T09:02:00Z', 1),
    (12, 'gus', 'cheaper plan', '2026-12-02T10:00:00Z', 2),
    (13, 'hana', 'download everything', '2026-12-03T11:00:00Z', 3),
    (14, 'hana', '', '2026-12-03T12:00:00Z', 3),
    (15, 'bob', 'why so slow', '2026-12-03T12:01:00Z', null);
`);
```

```ts title="src/destination.ts"
import { SQLiteDestination } from '@eltjs/elt-sqlite';

export const destination = new SQLiteDestination({
  path: 'output/warehouse.sqlite',
});
```

```ts title="src/bronze/help-desk.ts"
import { Connection, Copy } from '@eltjs/elt';
import { SQLiteSource } from '@eltjs/source-sqlite-database/sqlite-source';

import { destination } from '../destination.ts';

export const articles = destination.table('articles');
export const questions = destination.table('questions');

export default new Connection({
  name: 'help-desk',
  source: new SQLiteSource({ path: 'help-desk.sqlite', name: 'help-desk' }),
  destination,
  steps: [
    new Copy({ name: 'articles' }, articles, {
      id: 'articles',
      syncMode: 'incremental',
      destinationSyncMode: 'append_dedup',
    }),
    new Copy({ name: 'questions' }, questions, {
      id: 'questions',
      syncMode: 'incremental',
      destinationSyncMode: 'append_dedup',
    }),
  ],
});
```

```ts title="src/silver/help-articles.ts"
import { View } from '@eltjs/elt-sqlite';

import { articles } from '../bronze/help-desk.ts';
import { destination } from '../destination.ts';

export default new View({
  into: destination,
  name: 'silver_help_articles',
  description: 'Each article of the help desk.',
  columns: {
    article_id: 'The article, as text.',
    title: 'Its title.',
    body: 'Its text.',
  },
  sql: `SELECT CAST(id AS TEXT) AS article_id, title, body FROM "${articles.name}"`,
});
```

```ts title="src/silver/asked-questions.ts"
import { View } from '@eltjs/elt-sqlite';

import { questions } from '../bronze/help-desk.ts';
import { destination } from '../destination.ts';

export default new View({
  into: destination,
  name: 'silver_asked_questions',
  description:
    'Each question, with the reason that it does not count when it has no text.',
  columns: {
    question_id: 'The question, as text.',
    customer: 'Who asked it.',
    text: 'What the customer typed.',
    asked_at: 'When it was asked, in UTC.',
    article_id: 'The article that solved it, as text; NULL when none did.',
    reason: 'NULL when the question counts, else empty or not_solved.',
  },
  sql: `
    SELECT
      CAST(id AS TEXT) AS question_id,
      customer,
      text,
      asked_at,
      CAST(article_id AS TEXT) AS article_id,
      CASE
        WHEN trim(text) = '' THEN 'empty'
        WHEN article_id IS NULL THEN 'not_solved'
      END AS reason
    FROM "${questions.name}"
  `,
});
```

```ts title="src/silver/question-groups.ts"
import { View } from '@eltjs/elt-sqlite';

import { destination } from '../destination.ts';
import askedQuestions from './asked-questions.ts';

export default new View({
  into: destination,
  name: 'silver_question_groups',
  description:
    'Each question with its customer as its group, so one customer is on one side.',
  columns: {
    query_id: 'The question.',
    group_key: 'The customer.',
  },
  sql: `
    SELECT question_id AS query_id, customer AS group_key
    FROM "${askedQuestions.name}"
  `,
});
```

```ts title="src/gold/faq/corpus.ts"
import { View } from '@eltjs/elt-sqlite';

import { destination } from '../../destination.ts';
import articles from '../../silver/help-articles.ts';

export default new View({
  into: destination,
  name: 'gold_faq_corpus',
  description: 'Each article that a search can find.',
  columns: { _id: 'The article.', title: 'Its title.', text: 'Its text.' },
  sql: `SELECT article_id AS _id, title, body AS text FROM "${articles.name}"`,
});
```

```ts title="src/gold/faq/queries.ts"
import { View } from '@eltjs/elt-sqlite';

import { destination } from '../../destination.ts';
import askedQuestions from '../../silver/asked-questions.ts';

export default new View({
  into: destination,
  name: 'gold_faq_queries',
  description: 'Each question; the builder leaves out one that does not count.',
  columns: {
    _id: 'The question.',
    text: 'What the customer typed.',
    at: 'When it was asked, in UTC.',
    reason: 'Why it does not count; NULL when it does.',
  },
  sql: `
    SELECT question_id AS _id, text, asked_at AS at, reason
    FROM "${askedQuestions.name}"
  `,
});
```

```ts title="src/gold/faq/qrels.ts"
import { View } from '@eltjs/elt-sqlite';

import { destination } from '../../destination.ts';
import askedQuestions from '../../silver/asked-questions.ts';

export default new View({
  into: destination,
  name: 'gold_faq_qrels',
  description: 'The article that solved each question that counts.',
  columns: {
    'query-id': 'The question.',
    'corpus-id': 'The article.',
    score: '1: the article solved it.',
  },
  sql: `
    SELECT question_id AS "query-id", article_id AS "corpus-id", 1 AS score
    FROM "${askedQuestions.name}"
    WHERE reason IS NULL
  `,
});
```

```ts title="src/gold/faq/faq.ts"
import {
  Corpus,
  DatasetBuilder,
  GroupRoles,
  Split,
  Subset,
} from '@capricious/datasets';

import questionGroups from '../../silver/question-groups.ts';
import corpus from './corpus.ts';
import qrels from './qrels.ts';
import queries from './queries.ts';

export default new DatasetBuilder({
  name: 'help-desk-faq',
  roles: new GroupRoles({
    salt: 'help-desk-faq',
    devShare: 0.5,
    groups: questionGroups,
  }),
  subsets: [
    new Subset({
      name: 'faq',
      corpus: new Corpus({ view: corpus }),
      queries,
      qrels,
      splits: [
        new Split({ name: 'dev', role: 'dev' }),
        new Split({ name: 'test', role: 'test' }),
      ],
    }),
  ],
  repo: 'example/help-desk-faq',
});
```

```md title="src/gold/faq/card.md"
# help-desk-faq

Questions of customers, and the article that solved each one.
```

`read.ts` reads the finished folder, as an evaluation does:

```ts title="read.ts"
import { DirFileSystem } from '@zukhruf/fs';

import { MtebLayout } from '@capricious/collections';

const folder = new DirFileSystem('output/help-desk-faq');
for (const split of ['dev', 'test']) {
  const layout = new MtebLayout({ subset: 'faq', split });
  const { queries, qrels } = await layout.read(folder);
  for (const [id, text] of queries)
    console.log(split, id, text, '=>', [...qrels.case(id).expected.keys()]);
}
```

Make the source, build the dataset and read it:

```sh
node help-desk.ts
npx capricious-datasets build
find output/help-desk-faq -type f | sort
node read.ts
```

Output:

```
1 connection, 6 derived datasets, 1 dataset to build
articles: 3 written, 0 deleted
questions: 6 written, 0 deleted
help-desk-faq
  faq: dev 2, test 2
  left out of gold_faq_queries: empty 1, not_solved 1
  digest 36b8ebe66262c4ad10a12c1b5063857f3efed803ae94cf524660069ff89dd651
  output/help-desk-faq
1 built, 0 failed
output/help-desk-faq/corpus.parquet
output/help-desk-faq/qrels/faq/dev.parquet
output/help-desk-faq/qrels/faq/test.parquet
output/help-desk-faq/queries/faq/dev.parquet
output/help-desk-faq/queries/faq/test.parquet
output/help-desk-faq/README.md
output/help-desk-faq/release.lock.json
dev 12 cheaper plan => [ '2' ]
dev 13 download everything => [ '3' ]
test 10 forgot password => [ '1' ]
test 11 cannot log in => [ '1' ]
```

Build it again from the same tables:

```sh
npx capricious-datasets build --no-refresh
```

Output:

```
1 connection, 6 derived datasets, 1 dataset to build
help-desk-faq
  faq: dev 2, test 2
  left out of gold_faq_queries: empty 1, not_solved 1
  digest 36b8ebe66262c4ad10a12c1b5063857f3efed803ae94cf524660069ff89dd651
  output/help-desk-faq
1 built, 0 failed
```

## What the output shows

- Ann's two questions (10 and 11) are both on `test`. The group is the customer, so a tool that is tuned on `dev` has seen nothing of Ann.
- The empty question and the one that nobody solved are not in the folder, and the command and the lock say how many were left out and why.
- No list of the tables is written: the command finds the files, and elt puts each table after what it reads. The dataset reads its views, and a file of its own declares each.
- The second build reads the same tables and gives the same digest. A digest holds the point of the warehouse that was read, so yours is another one.

## Things to know

- **A refused draft writes nothing.** Give question 10 an article that does not exist, and the command names `missing-or-doubled-row` and the id, and exits 1. The last good folder stays.
- **A file that only helps goes one folder deeper**, such as `src/silver/parsing/parse-line.ts`. The command loads each file of a layer, and refuses one that declares nothing.
- **A side can be empty.** With few groups, all of them can land on one side. That side then has no file, and the lock counts 0 for it.
- **A dataset with no answers** leaves `qrels` out of its `Subset`, as `agent-backlog-search` does ([search.ts](https://github.com/ezzabuzaid/agent-backlog/blob/main/apps/eval/dataset-builder/src/gold/search/search.ts)). A judge grades it later.
- **A draft can be tried before it is published.** `capricious-datasets stage` uploads it to a trial server on this machine, which it starts in Docker. It freezes nothing.
- **A good draft is published with one command.** `capricious-datasets publish help-desk-faq` shows what it would upload to Hugging Face, and with `--yes` it uploads and writes the record. It does not look for secrets yet (#9395).
