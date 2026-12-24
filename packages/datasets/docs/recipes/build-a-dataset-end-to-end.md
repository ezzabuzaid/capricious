# Recipe: Build a dataset end to end

**Use case.** You have an app with real questions in its database, and you want an evaluation dataset of them: the articles that a search can find, the questions that people typed, and the article that solved each one. This recipe builds one from the source to the Hugging Face folder. The words bronze, silver, gold, release and side have the meanings of the glossary in [GLOSSARY.md](../../GLOSSARY.md).

**What you need.** `@capricious/datasets` for the dataset, `@eltjs/elt`, `@eltjs/elt-sqlite` and a source of elt for the tables, and one folder for each layer.

## The steps

1. Copy the source into bronze: one file for each `Connection`.
2. Write one silver file for each fact of the domain. Tag a row that does not count with a `reason`; do not filter it out.
3. Write a silver table of groups: which queries belong together and must be on one side.
4. Write one gold file for each table of the dataset: the corpus, the queries and, when you know the answers, the qrels. Gold reads silver only.
5. Tie them together in one `DatasetBuilder`, and write the text of its card in `card.md`.
6. List the dataset in the pipeline's `derived`, after the silver tables. It brings its own views.
7. Make the folder of its uploads, `releases/<dataset>`, with a `.gitkeep`. It is empty until the first upload.
8. Run the pipeline, then call `build()`.

## The program

The help desk has three articles and six questions. Ann asked two questions, so both must be on one side. One question is empty, and one was never solved.

Make an empty folder and, in it, install the packages that the program imports, and make the folder of the dataset's uploads:

```sh
npm init -y
npm pkg set type=module
npm install @capricious/datasets @eltjs/elt @eltjs/elt-sqlite @eltjs/source-sqlite-database @zukhruf/async @zukhruf/evals @zukhruf/fs @zukhruf/sqlite-open
mkdir -p releases/help-desk-faq
```

Write the files below into the folder, then run the program:

```sh
node main.ts
```

```ts title="destination.ts"
import { SQLiteDestination } from '@eltjs/elt-sqlite';

export const destination = new SQLiteDestination({
  path: 'output/warehouse.sqlite',
});
```

```ts title="bronze/help-desk.ts"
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

```ts title="silver/help-articles.ts"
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

```ts title="silver/asked-questions.ts"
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

```ts title="silver/question-groups.ts"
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

```ts title="gold/faq/corpus.ts"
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

```ts title="gold/faq/queries.ts"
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
    kept: '1 when the question counts, else 0.',
    reason: 'Why it does not count; NULL when it does.',
  },
  sql: `
    SELECT question_id AS _id, text, asked_at AS at, reason IS NULL AS kept, reason
    FROM "${askedQuestions.name}"
  `,
});
```

```ts title="gold/faq/qrels.ts"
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

```ts title="gold/faq/faq.ts"
import {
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
      corpus,
      queries,
      qrels,
      splits: [
        new Split({ name: 'dev', role: 'dev' }),
        new Split({ name: 'test', role: 'test' }),
      ],
    }),
  ],
  repo: 'example/help-desk-faq',
  releases: 'releases/help-desk-faq',
  card: { prose: 'gold/faq/card.md' },
  output: 'output/help-desk-faq',
});
```

```md title="gold/faq/card.md"
# help-desk-faq

Questions of customers, and the article that solved each one.
```

```ts title="pipeline.ts"
import { Pipeline } from '@eltjs/elt';
import { SQLiteSyncHistory } from '@eltjs/elt-sqlite';
import { SemaphoreSlim } from '@zukhruf/async';

import helpDesk from './bronze/help-desk.ts';
import faq from './gold/faq/faq.ts';
import askedQuestions from './silver/asked-questions.ts';
import helpArticles from './silver/help-articles.ts';
import questionGroups from './silver/question-groups.ts';

export default new Pipeline({
  clock: globalThis,
  history: new SQLiteSyncHistory(),
  connections: [helpDesk],
  // Each table comes after what it reads. The dataset brings its own views.
  derived: [helpArticles, askedQuestions, questionGroups, faq],
  admission: new SemaphoreSlim(1),
});
```

```ts title="main.ts"
import { mkdir, readdir } from 'node:fs/promises';

import { warehouse } from '@eltjs/elt-sqlite';
import { HfDatasetLayout } from '@zukhruf/evals/ranking';
import { DirFileSystem } from '@zukhruf/fs';
import { open } from '@zukhruf/sqlite-open';

import { destination } from './destination.ts';
import faq from './gold/faq/faq.ts';
import pipeline from './pipeline.ts';

// The source: the database of a help desk.
{
  using helpDesk = open('help-desk.sqlite');
  helpDesk.exec(`
    drop table if exists articles;
    drop table if exists questions;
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
}

// One run copies the source and refreshes every table.
await mkdir('output', { recursive: true });
{
  using database = open(destination.path);
  warehouse.apply(database, { rows: 'keep' });
}
await pipeline.run();

const lock = await faq.build();
console.log('splits', lock.splits);
console.log('left out', lock.funnel);
console.log('checks', lock.checks);

const folder = await readdir('output/help-desk-faq', { recursive: true });
console.log(folder.filter((path) => path.includes('.')).sort());

for (const split of ['dev', 'test']) {
  const layout = new HfDatasetLayout({ subset: 'faq', split });
  const { queries, qrels } = await layout.read(
    new DirFileSystem('output/help-desk-faq'),
  );
  for (const [id, text] of queries)
    console.log(split, id, text, '=>', [...qrels.case(id).expected.keys()]);
}

const again = await faq.build();
console.log('same digest', again.digest === lock.digest);
```

Output:

```
splits { faq: { dev: 2, test: 2 } }
left out { gold_faq_queries: { empty: 1, not_solved: 1 } }
checks [
  { name: 'query-on-two-sides', severity: 'error', failing: 0 },
  { name: 'missing-or-doubled-row', severity: 'error', failing: 0 },
  { name: 'published-copy-changed', severity: 'error', failing: 0 },
  {
    name: 'near-duplicates-on-two-sides',
    severity: 'warn',
    failing: 0
  }
]
[
  'README.md',
  'corpus.parquet',
  'qrels/faq/dev.parquet',
  'qrels/faq/test.parquet',
  'queries/faq/dev.parquet',
  'queries/faq/test.parquet',
  'release.lock.json'
]
dev 12 cheaper plan => [ '2' ]
dev 13 download everything => [ '3' ]
test 10 forgot password => [ '1' ]
test 11 cannot log in => [ '1' ]
same digest true
```

## What the output shows

- Ann's two questions (10 and 11) are both on `test`. The group is the customer, so a tool that is tuned on `dev` has seen nothing of Ann.
- The empty question and the one that nobody solved are not in the folder, and the lock says how many were left out and why.
- The second build reads the same tables and gives the same digest.

## Things to know

- **A refused draft writes nothing.** Give question 10 an article that does not exist, and `build` throws `ReleaseRefused` with `missing-or-doubled-row` and the id. The last good folder stays.
- **A side can be empty.** With few groups, all of them can land on one side. That side then has no file, and the lock counts 0 for it.
- **A dataset with no answers** leaves `qrels` out of its `Subset`, as `agent-backlog-search` does ([search.ts](https://github.com/ezzabuzaid/agent-backlog/blob/main/apps/eval/dataset-builder/src/gold/search/search.ts)). A judge grades it later.
- **The upload is not in this package.** Until a secret scan exists (#9395), nothing is uploaded to Hugging Face.
