# @capricious/collections

A **collection** here is a test collection of information retrieval: the documents, the queries and the graded pairs that a search evaluation runs on. It is no list or map of a programming language. This package holds one in memory, reads and writes its files, pools the runs of the systems for a judge, and scores a run on it.

The graded pairs (the **qrels**), the runs and the measures are those of [`@zukhruf/evals/ranking`](https://github.com/JanuaryLabs/zukhruf/tree/main/packages/evals#readme), which this package imports. A project that scores ranked lists on qrels alone needs only evals.

The words in these documents have one meaning each. See the glossary of this repo in [GLOSSARY.md](../../GLOSSARY.md).

## Use it

```sh
npm install @capricious/collections @zukhruf/evals @zukhruf/fs
```

This program writes a small BEIR folder, reads it as a test collection, and scores a run on it:

```ts title="score.ts"
import { mkdir, writeFile } from 'node:fs/promises';

import { NormalizedDcg, ReciprocalRank, TrecRun } from '@zukhruf/evals/ranking';
import { DirFileSystem } from '@zukhruf/fs';

import {
  BeirLayout,
  RetrievalEvaluator,
  TestCollection,
} from '@capricious/collections';

await mkdir('pets/qrels', { recursive: true });
await writeFile(
  'pets/corpus.jsonl',
  '{"_id": "d1", "title": "Cats", "text": "A cat purrs."}\n' +
    '{"_id": "d2", "text": "A dog barks."}\n',
);
await writeFile(
  'pets/queries.jsonl',
  '{"_id": "q1", "text": "Which pet purrs?"}\n' +
    '{"_id": "q2", "text": "Which pet barks?"}\n',
);
await writeFile(
  'pets/qrels/test.tsv',
  'query-id\tcorpus-id\tscore\nq1\td1\t1\nq2\td2\t1\n',
);

const collection = new TestCollection({
  ...(await new BeirLayout({ split: 'test' }).read(new DirFileSystem('pets'))),
  ignoreIdenticalIds: false, // no query is a document of the corpus
});
const run = new TrecRun().parse(
  'q1 Q0 d1 1 9.1 bm25\nq2 Q0 d1 1 4.2 bm25\nq2 Q0 d2 2 3.9 bm25\n',
  { name: 'bm25' },
);
const { meanScores } = new RetrievalEvaluator(collection, [
  new NormalizedDcg({ k: 10 }),
  new ReciprocalRank(),
]).evaluate(run);
console.log(meanScores);
console.log(await collection.corpus.get('d1'));
```

Output:

```text
Map(2) { 'nDCG@10' => 0.8154648767857288, 'RR' => 0.75 }
{ title: 'Cats', text: 'A cat purrs.' }
```

## Hold a collection in memory

| Class             | What it holds                                                                                                                                                                              |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Topics`          | the corpus and every query, with no grade yet ([ADR 0004](./docs/adr/0004-topics-are-the-corpus-and-the-queries-with-no-grades-yet-and-a-depth-pool-pools-from-them-as-trectools-does.md)) |
| `TopicsWithQrels` | the same, with the qrels made so far, which can leave queries unjudged                                                                                                                     |
| `TestCollection`  | the same, with qrels that judge each query                                                                                                                                                 |

A `TestCollection` is a `TopicsWithQrels`, and that is a `Topics`. Each takes the parts and `ignoreIdenticalIds`, which has no default: set it to `true` when the queries are documents of the corpus under the same ids, as in a search for duplicates. The files do not say it, so the host does ([ADR 0002](./docs/adr/0002-a-test-collection-holds-ignore-identical-ids-and-refuses-a-judged-document-its-corpus-lacks-and-a-layout-reads-its-parts.md)).

Each class refuses parts that do not agree: an empty corpus, no query, a judged query that the queries lack, a judged document that the corpus lacks and, for a `TestCollection`, a query that no qrels judge. None refuses a grade: a grade below 0 is in the pool but not judged ([evals ranking ADR 0004](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/evals/docs/adr/ranking/0004-ranking-scores-incomplete-qrels-as-trec-eval-10-does.md)).

The corpus is a `Corpus`, not a `Map`. The documents stay in their files, and the corpus holds an index from each id to the place of its row ([ADR 0007](./docs/adr/0007-a-corpus-stays-on-disk-and-is-read-by-id-or-in-order.md)):

- `size` and `has(id)` read the index.
- `await corpus.get(id)` opens the file, reads one document and closes the file. It gives `undefined` for an id that the corpus does not hold.
- `for await (const [id, document] of corpus)` gives each document in the order of the files. `await Array.fromAsync(corpus)` holds them all in memory, so use it for a small corpus only.

A corpus holds no open file, so there is nothing to close. For a corpus that you build in code, give a `new MemoryCorpus(map)`, or a `Corpus` of your own, whose `has('')` is false.

## Read and write the files of a collection

A **layout** knows which files a collection is. It reads them through a `FileSystem` of `@zukhruf/fs`, and writes them to a folder:

| Layout                              | The files                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `new BeirLayout({ split })`         | `corpus.jsonl`, `queries.jsonl` and `qrels/<split>.tsv`, as BEIR's `GenericDataLoader` reads them ([ADR 0001](./docs/adr/0001-a-beir-folder-is-read-as-beirs-generic-data-loader-reads-it.md))                                                                                                                                                                                                                                                                                                                                                                                                               |
| `new JsonQrelsLayout()`             | the same, with ranx's `qrels.json`, `{ query: { document: grade } }`, in place of the TSV file ([evals ranking ADR 0010](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/evals/docs/adr/ranking/0010-qrels-on-disk-are-ranxs-qrels-json.md))                                                                                                                                                                                                                                                                                                                                                       |
| `new MtebLayout({ subset, split })` | one subset and split of a Hugging Face dataset, as MTEB's `RetrievalDatasetLoader` reads it: `README.md` names the files in its configs `<subset>-corpus`, `<subset>-queries` and `<subset>-qrels`, or with no subset `corpus`, `queries` (or `query`) and `default` (or `qrels`). The files are JSON Lines or Parquet, named one by one or by a glob ([ADR 0003](./docs/adr/0003-a-hugging-face-dataset-layout-reads-a-subset-and-split-by-mtebs-config-names-and-writes-as-push-to-hub-does.md)). It takes the split that it is asked for, or the only split of a config, so one corpus serves every split |

Each layout has the same calls:

- **`read(fileSystem)`** gives the parts of a judged collection, `{ corpus, queries, qrels }`, with only the queries that the qrels judge, as BEIR and MTEB keep them.
- **`readTopics(fileSystem)`** gives `{ corpus, queries }` with every query, in the order of the file. It opens no qrels file, so it reads a folder that has none yet.
- **`readColumns(fileSystem, { queries, documents })`** gives the value of each named column by the id of its row, a string, a boolean or null, and no text ([a slice reads them](#score-a-run-on-a-slice-of-the-pairs)). It reads the files of `readTopics`, and refuses a column that a file lacks before it reads a value.
- **`write(topics, directory)`** writes the files that `read` and `readTopics` read back. It writes qrels only for a `TopicsWithQrels`, of which a `TestCollection` is one ([ADR 0006](./docs/adr/0006-a-layout-writes-topics-and-the-qrels-only-of-topics-that-hold-qrels.md)). It never holds the text of the whole corpus. A write that fails before every file is whole leaves the files as they were. Run the writes into one folder one after another.
- **`toJSON()`** says which files of the folder the layout reads, whichever fields of a row it reads.
- **`columns()`** names the fields of each format that is not the default, such as `{ queries: ['filed'] }`.

These rules hold for each file:

- A row of the corpus has `_id`, `text` and an optional `title`, or the fields that the layout's [`documents`](#give-a-judge-another-text-of-the-same-row) names. Other fields are ignored by `read` and `readTopics`; `readColumns` reads the ones that it is asked for by name. `MtebLayout` also takes the id in `id`.
- An id that is a JSON number is read as its string. An id is never the empty string ([evals ranking ADR 0029](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/evals/docs/adr/ranking/0029-an-id-is-never-the-empty-string.md)). An id that is listed twice is refused, also in two files of one split.
- A file of the corpus or of the queries is read in one pass, as a stream.

### Key a result by the files that it read

The file system names its bytes in `snapshot()`, and the layout describes itself in `toJSON()`. So `JSON.stringify({ snapshot, layout })` is the key of the data: the same bytes read with the same layout give the same key ([fs ADR 0015](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/fs/docs/adr/0015-a-snapshot-names-the-bytes-of-a-whole-file-system.md)). `toJSON()` gives `{"format":"beir","split":"test"}`, `{"format":"json"}` or `{"format":"mteb","subset":"search","split":"dev"}`, with no `subset` when there is none. Two layouts that read other fields of one split give the same key, so a split that you keep for the last test is one split for every reader of it. A result that depends on the texts, such as a run or a grade, needs the fields too: put `layout.columns()` beside the key. It is `{}` for the default formats. Two formats of your own that read the same fields in two ways give one `columns()`, so key such a result by the code of the format too.

```ts title="key.ts"
import { mkdir, writeFile } from 'node:fs/promises';

import { DirFileSystem } from '@zukhruf/fs';

import { BeirLayout, JsonQrelsLayout } from '@capricious/collections';

await mkdir('pets/qrels', { recursive: true });
await writeFile(
  'pets/corpus.jsonl',
  '{"_id": "d1", "title": "Cats", "text": "A cat purrs."}\n' +
    '{"_id": "d2", "text": "A dog barks."}\n',
);
await writeFile(
  'pets/queries.jsonl',
  '{"_id": "q1", "text": "Which pet purrs?"}\n' +
    '{"_id": "q2", "text": "Which pet swims?"}\n',
);
await writeFile(
  'pets/qrels/test.tsv',
  'query-id\tcorpus-id\tscore\nq1\td1\t1\n',
);

const pets = new DirFileSystem('pets');
const layout = new BeirLayout({ split: 'test' });
const parts = await layout.read(pets);

console.log(JSON.stringify({ snapshot: await pets.snapshot(), layout }));
console.log(
  'corpus',
  (await Array.fromAsync(parts.corpus)).map(([id]) => id),
);
console.log('queries', [...parts.queries]);

try {
  await new JsonQrelsLayout().read(pets);
} catch (error) {
  console.log(String(error));
}

await writeFile(
  'pets/corpus.jsonl',
  '{"_id": "d1", "text": "A cat purrs."}\n{"_id": "d2"}\n',
);
try {
  await layout.read(pets);
} catch (error) {
  console.log(String(error));
}
```

Output:

```text
{"snapshot":"h1:kmk+yUcFcLYftppnYC1oe7tzykt+57atjqdbWFGi/aA=","layout":{"format":"beir","split":"test"}}
corpus [ 'd1', 'd2' ]
queries [ [ 'q1', 'Which pet purrs?' ] ]
FileNotFoundError: pets has no file "qrels.json": put it there, or correct the name
RefusedRowError: corpus.jsonl: line 2: text is a string, not undefined
```

The parts keep `q1` only, since the qrels judge no other query. A missing file is the `FileNotFoundError` of the file system, which names its root.

### Give a query more than its text

A query is a string by default: `TextQuery` reads the `text` of each row, as BEIR and MTEB do. A host whose query holds more, such as its keywords, gives the layout a `RowFormat<Q>` as `queries`. The layout then reads and writes each query as a `Q` ([ADR 0005](./docs/adr/0005-a-query-is-a-string-or-a-hosts-record-and-a-query-format-reads-and-writes-its-row.md)). `parse` gets the fields of the row without its id, and `stringify` gives the fields that a layout writes beside `_id`. `fields` is the Parquet schema of each of those fields, which `MtebLayout` writes. The pool and the evaluator read the ids of the queries only, so they take a collection of any `Q`.

```ts title="topic.ts"
import { Qrels } from '@zukhruf/evals/ranking';
import { DirFileSystem } from '@zukhruf/fs';

import {
  JsonQrelsLayout,
  MemoryCorpus,
  MtebLayout,
  type RowFormat,
  TestCollection,
} from '@capricious/collections';

type Topic = { readonly query: string; readonly keywords: readonly string[] };

// {"_id":"q1","text":"What dose of apixaban?","keywords":["apixaban"]}
const topic: RowFormat<Topic> = {
  parse({ text, keywords }) {
    if (typeof text !== 'string') throw new TypeError('text is a string');
    if (
      !Array.isArray(keywords) ||
      !keywords.every((keyword) => typeof keyword === 'string')
    )
      throw new TypeError('keywords is a list of strings');
    return { query: text, keywords };
  },
  stringify: ({ query, keywords }) => ({ text: query, keywords }),
  // The parquet schema of each field, for MtebLayout.
  fields: [
    [
      {
        name: 'text',
        type: 'BYTE_ARRAY',
        converted_type: 'UTF8',
        repetition_type: 'REQUIRED',
      },
    ],
    [
      {
        name: 'keywords',
        repetition_type: 'REQUIRED',
        converted_type: 'LIST',
        num_children: 1,
      },
      { name: 'list', repetition_type: 'REPEATED', num_children: 1 },
      {
        name: 'element',
        type: 'BYTE_ARRAY',
        converted_type: 'UTF8',
        repetition_type: 'REQUIRED',
      },
    ],
  ],
};

const evidence = new TestCollection<Topic>({
  corpus: new MemoryCorpus(
    new Map([
      ['p1', { title: undefined, text: 'Apixaban is taken twice a day.' }],
    ]),
  ),
  queries: new Map([
    ['q1', { query: 'What dose of apixaban?', keywords: ['apixaban'] }],
  ]),
  qrels: new Qrels(new Map([['q1', new Map([['p1', 1]])]])),
  ignoreIdenticalIds: false,
});

for (const [folder, layout] of [
  ['evidence-json', new JsonQrelsLayout({ queries: topic })],
  ['evidence-mteb', new MtebLayout({ split: 'test', queries: topic })],
] as const) {
  await layout.write(evidence, folder);
  const { queries } = await layout.read(new DirFileSystem(folder));
  console.log(JSON.stringify(layout), layout.columns());
  console.log(queries.get('q1'));
}
```

Output:

```text
{"format":"json"} { queries: [ 'text', 'keywords' ] }
{ query: 'What dose of apixaban?', keywords: [ 'apixaban' ] }
{"format":"mteb","split":"test"} { queries: [ 'text', 'keywords' ] }
{ query: 'What dose of apixaban?', keywords: [ 'apixaban' ] }
```

### Give a judge another text of the same row

A document is its `title` and its `text` by default, as BEIR and MTEB name them. A layout takes a `RowFormat<D>` as `documents`, as it takes `queries` for a query ([ADR 0011](./docs/adr/0011-one-row-format-reads-and-writes-the-row-of-a-query-and-of-a-document.md)). Three classes name the fields of a row:

| The format                                              | The value of a row                                              |
| ------------------------------------------------------- | --------------------------------------------------------------- |
| `new TextQuery({ text: 'filed' })`                      | a query: the string of the field `filed`                        |
| `new TextDocument({ text: 'filed' })`                   | a document with no title, whose text is the field `filed`       |
| `new TitledDocument({ title: 'title', text: 'filed' })` | a document with the title of `title`, which a row may lack, too |

So two layouts over the same files can give two readers two texts of one ticket: a system searches it as it stands today, and a judge reads it as it was filed. Capricious takes the second one as [`judgeLayout`](../../docs/recipes/declare-an-evaluation-in-folders.md#a-text-that-only-the-judge-reads).

```ts title="judge.ts"
import { mkdir, writeFile } from 'node:fs/promises';

import { DirFileSystem } from '@zukhruf/fs';

import {
  JsonQrelsLayout,
  TextDocument,
  TextQuery,
} from '@capricious/collections';

await mkdir('tickets', { recursive: true });
await writeFile(
  'tickets/corpus.jsonl',
  '{"_id": "t1", "title": "Slow", "text": "Closed as a duplicate of t2.", "filed": "Search takes ten seconds."}\n',
);
await writeFile(
  'tickets/queries.jsonl',
  '{"_id": "t2", "text": "Search is slow. Fixed.", "filed": "Search is slow."}\n',
);

const tickets = new DirFileSystem('tickets');
const filed = { text: 'filed' };
for (const layout of [
  new JsonQrelsLayout(),
  new JsonQrelsLayout({
    queries: new TextQuery(filed),
    documents: new TextDocument(filed),
  }),
]) {
  const { corpus, queries } = await layout.readTopics(tickets);
  console.log(JSON.stringify(layout), layout.columns());
  console.log(queries.get('t2'), await corpus.get('t1'));
}
```

Output:

```text
{"format":"json"} {}
Search is slow. Fixed. { title: 'Slow', text: 'Closed as a duplicate of t2.' }
{"format":"json"} { queries: [ 'filed' ], documents: [ 'filed' ] }
Search is slow. { title: undefined, text: 'Search takes ten seconds.' }
```

To keep more fields of a document, give a `RowFormat<D>` of your own, whose `D` is a `Document` with more in it. `stringify` gives each field, `fields` is the Parquet schema of each, and the corpus, the topics and the layout are then a `Corpus<D>`, `Topics<Q, D>` and `Layout<Q, D>`. The id is no field of a format: the layout reads it, by one rule for the corpus, the queries and the qrels.

## Build a Hugging Face dataset one split at a time

`MtebLayout` reads the folder that a host builds and the folder that `hf download` gives after its upload alike. Each `write` writes one split as Parquet and merges its configs into `README.md`, as `push_to_hub` of Hugging Face datasets does. The schema of each file types its columns, so `load_dataset` and the viewer of the Hub need no `dataset_info` in the card ([ADR 0008](./docs/adr/0008-a-hugging-face-dataset-layout-writes-parquet-whose-schema-types-each-column.md)).

```ts title="mteb.ts"
import { readFile } from 'node:fs/promises';

import { Qrels } from '@zukhruf/evals/ranking';
import { DirFileSystem } from '@zukhruf/fs';

import {
  MemoryCorpus,
  MtebLayout,
  TestCollection,
} from '@capricious/collections';

const corpus = new MemoryCorpus(
  new Map([
    ['d1', { title: 'Cats', text: 'A cat purrs.' }],
    ['d2', { title: undefined, text: 'A dog barks.' }],
  ]),
);
const judged = (query: string, text: string, document: string) =>
  new TestCollection({
    corpus,
    queries: new Map([[query, text]]),
    qrels: new Qrels(new Map([[query, new Map([[document, 1]])]])),
    ignoreIdenticalIds: false,
  });

await new MtebLayout({ subset: 'search', split: 'dev' }).write(
  judged('q1', 'Which pet purrs?', 'd1'),
  'graded',
);
await new MtebLayout({ subset: 'search', split: 'test' }).write(
  judged('q2', 'Which pet barks?', 'd2'),
  'graded',
);
console.log(await readFile('graded/README.md', 'utf8'));

const layout = new MtebLayout({ subset: 'search', split: 'test' });
const parts = await layout.read(new DirFileSystem('graded'));
console.log(JSON.stringify(layout));
console.log('queries', [...parts.queries]);

try {
  await new MtebLayout({ subset: 'similar', split: 'test' }).read(
    new DirFileSystem('graded'),
  );
} catch (error) {
  console.log(String(error));
}
```

Output:

```text
---
configs:
- config_name: search-corpus
  data_files:
  - split: corpus
    path: corpus.parquet
- config_name: search-qrels
  data_files:
  - split: dev
    path: qrels/search/dev.parquet
  - split: test
    path: qrels/search/test.parquet
- config_name: search-queries
  data_files:
  - split: queries
    path: queries.parquet
---

{"format":"mteb","subset":"search","split":"test"}
queries [ [ 'q2', 'Which pet barks?' ] ]
NotInCardError: README.md: the card has no config "similar-corpus"; its configs are search-corpus, search-qrels, search-queries
```

All splits and subsets of test collections share one `corpus.parquet` and one `queries.parquet`. The qrels of each split say which queries are its own. The card has no subset `similar`, so its read is refused with the names of the configs.

`Topics` have no qrels that mark a query as theirs. So each split gets a queries file of its own, `queries/<subset>/<split>.parquet`, or `queries/<split>.parquet` with no subset ([ADR 0009](./docs/adr/0009-a-hugging-face-dataset-layout-gives-a-split-a-queries-file-of-its-own-unless-its-qrels-judge-each-of-its-queries.md)). A `TopicsWithQrels` that is no `TestCollection` gets one too:

```ts title="ungraded.ts"
import { glob, readFile } from 'node:fs/promises';

import { Qrels } from '@zukhruf/evals/ranking';

import {
  MemoryCorpus,
  MtebLayout,
  TestCollection,
  Topics,
} from '@capricious/collections';

const corpus = new MemoryCorpus(
  new Map([['d1', { title: 'Cats', text: 'A cat purrs.' }]]),
);
const asked = (query: string, text: string) =>
  new Topics({
    corpus,
    queries: new Map([[query, text]]),
    ignoreIdenticalIds: false,
  });
const dev = new MtebLayout({ subset: 'search', split: 'dev' });
const test = new MtebLayout({ subset: 'search', split: 'test' });

await dev.write(asked('q1', 'Which pet purrs?'), 'ungraded');
await test.write(asked('q2', 'Which pet barks?'), 'ungraded');
const files = await Array.fromAsync(
  glob('**/*.{md,parquet}', { cwd: 'ungraded' }),
);
console.log(files.toSorted().join('\n'));
console.log(await readFile('ungraded/README.md', 'utf8'));

// A test collection of q1, and then one that no longer has q1.
const graded = (query: string) =>
  new TestCollection({
    ...asked(query, 'Which pet purrs?'),
    qrels: new Qrels(new Map([[query, new Map([['d1', 1]])]])),
  });
await dev.write(graded('q1'), 'graded-again');
try {
  await dev.write(graded('q3'), 'graded-again');
} catch (error) {
  console.log(String(error));
}
```

Output:

```text
README.md
corpus.parquet
queries/search/dev.parquet
queries/search/test.parquet
---
configs:
- config_name: search-corpus
  data_files:
  - split: corpus
    path: corpus.parquet
- config_name: search-queries
  data_files:
  - split: dev
    path: queries/search/dev.parquet
  - split: test
    path: queries/search/test.parquet
---

RangeError: write changed nothing in graded-again: queries.parquet holds the query "q1", which no qrels judge after this write, so nothing says which split it is of. Instead, write every split again, into a new folder
```

### The folders that `write` takes

`write` takes the folders of this list and refuses every other one before it changes a file. The own path of a split is the one above, below the `data_dir` of the config:

| The queries config of the card                                                                                                                                                                                          | Topics go to                                                                 | A test collection goes to                                                   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| **None**: the folder is not there or is empty, `README.md` has no front matter, or it names other configs only                                                                                                          | the own path of the split                                                    | `queries.parquet`, named for the split `queries`                            |
| **One file for every split**: a path with no split name, one split at another path than its own (`dev: gold/dev.parquet`), or several splits at one path. The file is not there yet, or qrels judge each of its queries | the own path, with the queries of the file that the qrels of the split judge | that file, or the own path of a split that a card with several splits lacks |
| **A file of its own for each split**. Every file is there, or the card names the split that you write                                                                                                                   | the file of the split, or the own path of a split that the card lacks        | the same                                                                    |
| **Both**, as `write` leaves a folder: the split `queries` names the shared file, and other splits have files of their own                                                                                               | as in the two rows above, by the file that the split has now                 | the same                                                                    |

- A name that starts with a dot is supported, such as `.queries.parquet` or the subset `.a`.
- A file can be a symbolic link to a file outside the folder, as in a snapshot of the Hugging Face cache. The write replaces the link, and the file outside stays as it was. A folder that is a symbolic link is not supported.
- A corpus, queries or qrels file that the card names and that is not there yet has no rows for a write. `read` refuses a config until every file that it names is there. So write each split that the card names before the first read.
- Every reader takes the only split of a config for any split. So `dev: gold/dev.parquet` as the only split does not say that the file is of `dev` alone. To choose the paths, name a file for each of two splits or more before the first write, with `DatasetCard.withSplit` of `@zukhruf/hugging-face`.

A refused write leaves the folder as it was, byte for byte. Its `RangeError` names the folder, what is wrong and what to do, as the last line of the output above. What `read` refuses too, such as a card that cannot be read, is the error of `read`. An error of the disk, such as `EACCES`, passes through as it is.

| `write` refuses                                                                                                                                                                                                                                                                                                        | What to do                                                                        |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| a shared file with a query that no qrels judge after the write: a test collection is written again without a query that it had, or a version of `@zukhruf/evals` below 0.8.807 put the topics of every split there                                                                                                     | write every split again, into a new folder                                        |
| a file that the write needs and that another split, subset or part of the dataset names too, by its path or by a glob                                                                                                                                                                                                  | name a file of its own for each split before the first write, or use a new folder |
| a file that is there and that the card does not name, or that the card would no longer name, such as the qrels of the split at another path than `qrels/<subset>/<split>.parquet`                                                                                                                                      | write every split again, into a new folder                                        |
| a file for the split `queries` that is not there, beside a file for each split                                                                                                                                                                                                                                         | leave `queries` out                                                               |
| a file or a folder that a symbolic link reaches: a path below a folder that is a link, a link that leads to no file (its target is not there or is no file, a file is in the middle of its path, its name is too long, or the links go in a circle), and a named file that is a link to a file that the write replaces | write every split again, into a new folder                                        |
| a folder or a named pipe at the path of a file, or a file or a named pipe at the path of a folder                                                                                                                                                                                                                      | write every split again, into a new folder                                        |
| a split that the card lacks, while the card names a queries or qrels file that is not there                                                                                                                                                                                                                            | name the split in the card too, or write the named splits first                   |
| no `data_files` in the corpus or the queries config, a glob, several paths or a file that is not Parquet for any split of the queries config, and a corpus, queries or qrels config that Hugging Face datasets would not load                                                                                          | name one Parquet file for each split                                              |
| qrels of the split that judge a query which its queries file would lack                                                                                                                                                                                                                                                | write every split again, into a new folder                                        |
| a row that the file holds with other fields                                                                                                                                                                                                                                                                            | write the row with the fields that the file has, or use a new folder              |
| a column of a corpus or queries file whose rows the write keeps, which the format of the write does not name: the write would delete it from each row, those of other splits too                                                                                                                                       | write with a format that names each column, or use a new folder                   |
| a `.huggingface.yaml` with `configs`                                                                                                                                                                                                                                                                                   | move them into `README.md`, or use a new folder                                   |
| the split `queries`, a subset that is empty, `.` or `..`, that has a wildcard or a sign that datasets refuses in the name of a config, or that ends in `.parquet`, and a name of a file or a folder that differs from another one only in case or in its Unicode form                                                  | use another name                                                                  |

**Some old folders are not refused.** Versions of `@zukhruf/evals` below 0.8.807 put the topics of every split into one file, and nothing in some of those folders tells the splits apart: a card whose only queries split is at its own path, such as `dev: queries/dev.parquet`, and a file of topics whose queries the qrels of one split judge. Write each folder of topics that such a version made again, into a new folder. Do not wait for the error.

**BEIR reads the first queries file only.** MTEB's loader reads the split that it is asked for. BEIR's `HFDataLoader` reads the first split of the config `queries` (BEIR 2.2.0, `beir/datasets/data_loader_hf.py:141`), so it misses the queries that only a later split has.

## Load a large corpus, or a split of Parquet files

A layout reads each file of the corpus once, as a stream, and keeps an index from each id to its row. So a corpus larger than the heap loads. `readTopics` of a `corpus.jsonl` of 8,841,823 passages, the count of MS MARCO, took 710 MB of heap and 13.3 s, where a `Map` of them took 3,911 MB of a 4,192 MB heap ([ADR 0007](./docs/adr/0007-a-corpus-stays-on-disk-and-is-read-by-id-or-in-order.md)).

`MtebLayout` reads a Parquet file one row group at a time. A split is the list of its files in the order of the card, and the matches of a glob come in the order of their bytes. This reads a dataset of the Hub from the folder that `hf download` prints:

```sh
msmarco=$(hf download mteb/MSMARCO_test_top_250_only_w_correct-v2 --repo-type dataset \
  --revision 94fbe7a44c4b2b6a4f663879aa34edb76aca0b8d \
  --include 'README.md' --include 'corpus/*' --include 'queries/*' --include 'data/*' \
  --format quiet)
node msmarco.ts "$msmarco"
```

```ts title="msmarco.ts"
import { DirFileSystem } from '@zukhruf/fs';

import { MtebLayout, TestCollection, Topics } from '@capricious/collections';

const [, , folder] = process.argv;
if (folder === undefined) throw new Error('Give the folder of the dataset');
// The card names each split by a glob, such as corpus/test-*.
const fileSystem = new DirFileSystem(folder);
const layout = new MtebLayout({ split: 'test' });
const topics = new Topics({
  ...(await layout.readTopics(fileSystem)),
  ignoreIdenticalIds: false,
});
console.log('passages', topics.corpus.size, 'queries', topics.queries.size);
for await (const [id, { text }] of topics.corpus) {
  console.log('first', id, text.length);
  break;
}
console.log('get', (await topics.corpus.get('421'))?.text.length);
console.log('get', await topics.corpus.get('no such passage'));

try {
  new TestCollection({
    ...(await layout.read(fileSystem)),
    ignoreIdenticalIds: false,
  });
} catch (error) {
  console.log(String(error));
}
```

Output (hf 2.7.0):

```text
passages 8812 queries 43
first 421 208
get 208
get undefined
UnmatchedQrelsError: the qrels of the test collection judge the document "1017759" for the query "19335", which its corpus lacks
```

This set reads as `Topics`. Its qrels judge passages that its corpus lacks, so `TestCollection` refuses it. `break` ends the pass, and the corpus closes the file.

The layout checks the footer of a Parquet file before it reads a row, since hyparquet does not. Each column chunk must be in the bytes before the footer, each row group must have one column chunk for each leaf of the schema, and the counts of rows and of values must agree. A file that breaks a rule is refused before its first row, such as:

```text
UndecodableParquetError: data/test-00000-of-00001.parquet: cannot be decoded as parquet: column chunk 2 of row group 9, "score", counts 260 values, one for each row, not 261
```

Other damage can pass these checks: see [What the package does not do](#what-the-package-does-not-do).

## Pool the pairs to judge

The qrels of a collection grade only the documents that the systems of their time found. A new system finds documents that nobody graded, and a new collection has no grade at all. `DepthPool` makes TREC's depth-k pool, the list of pairs to grade: for each query, the union of the first k documents of each run.

```ts title="pool.ts"
import { JsonQrels, Qrels, TrecQrels, TrecRun } from '@zukhruf/evals/ranking';

import {
  DepthPool,
  MemoryCorpus,
  TestCollection,
  Topics,
  TopicsWithQrels,
} from '@capricious/collections';

// Each query is also a document of the corpus, under the same id.
const topics = new Topics({
  corpus: new MemoryCorpus(
    new Map(
      ['q1', 'q2', 'a', 'b', 'c', 'd', 'e'].map((id) => [
        id,
        { title: undefined, text: `the text of ${id}` },
      ]),
    ),
  ),
  queries: new Map([
    ['q1', 'the text of q1'],
    ['q2', 'the text of q2'],
  ]),
  ignoreIdenticalIds: true,
});
// The same topics with the human grades of the collection.
const collection = new TestCollection({
  ...topics,
  qrels: new TrecQrels().parse('q1 0 a 2\nq1 0 b 0\nq2 0 c 1\n'),
});

const runs = [
  new TrecRun().parse(
    [
      'q1 Q0 q1 1 9.1 bm25',
      'q1 Q0 a 2 7.4 bm25',
      'q1 Q0 d 3 6.0 bm25',
      'q1 Q0 e 4 5.5 bm25',
      'q2 Q0 c 1 8.8 bm25',
      'q2 Q0 e 2 5.2 bm25',
    ].join('\n'),
    { name: 'bm25' },
  ),
  new TrecRun().parse(
    [
      'q1 Q0 b 1 0.91 dense',
      'q1 Q0 a 2 0.80 dense',
      'q1 Q0 c 3 0.75 dense',
      'q2 Q0 d 1 0.77 dense',
      'q2 Q0 c 2 0.70 dense',
    ].join('\n'),
    { name: 'dense' },
  ),
];

const pool = new DepthPool({ depth: 2 }).pool(collection, runs);

console.log(
  `${pool.pairs} pairs: ${pool.judged} judged, ${pool.toGrade} to grade`,
);
console.log(pool.select('to-grade'));
process.stdout.write(new JsonQrels().stringify(new Qrels(pool.qrels)));

const first = new DepthPool({ depth: 2 }).pool(topics, runs);
console.log(
  `\nWith no human grades: ${first.pairs} pairs, ${first.toGrade} to grade`,
);

// After a first judging that graded q1 alone, the pool keeps those grades.
const again = new DepthPool({ depth: 2 }).pool(
  new TopicsWithQrels({
    ...topics,
    qrels: new TrecQrels().parse('q1 0 a 2\nq1 0 b 0\n'),
  }),
  runs,
);
console.log(
  `With the grades of q1 alone: ${again.pairs} pairs, ${again.toGrade} to grade`,
);
console.log(again.select('to-grade'));
```

Output:

```text
6 pairs: 3 judged, 3 to grade
[
  { query: 'q1', document: 'd' },
  { query: 'q2', document: 'e' },
  { query: 'q2', document: 'd' }
]
{
  "q1": {
    "a": 2,
    "d": -1,
    "b": 0
  },
  "q2": {
    "c": 1,
    "e": -1,
    "d": -1
  }
}

With no human grades: 6 pairs, 6 to grade
With the grades of q1 alone: 6 pairs, 4 to grade
[
  { query: 'q1', document: 'd' },
  { query: 'q2', document: 'c' },
  { query: 'q2', document: 'e' },
  { query: 'q2', document: 'd' }
]
```

- **The class of the topics picks the grades.** `TopicsWithQrels` and `TestCollection` keep their human grades in the pool, and every other pooled pair gets -1. Each pair of plain `Topics` gets -1. To pool again after a judging, give `TopicsWithQrels` of every query and the grades so far: a graded pair is no pair to grade again.
- **`bm25` ranks `q1` first for the query `q1`, and `q1` is not pooled.** The topics set `ignoreIdenticalIds`, so the query's own document goes before the cut, and `a` and `d` move up into the first 2. No grade is paid for a query against itself.
- **`select('to-grade')` gives the pairs for the judge**, and `select('graded')` the graded ones, to check a judge against them. `select(pairs)` takes a list of your own.
- **A -1 is no grade.** It is in the pool but not judged ([evals ranking ADR 0004](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/evals/docs/adr/ranking/0004-ranking-scores-incomplete-qrels-as-trec-eval-10-does.md)), and most measures read it as not relevant. Score after the grades of the judge replace it.
- **Pool at the deepest cutoff that you score.** Once its pairs are graded, a pool of depth k has a grade for each document that a measure at k or less reads from these runs.
- **A query that no run answers has no entry, and a pool can be empty.** `Qrels` refuses an empty one, so check `pool.pairs` before `new Qrels(pool.qrels)`.

The pool is trectools' `make_pool(runs, strategy="topX")`, with each run in the order of trec_eval ([evals ranking ADR 0016](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/evals/docs/adr/ranking/0016-a-relevance-evaluator-scores-runs-on-a-test-collection-and-a-depth-pool-pools-them-as-the-leaders-of-ranked-lists-do.md)).

## Score a run on a collection

`RetrievalEvaluator` scores runs on one `TestCollection` with a list of measures of `@zukhruf/evals/ranking`. `RelevanceEvaluator` of evals scores a run on qrels, as pytrec_eval does. Qrels alone do not say whether the queries are documents of the corpus. When the collection sets `ignoreIdenticalIds`, `RetrievalEvaluator` drops the query's own document from the run before any measure, so the next document moves up one rank, as BEIR and MTEB do above pytrec_eval. `RelevanceEvaluator` on the qrels alone keeps that document:

```ts title="duplicates.ts"
import {
  Qrels,
  RankedPrecision,
  ReciprocalRank,
  RelevanceEvaluator,
  TrecRun,
} from '@zukhruf/evals/ranking';

import {
  MemoryCorpus,
  RetrievalEvaluator,
  TestCollection,
} from '@capricious/collections';

// Each ticket is a document. The query t1 is the ticket t1.
const collection = new TestCollection({
  corpus: new MemoryCorpus(
    new Map([
      ['t1', { title: undefined, text: 'The page is blank' }],
      ['t2', { title: undefined, text: 'Blank page after login' }],
      ['t3', { title: undefined, text: 'The export is slow' }],
    ]),
  ),
  queries: new Map([['t1', 'The page is blank']]),
  qrels: new Qrels(new Map([['t1', new Map([['t2', 1]])]])),
  ignoreIdenticalIds: true,
});
// The search finds the ticket itself first.
const run = new TrecRun().parse(
  't1 Q0 t1 1 9.9 bm25\nt1 Q0 t2 2 5.1 bm25\nt1 Q0 t3 3 0.4 bm25\n',
  { name: 'bm25' },
);
const measures = [new ReciprocalRank(), new RankedPrecision({ k: 1 })];

const ofCollection = new RetrievalEvaluator(collection, measures);
const ofQrels = new RelevanceEvaluator(collection.qrels, measures);
console.log(ofCollection.evaluate(run).meanScores);
console.log(ofQrels.evaluate(run).meanScores);
```

Output:

```text
Map(2) { 'RR' => 1, 'P@1' => 1 }
Map(2) { 'RR' => 0.5, 'P@1' => 0 }
```

Give a collection to `RetrievalEvaluator`, also when it does not set the flag: the scores are then those of `RelevanceEvaluator`. Use `RelevanceEvaluator` when you have qrels and no collection. `evaluate(run)` gives `scores`, measure → query → value, and `meanScores`. A judged query that the run does not answer scores 0, and so does one whose only answer was its own document. A list that names one measure twice is a `RangeError`.

The name is that of MTEB. MTEB's `RetrievalEvaluator` also runs the search, and this one does not: `Runner` of [`@capricious/run`](../run) does.

## Score a run on a slice of the pairs

The rows of a collection can hold a fact beside the text, such as whether the text of a ticket is known to be the text on the day it was filed. A `PairSlice` names a part of the collection by such columns, one or more of the query row and one or more of the document row, to report a second number beside the one for all pairs ([ADR 0012](./docs/adr/0012-a-pair-slice-scores-a-run-as-if-each-document-outside-it-were-not-in-the-collection.md)). In this program `t2` was changed after the filing, and nobody knows it of `t4`:

```ts title="slice.ts"
import { mkdir, writeFile } from 'node:fs/promises';

import { NormalizedDcg, TrecRun, Unjudged } from '@zukhruf/evals/ranking';
import { DirFileSystem } from '@zukhruf/fs';

import {
  JsonQrelsLayout,
  PairSlice,
  RetrievalEvaluator,
  TestCollection,
} from '@capricious/collections';

await mkdir('filed', { recursive: true });
await writeFile(
  'filed/corpus.jsonl',
  '{"_id": "t1", "text": "Search takes ten seconds.", "proven": true}\n' +
    '{"_id": "t2", "text": "Slow search, see n1.", "proven": false}\n' +
    '{"_id": "t3", "text": "The export is slow.", "proven": true}\n' +
    '{"_id": "t4", "text": "The index is rebuilt.", "proven": null}\n',
);
await writeFile(
  'filed/queries.jsonl',
  '{"_id": "n1", "text": "Search is slow.", "proven": true}\n' +
    '{"_id": "n2", "text": "Search hangs.", "proven": true}\n' +
    '{"_id": "n3", "text": "Slow export.", "proven": false}\n',
);
await writeFile(
  'filed/qrels.json',
  '{"n1": {"t1": 1, "t2": 1}, "n2": {"t2": 1}, "n3": {"t3": 1}}',
);

const files = new DirFileSystem('filed');
const layout = new JsonQrelsLayout();
const collection = new TestCollection({
  ...(await layout.read(files)),
  ignoreIdenticalIds: false,
});
const run = new TrecRun().parse(
  'n1 Q0 t2 1 9.1 bm25\nn1 Q0 t3 2 7.0 bm25\nn1 Q0 t1 3 6.2 bm25\n' +
    'n2 Q0 t2 1 5.5 bm25\nn3 Q0 t3 1 8.0 bm25\n',
  { name: 'bm25' },
);
const measures = [new NormalizedDcg({ k: 10 }), new Unjudged({ k: 2 })];

const slice = new PairSlice({
  name: 'proven',
  query: { proven: true },
  document: { proven: true },
});
const sliced = slice.of(
  collection,
  await layout.readColumns(files, slice.columns()),
);

console.log(new RetrievalEvaluator(collection, measures).evaluate(run).scores);
for (const { scores } of sliced.evaluate([run], measures)) console.log(scores);
console.log(sliced.counts);
console.log(JSON.stringify(slice));

try {
  await layout.readColumns(files, { queries: ['proven'], documents: ['kind'] });
} catch (error) {
  console.log(String(error));
}
```

Output:

```text
Map(2) {
  'nDCG@10' => Map(3) { 'n1' => 0.9197207891481876, 'n2' => 1, 'n3' => 1 },
  'Unjudged@2' => Map(3) { 'n1' => 0.5, 'n2' => 0, 'n3' => 0 }
}
Map(2) {
  'nDCG@10' => Map(1) { 'n1' => 0.6309297535714575 },
  'Unjudged@2' => Map(1) { 'n1' => 0.5 }
}
{
  queries: { scored: 1, of: 3, withoutRelevant: 1, unknown: 0 },
  pairs: { judged: 1, of: 4, relevant: 1 },
  documents: { matching: 2, of: 4, unknown: 1 }
}
{"name":"proven","query":{"proven":true},"document":{"proven":true}}
MissingColumnError: corpus.jsonl: the file has no column "kind"; its columns are _id, text, proven
```

The slice scores as if each document outside it were not in the collection:

- **A query that does not match leaves the mean**: `n3`.
- **A document that does not match leaves the qrels and the run.** `t2` was first for `n1`, so `t3` and `t1` move up a rank.
- **A document that matches and has no grade stays**, and counts as not relevant: `t3`. `Unjudged` among the measures says how much of a top k has no grade.
- **A query that keeps no relevant pair leaves the mean and is counted** in `withoutRelevant`: `n2`, whose only relevant ticket was `t2`. Relevant is a grade of 1 or more in the qrels. A measure with a higher level scores a query that has nothing at its level 0, as `RetrievalEvaluator` does on any collection.
- **A null is not a match.** It means "not known", and `unknown` counts the rows that a null alone keeps out: `t4`.

Compare systems with each other inside one slice, and never a slice with the whole: documents left its lists, so its level moves for that reason alone. Print `counts` beside the score, since a slice can rest on a few queries. A slice with none is an `EmptySliceError`: catch it to print its message in place of a score, and let a `RefusedCollectionError` through, as it is a mistake in the declaration or in the data.

`slice.membership({ query, document }, columns)` says of one judged pair whether both rows match, whatever its grade: `'inside'`, `'outside'`, or `'unknown'` when a null alone decides it. A value that no row of a side has is refused, as `of` refuses it. A judge's agreement with people is split by it, since no list changes there.

`toJSON()` is the declaration with its columns sorted, so a host can keep it in the key of a score. It belongs in no key of a run, of a grade or of a held-out split: a slice changes none of them.

A column is a string or a boolean. A Parquet file has a column when its schema has it, also when each value is null. A JSON Lines file has a field when one of its rows has it, and a row that lacks it has a null there.

## Move from `@zukhruf/evals/ranking`

The classes of this package, but for `RetrievalEvaluator`, were in `@zukhruf/evals/ranking` up to `@zukhruf/evals` 0.8.827. Version 0.8.828 has none of them. [ADR 0010](./docs/adr/0010-a-test-collection-is-a-package-of-its-own-above-the-scorer.md) lists the names that changed. The layout of MTEB described itself with `format: 'hf'` there and with `format: 'mteb'` here, so each key that holds its `toJSON()` is new.

`nx migrate` to `@zukhruf/nx` 0.8.828 or newer moves the imports, and prints a step for what it cannot move ([the migration `move-test-collection-to-capricious`](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/nx/README.md)). Run the whole test suite after it: it cannot see an import that a test assembles at run time.

Move all imports of a program at once. With evals 0.8.827 or older, a program can still mix the two packages. The classes tell each other by `instanceof`, so this package takes a `TestCollection` of evals for plain `Topics`, with no error: `write` of each layout writes no qrels, and `DepthPool` gives each graded pair -1, so a judge is paid to grade it again.

**Do not answer a cut decision record of before the move with `lost`.** `capricious confirm` writes one record for each held-out split, under a key that holds the `toJSON()` of the layout. A whole record is still matched by its queries, so a spent split stays spent. When a record from before the move is cut, such as by a merge, only its old key is left, and no split of `MtebLayout` has that key. `confirm` then blocks and offers to accept the record as lost. If you accept, a split that is spent can be confirmed a second time. Restore the file from git or from a backup ([Confirm a decision](../../docs/recipes/confirm-a-decision.md)).

**`QueryFormat` of evals is `RowFormat` here** ([ADR 0011](./docs/adr/0011-one-row-format-reads-and-writes-the-row-of-a-query-and-of-a-document.md)). The migration of `@zukhruf/nx` 0.8.828 moves the import under its old name, and the migration `rename-query-format-to-row-format` of 0.8.831 renames it with each use in the file, raises the `@capricious` pins to 0.1.105 and prints a step for each place that it cannot follow.

## Errors

`RefusedCollectionError` is data that this package refuses. It is a family of classes, one for each next step, and only a class below it is thrown ([ADR 0013](./docs/adr/0013-a-refusal-is-a-class-for-each-next-step-under-one-family-and-a-host-throws-its-own.md)). Catch the family for any of them. Data that a reader of evals refuses is a `RefusedDataError` of `@zukhruf/evals/ranking`: a line that is not a JSON object, an empty `_id` of a row, a qrels row of an `MtebLayout` whose score is no whole number, or a value of `readColumns` that is no string, boolean or null. The message of each starts with the place, in the one shape that evals gives each refusal ([evals ranking ADR 0028](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/evals/docs/adr/ranking/0028-qrels-are-also-built-row-by-row-and-a-layout-names-the-file-of-qrels-that-it-refuses.md)):

- `<file>: line N: <reason>` for a line, such as `corpus.jsonl: line 2: text is a string, not undefined`, and `<file>: row N: <reason>` for a row of a Parquet file. N counts from 1.
- `<file>: <reason>` for a whole file, such as `qrels.json: not JSON: …`.
- `<reason>` alone for parts that a host gives and that do not agree, such as `a test collection holds one query or more, not none`.

| `RefusedCollectionError`  | When                                                                                                                                                                                                                                                                       | Next step                                   |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `RepeatedRowError`        | Two rows of the corpus or of the queries have one id.                                                                                                                                                                                                                      | Remove one of the two.                      |
| `RefusedRowError`         | The `RowFormat` does not parse a row, such as a `text` that is not a string.                                                                                                                                                                                               | Correct that row.                           |
| `RefusedFieldError`       | `parse` of a `TextQuery`, a `TextDocument` or a `TitledDocument` gets a field of another type. From a layout it is the `cause` of a `RefusedRowError`.                                                                                                                     | Write a string.                             |
| `EmptyIdError`            | An id that a host gives is the empty string: in a `MemoryCorpus`, a `Pool`, or the queries or the corpus of `Topics` ([evals ranking ADR 0029](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/evals/docs/adr/ranking/0029-an-id-is-never-the-empty-string.md)). | Give it an id.                              |
| `EmptyCollectionError`    | `new Topics` gets no document or no query.                                                                                                                                                                                                                                 | Give a file that has a row.                 |
| `UnmatchedQrelsError`     | The qrels judge a query or a document that the collection lacks ([the list](#hold-a-collection-in-memory)).                                                                                                                                                                | Add the row, or remove the grade.           |
| `UnjudgedQueryError`      | `new TestCollection` gets a query that its qrels do not judge.                                                                                                                                                                                                             | Grade it, or use `TopicsWithQrels`.         |
| `RefusedQrelsError`       | evals refuses the text of a qrels file, or qrels with no query. A qrels row of an `MtebLayout` that it refuses stays its `RefusedDataError`.                                                                                                                               | What the `cause` says.                      |
| `RefusedDatasetCardError` | `MtebLayout` reads a card that `@zukhruf/hugging-face` refuses.                                                                                                                                                                                                            | Correct the card.                           |
| `NotInCardError`          | The card lacks a config, or the split of a config with several.                                                                                                                                                                                                            | Name one that the card has.                 |
| `UnresolvedFilesError`    | A config gives no files, such as by a path or a glob that matches no data file.                                                                                                                                                                                            | Correct its `data_files`.                   |
| `SplitFormatError`        | A split has a file that is neither `.jsonl` nor `.parquet`, or files of both.                                                                                                                                                                                              | Write the split in one of the two.          |
| `UndecodableParquetError` | A Parquet file cannot be decoded, or its footer breaks a rule.                                                                                                                                                                                                             | Get the file again.                         |
| `MissingColumnError`      | `readColumns` gets a name that a file has no column of. A JSON Lines file with no row lacks no column.                                                                                                                                                                     | Name a column that the file has.            |
| `OtherColumnsError`       | `PairSlice.of` or `membership` gets columns that lack a query or a document that the qrels judge, such as those of another split, or whose documents are not those of the corpus.                                                                                          | Read them from the files of the collection. |
| `SliceValueError`         | A `PairSlice` names a value that no row has, such as a misspelled one, or a value of another type than a row holds.                                                                                                                                                        | Correct the value in the slice.             |

A dataset card that `@zukhruf/hugging-face` refuses has the words of that package. The reason for a query or a document that your `RowFormat` refuses is the message of your error. In both, the refusal is the `cause`.

A layout of your own throws a class of its own, which `brandOperational` marks as one that a person can fix:

```ts
import { ErrorScope } from '@zukhruf/errors';

const errors = new ErrorScope('@example/topics');

export class RowWithoutTextError extends Error {
  override readonly name = 'RowWithoutTextError';
  static {
    errors.brandOperational(this, 'RowWithoutTextError');
  }

  constructor(file: string, line: number) {
    super(`${file}: line ${line}: the row has no text`);
  }
}
```

The classes of this package are under `ErrorScope('@capricious/collections')` of `@zukhruf/errors`, so an error of another copy of the package is one of this copy. `report` of `@zukhruf/errors` gives the message of each and no stack.

| Error                      | When                                                                                                                                                                                                                                                                                                                                      |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EmptySliceError`          | `PairSlice.of` keeps no query with a relevant pair, though some row has each value of the slice. It is no `RefusedCollectionError`: a slice with no query is a fact of the data, not a mistake. Its message counts what matches: `1 of 4 queries match, and 1 of 5 documents`.                                                            |
| `FileNotFoundError`        | `BeirLayout` or `JsonQrelsLayout` reads a file system that lacks a file of the collection: the error of `@zukhruf/fs`, unchanged. `MtebLayout` gives an `UnresolvedFilesError` for it. Its `write` gives a `FileNotFoundError`, before it changes a file, when a folder below cannot be found again, such as one whose name is not UTF-8. |
| `UnexpectedEndOfFileError` | A Parquet file is cut short while it is read: the error of `@zukhruf/fs`.                                                                                                                                                                                                                                                                 |
| `Error`                    | `get` of a corpus that a layout read finds another id at the place of the row: the file changed after the read. The message names the file.                                                                                                                                                                                               |
| `RangeError`               | `new MtebLayout` gets a split name that Hugging Face datasets does not take, such as `held-out`; its `write` gets a folder, a card or a name that it does not support ([the list](#the-folders-that-write-takes)).                                                                                                                        |
| `RangeError`               | A `TextQuery`, a `TextDocument`, a `TitledDocument` or the `fields` of your own `RowFormat` names `_id` or `id`, which a layout reads as the id of a row, or a `TitledDocument` names one field twice.                                                                                                                                    |
| `RangeError`               | `new PairSlice` gets a name that cannot be the name of a folder, a side with no column, or `_id` or `id` as a column, which `readColumns` refuses too; `PairSlice.of` gets rows without a column of the slice.                                                                                                                            |
| `RangeError`               | `new DepthPool` gets a depth that is not a whole number of 1 or more, or `new RetrievalEvaluator` a list that names a measure twice.                                                                                                                                                                                                      |
| `TypeError`                | `DepthPool.pool` gets runs that share a name, or `Pool.select` a pair that is not in the pool. The message names them.                                                                                                                                                                                                                    |

## What the package does not do

- **It has no measure of its own, downloads nothing, judges nothing and builds no dataset.** The measures are in `@zukhruf/evals/ranking`, `hf download` gets a dataset, [`@capricious/assessor`](../assessor) judges, and [`@capricious/datasets`](../datasets) builds.
- **`MtebLayout` does not read `top_ranked` and `instruction`.** They are two optional configs of MTEB: the documents to rank again for each query, and an instruction beside each query. A card that has them reads as if it had none.
- **It keeps no column that a format does not name.** A layout with no `documents` reads the title and the text of a document only. A `write` of `MtebLayout` that would delete a column of a file is [refused](#the-folders-that-write-takes).
- **A layout reads one split and does not list the splits of a folder** (zukhruf #8435).
- **It reads no gzip corpus**, such as `corpus.jsonl.gz`: `get` reads a row at its byte offset. `BeirLayout` and `JsonQrelsLayout` write no Parquet. `MtebLayout` writes Parquet files and the card, and no JSON Lines.
- **It does not find each damage of a Parquet file.** A wrong type or a lost dictionary offset in the footer can give a wrong value or none, with no error. hyparquet reads the checksum of a page and does not compare it. Compare the file with the SHA-256 that its host gives ([ADR 0007](./docs/adr/0007-a-corpus-stays-on-disk-and-is-read-by-id-or-in-order.md)).
- **A Parquet file whose counts are all far too high ends the process by memory** (zukhruf #11557). The counts agree, so the checks of the footer cannot find it. A file with no columns and a row count that is far too high does the same.
- **A damaged page header of a Parquet file can make the reader spin** (zukhruf #11562). The process runs at 100 % CPU and gives no error, for 40 seconds or more. Read a file that you do not trust in a process that you can end.

## The same concepts in other systems

| This package                                               | Other systems                                                                                                                                                                                                                                                                                                              |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TestCollection`                                           | BEIR: `GenericDataLoader.load(split)`; ir_datasets: the `docs`, `queries` and `qrels` of a dataset; `ignoreIdenticalIds`: `ignore_identical_ids` of BEIR and MTEB                                                                                                                                                          |
| `Topics`                                                   | trectools: the topics of the runs that `make_pool(runs)` gets; ir_datasets: a dataset with docs and queries and no qrels (`msmarco-passage/eval`); PyTerrier: `get_topics()`                                                                                                                                               |
| `TopicsWithQrels`                                          | ir_datasets: a dataset whose qrels judge some of its queries (`msmarco-passage/dev`); PyTerrier: `get_topics()` with `get_qrels()`                                                                                                                                                                                         |
| `Corpus`, `MemoryCorpus`                                   | ir_datasets: `docs_store().get(doc_id)` and `docs_iter()`; pyserini: `LuceneSearcher.doc(docid)`; MTEB v2: a `datasets.Dataset` and `doc_id_to_idx`                                                                                                                                                                        |
| `MtebLayout`                                               | MTEB: `RetrievalDatasetLoader(hf_repo, revision, split, config)`, its config names and `_get_split`; Hugging Face datasets: the `configs` of a card and `push_to_hub(repo, config_name)`                                                                                                                                   |
| `RowFormat`, `TextQuery`, `TextDocument`, `TitledDocument` | ir_datasets: one `_JsonlBase(cls, mapping)` under `JsonlDocs` and `JsonlQueries`, `GenericDoc` and `BeirTitleDoc`; Hugging Face datasets: `rename_column`; BEIR and MTEB read the `text` of a query, and the `title` and the `text` of a document                                                                          |
| `DepthPool`, `Pool`                                        | trectools: `TrecPoolMaker.make_pool(runs, strategy="topX", topX)`, `TrecPool`                                                                                                                                                                                                                                              |
| `PairSlice`, `SlicedCollection`                            | TREC-COVID: the residual collection, whose documents leave the runs and the qrels before the scoring; ir_datasets: a subset with filtered queries and qrels (`disks45/nocr/trec-robust-2004/fold1`); TensorFlow Model Analysis: `SlicingSpec` with `feature_values`; Zeno: a slice of predicates on columns, with its size |
| `RetrievalEvaluator`                                       | BEIR: `EvaluateRetrieval.evaluate(…, ignore_identical_ids)`; MTEB: `RetrievalEvaluator.evaluate(…, ignore_identical_ids)`                                                                                                                                                                                                  |

## API

```ts
// The collection.
export type Document = {
  readonly title: string | undefined;
  readonly text: string;
};
export interface Corpus<D extends Document = Document> {
  readonly size: number;
  has(id: string): boolean;
  get(id: string): Promise<D | undefined>;
  [Symbol.asyncIterator](): AsyncIterator<[id: string, document: D]>;
}
export class MemoryCorpus<D extends Document = Document> implements Corpus<D> {
  constructor(documents: ReadonlyMap<string, D>);
}
export type TopicsData<Q = string, D extends Document = Document> = {
  readonly corpus: Corpus<D>;
  readonly queries: ReadonlyMap<string, Q>;
};
export type SplitData<Q = string, D extends Document = Document> = TopicsData<
  Q,
  D
> & { readonly qrels: Qrels };
export class Topics<Q = string, D extends Document = Document> {
  constructor(
    parts: TopicsData<Q, D> & { readonly ignoreIdenticalIds: boolean },
  );
  readonly corpus: Corpus<D>;
  readonly queries: ReadonlyMap<string, Q>;
  readonly ignoreIdenticalIds: boolean;
}
export class TopicsWithQrels<
  Q = string,
  D extends Document = Document,
> extends Topics<Q, D> {
  constructor(
    parts: SplitData<Q, D> & { readonly ignoreIdenticalIds: boolean },
  );
  readonly qrels: Qrels;
}
export class TestCollection<
  Q = string,
  D extends Document = Document,
> extends TopicsWithQrels<Q, D> {}

// The query or the document of a row.
export interface RowFormat<T> {
  /** The Parquet schema of each field that stringify gives; SchemaElement is of hyparquet. */
  readonly fields: ReadonlyArray<readonly [SchemaElement, ...SchemaElement[]]>;
  parse(fields: Readonly<Record<string, unknown>>): T;
  stringify(value: T): Readonly<Record<string, unknown>>;
}
export class TextQuery implements RowFormat<string> {
  constructor(options?: { readonly text: string });
}
export class TextDocument implements RowFormat<
  Document & { readonly title: undefined }
> {
  constructor(options: { readonly text: string });
}
export class TitledDocument implements RowFormat<Document> {
  constructor(options?: { readonly title: string; readonly text: string });
}
/** T when Q is string, else never: a layout of another Q needs its `queries`. */
export type WhenText<Q, T> = [Q] extends [string]
  ? [string] extends [Q]
    ? T
    : never
  : never;
/** T when D is Document, else never: a layout of another D needs its `documents`. */
export type WhenDocument<D extends Document, T> = [Document] extends [D]
  ? [keyof D] extends [keyof Document]
    ? T
    : never
  : never;
export type FormatOptions<Q, D extends Document> = (
  { readonly queries: RowFormat<Q> } | WhenText<Q, { readonly queries?: never }>
) &
  (
    | { readonly documents: RowFormat<D> }
    | WhenDocument<D, { readonly documents?: never }>
  );
/** The fields of each format that is not the default. */
export type FormatColumns = {
  readonly queries?: readonly string[];
  readonly documents?: readonly string[];
};

// The named columns of the rows.
export type ColumnNames = {
  readonly queries: readonly string[];
  readonly documents: readonly string[];
};
/** One row; null is "not known". */
export type ColumnValues = Readonly<Record<string, string | boolean | null>>;
export type ColumnsData = {
  readonly queries: ReadonlyMap<string, ColumnValues>;
  readonly documents: ReadonlyMap<string, ColumnValues>;
};

// The layouts.
export interface Layout<Q = string, D extends Document = Document> {
  read(fileSystem: FileSystem): Promise<SplitData<Q, D>>;
  readTopics(fileSystem: FileSystem): Promise<TopicsData<Q, D>>;
  readColumns(fileSystem: FileSystem, names: ColumnNames): Promise<ColumnsData>;
  write(topics: Topics<Q, D>, directory: string): Promise<void>;
  toJSON(): { readonly format: string };
  columns(): FormatColumns;
}
export type BeirSplitOptions = { readonly split: string };
export class BeirLayout<
  Q = string,
  D extends Document = Document,
> implements Layout<Q, D> {
  constructor(options: BeirSplitOptions & FormatOptions<Q, D>);
}
export class JsonQrelsLayout<
  Q = string,
  D extends Document = Document,
> implements Layout<Q, D> {
  constructor(options: FormatOptions<Q, D>);
  constructor(...none: WhenText<Q, WhenDocument<D, []>>);
}
export type MtebSplitOptions = {
  readonly subset?: string;
  readonly split: string;
};
export class MtebLayout<
  Q = string,
  D extends Document = Document,
> implements Layout<Q, D> {
  constructor(options: MtebSplitOptions & FormatOptions<Q, D>);
}

// The pool.
export type Pair = { readonly query: string; readonly document: string };
export class DepthPool {
  constructor(options: { readonly depth: number });
  pool(topics: Topics<unknown>, runs: readonly Run[]): Pool;
}
export class Pool {
  constructor(qrels: ReadonlyMap<string, ReadonlyMap<string, number>>);
  readonly qrels: ReadonlyMap<string, ReadonlyMap<string, number>>;
  get pairs(): number;
  get toGrade(): number;
  get judged(): number;
  select(which: 'to-grade' | 'graded' | readonly Pair[]): Pair[];
}

// The scores.
export class RetrievalEvaluator {
  constructor(
    collection: TestCollection<unknown>,
    measures: readonly Measure[],
  );
  evaluate(run: Run): RunEvaluation;
}

// A slice of the pairs.
export type SliceValues = Readonly<Record<string, string | boolean>>;
export class PairSlice {
  constructor(options: {
    readonly name: string;
    readonly query: SliceValues;
    readonly document: SliceValues;
  });
  readonly name: string;
  columns(): ColumnNames;
  of(
    collection: TestCollection<unknown>,
    columns: ColumnsData,
  ): SlicedCollection;
  membership(
    pair: Pair,
    columns: ColumnsData,
  ): 'inside' | 'outside' | 'unknown';
  toJSON(): {
    readonly name: string;
    readonly query: SliceValues;
    readonly document: SliceValues;
  };
}
/** PairSlice.of throws it for a slice with no query to score. */
export class EmptySliceError extends Error {
  constructor(facts: {
    readonly slice: string;
    readonly queries: { readonly matching: number; readonly of: number };
    readonly documents: { readonly matching: number; readonly of: number };
  });
  readonly name: 'EmptySliceError';
}
/** PairSlice.of makes it; the package exports its type alone. */
export class SlicedCollection {
  readonly counts: SliceCounts;
  evaluate(
    runs: readonly Run[],
    measures: readonly Measure[],
  ): readonly RunEvaluation[];
}
export type SliceCounts = {
  readonly queries: {
    readonly scored: number;
    readonly of: number;
    readonly withoutRelevant: number;
    readonly unknown: number;
  };
  readonly pairs: {
    readonly judged: number;
    readonly of: number;
    readonly relevant: number;
  };
  readonly documents: {
    readonly matching: number;
    readonly of: number;
    readonly unknown: number;
  };
};

// The refusals.
/** Each name is a class of its own, which the package exports too. */
export abstract class RefusedCollectionError extends Error {
  abstract readonly name:
    | 'RepeatedRowError'
    | 'RefusedRowError'
    | 'RefusedFieldError'
    | 'EmptyIdError'
    | 'EmptyCollectionError'
    | 'UnmatchedQrelsError'
    | 'UnjudgedQueryError'
    | 'RefusedQrelsError'
    | 'RefusedDatasetCardError'
    | 'NotInCardError'
    | 'UnresolvedFilesError'
    | 'SplitFormatError'
    | 'UndecodableParquetError'
    | 'MissingColumnError'
    | 'OtherColumnsError'
    | 'SliceValueError';
}
```

`Qrels`, `Run`, `Measure` and `RunEvaluation` are of `@zukhruf/evals/ranking`, and `FileSystem` is of `@zukhruf/fs`.

## Documentation

**Decisions**

- [ADR 0001](./docs/adr/0001-a-beir-folder-is-read-as-beirs-generic-data-loader-reads-it.md): a BEIR folder is read as BEIR's GenericDataLoader reads it (superseded in part by ADR 0011, [ADR 0005](./docs/adr/0005-a-query-is-a-string-or-a-hosts-record-and-a-query-format-reads-and-writes-its-row.md), evals ranking ADR 0013 and evals ranking ADR 0008).
- [ADR 0002](./docs/adr/0002-a-test-collection-holds-ignore-identical-ids-and-refuses-a-judged-document-its-corpus-lacks-and-a-layout-reads-its-parts.md): a test collection holds ignoreIdenticalIds and refuses a judged document its corpus lacks, and a layout reads its parts (superseded in part by evals ranking ADR 0016).
- [ADR 0003](./docs/adr/0003-a-hugging-face-dataset-layout-reads-a-subset-and-split-by-mtebs-config-names-and-writes-as-push-to-hub-does.md): a Hugging Face dataset layout reads a subset and split by MTEB's config names, and writes as push_to_hub does (superseded in part by ADR 0007 and ADR 0009, amended by ADR 0008).
- [ADR 0004](./docs/adr/0004-topics-are-the-corpus-and-the-queries-with-no-grades-yet-and-a-depth-pool-pools-from-them-as-trectools-does.md): topics are the corpus and the queries with no grades yet, and a depth pool pools from them, as trectools does (superseded in part by ADR 0007).
- [ADR 0005](./docs/adr/0005-a-query-is-a-string-or-a-hosts-record-and-a-query-format-reads-and-writes-its-row.md): a query is a string or a host's record, and a query format reads and writes its row (superseded in part by ADR 0011).
- [ADR 0006](./docs/adr/0006-a-layout-writes-topics-and-the-qrels-only-of-topics-that-hold-qrels.md): a layout writes topics, and the qrels only of topics that hold qrels (superseded in part by ADR 0009).
- [ADR 0007](./docs/adr/0007-a-corpus-stays-on-disk-and-is-read-by-id-or-in-order.md): a corpus stays on disk and is read by id or in order.
- [ADR 0008](./docs/adr/0008-a-hugging-face-dataset-layout-writes-parquet-whose-schema-types-each-column.md): a Hugging Face dataset layout writes parquet whose schema types each column (superseded in part by ADR 0009 and ADR 0011).
- [ADR 0009](./docs/adr/0009-a-hugging-face-dataset-layout-gives-a-split-a-queries-file-of-its-own-unless-its-qrels-judge-each-of-its-queries.md): a Hugging Face dataset layout gives a split a queries file of its own unless its qrels judge each of its queries.
- [ADR 0010](./docs/adr/0010-a-test-collection-is-a-package-of-its-own-above-the-scorer.md): a test collection is a package of its own, above the scorer (superseded in part by ADR 0011).
- [ADR 0011](./docs/adr/0011-one-row-format-reads-and-writes-the-row-of-a-query-and-of-a-document.md): one row format reads and writes the row of a query and of a document (a member of `Layout` added by ADR 0012).
- [ADR 0012](./docs/adr/0012-a-pair-slice-scores-a-run-as-if-each-document-outside-it-were-not-in-the-collection.md): a pair slice scores a run as if each document outside it were not in the collection (its refusals changed by ADR 0013).
- [ADR 0013](./docs/adr/0013-a-refusal-is-a-class-for-each-next-step-under-one-family-and-a-host-throws-its-own.md): a refusal is a class for each next step under one family, and a host throws its own.

Two decisions of `@zukhruf/evals` are for both packages, and this one follows them:

- [Evals ranking ADR 0028](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/evals/docs/adr/ranking/0028-qrels-are-also-built-row-by-row-and-a-layout-names-the-file-of-qrels-that-it-refuses.md): the one shape of a refusal.
- [Evals ranking ADR 0029](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/evals/docs/adr/ranking/0029-an-id-is-never-the-empty-string.md): an id is never the empty string.

**Copied code**

- [Copied code](./docs/copied-code.md)
