# Recipe: Load a test collection

**Use case.** A retrieval eval starts from a test collection: the documents, the queries, and the grades a judge gave. The collection comes from more than one place: a public benchmark on the Hugging Face Hub, or your own folder. Before a system runs, its three parts must agree: a judged document that the corpus lacks scores 0 in every run, and nothing warns you.

**What you need.** `CollectionLoader` and a grades part, `HumanGrades` (or `NoGrades`, for a collection that no one graded yet), of `@capricious/cli/collection`, a file system of `@zukhruf/fs`, a layout of `@capricious/collections` ([evals ranking ADR 0013](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/evals/docs/adr/ranking/0013-a-layout-reads-and-writes-a-test-collection-and-a-format-parses-and-stringifies-one-file.md)), which reads and parses the files, and a `GradeScale` of `@capricious/assessor`. Import the layouts, the query formats, `Topics`, `TestCollection` and `DepthPool` from `@capricious/collections`, not from `@zukhruf/evals/ranking`. The classes tell each other by `instanceof`, so a layout or a `DepthPool` of `@capricious/collections` takes a `TestCollection` of `@zukhruf/evals/ranking` as one with no grades, with no error ([Move from `@zukhruf/evals/ranking`](../../../collections/README.md#move-from-zukhrufevalsranking)).

## The steps

1. Pick the **file system**, where the files come from:
   - A dataset repository on the Hugging Face Hub at one commit: `hf download <repo> --repo-type dataset --revision <40-character commit> --format quiet` of Python's huggingface_hub downloads the commit into its cache and prints the folder of the commit, which a `DirFileSystem` reads (`@zukhruf/fs` ADR 0018). Download the whole commit, or the same `--include` globs on every machine: the snapshot hashes every file of the folder.
   - `new DirFileSystem(path)` of `@zukhruf/fs`: a folder on disk.
2. Pick the **layout**, which files the collection is and how the qrels are written, as a function of the split, `(split) => layout`:
   - `new MtebLayout({ subset, split })`: a Hugging Face dataset repo, whose `README.md` configs name the files of each subset and split; it reads a downloaded repository's folder through `DirFileSystem`.
   - `new BeirLayout({ split })`: `corpus.jsonl`, `queries.jsonl` and `qrels/<split>.tsv`, as BEIR and MTEB's copies on the Hub hold them.
   - `new JsonQrelsLayout()`: `corpus.jsonl`, `queries.jsonl` and `qrels.json`, ranx's JSON map of query → document → whole-number grade.

   Each way the collection keeps only the queries that its qrels judge, in the order of the qrels, as BEIR does. A layout that names no split, such as `JsonQrelsLayout`, reads the same files for any split, so its collection declares one.

3. Declare the **grades** of the collection, the third argument: `new HumanGrades(scale)`, with the scale of the qrels' grades, a `GradeScale` of `@capricious/assessor`, so that a judge's grades enter the qrels on it (`HoleFilling` of `@capricious/assessor`):
   - `{ relevance: 'binary', relevanceLevel }`: 1 is relevant, as in BEIR's SciFact. A judge's grade becomes 1 at `relevanceLevel` or more, else 0; the level is a grade of the evaluation's judge above its least, which the evaluation's loader checks. SciFact's level is 2 of UMBRELA's 0 to 3, TREC DL's.
   - `{ relevance: 'graded' }`: the people grade on the judge's grades, such as UMBRELA's 0 to 3, TREC DL's. A judge's grade enters as given, and each binary measure of the evaluation takes its `relevanceLevel` (`@zukhruf/evals/ranking`).

   `HumanGrades` refuses a human grade outside the scale (`gradesOffScale` of `@capricious/assessor`): 0 or 1 in a binary collection, 0 or more in a graded one. The collection names no judge, so `HoleFilling.fill` refuses a graded collection's human grade that the evaluation's judge cannot give.

4. Declare whether the queries are documents of the corpus under the same ids (a duplicate-question collection), `ignoreIdenticalIds` in the fourth argument, as MTEB declares `ignore_identical_ids` for such a task. It is required: `true` for such a collection, `false` for any other. With `true`, `Runner` of `@capricious/run` gives each `retrieve` a filter that leaves out the query's own document, and fails a query whose answer still holds it with an `OwnDocumentError` ([ADR 0016](../../../../docs/adr/0016-a-run-leaves-the-querys-own-document-out-at-retrieval.md)); the flag is in the run stage's definition, so a change of it makes the run stages run again. `RetrievalEvaluator` of `@capricious/collections` drops the query's own document from each ranked list before it scores, as BEIR's `EvaluateRetrieval.evaluate(ignore_identical_ids=True)` does, and `DepthPool` of `@capricious/collections` drops it before it pools, so the judge never grades a query against itself.
5. Declare the **splits**, `splits` in the fourth argument: one or more names, such as `['dev', 'test']`, as MTEB's `eval_splits` ([ADR 0006](../../../../docs/adr/0006-a-collection-declares-its-splits.md)). Each split is run, judged and scored apart, in stages and folders of its own (`run:<collection>@<split>/<system>`, `runs/<collection>/<split>/`), so a name takes a system key's characters, letters, digits, `_`, `.` and `-`, is not `.` or `..`, and comes once, since it is also part of the glob of its judgments files; the evaluation's loader refuses any other.
6. Declare a **judge layout** only when the judge must read another text than the systems, `judgeLayout` in the fourth argument: `(split) => layout`, over the same file system. It is optional: with none, the judge reads what the systems read. It has to read every query and document of its split, under the same ids; one that lacks a text is refused with a `DeclarationError` ([A text that only the judge reads](../../../../docs/recipes/declare-an-evaluation-in-folders.md#a-text-that-only-the-judge-reads), [ADR 0021](../../../../docs/adr/0021-a-collection-declares-the-layout-that-only-its-judge-reads.md)).
7. Give them to a `CollectionLoader`. `load(split)` reads the split's parts through its grades part, which for `HumanGrades` calls `layout(split).read(fileSystem)`, refuses a split that the collection does not declare with an `UnknownSplitError`, builds a `TestCollection` of `@capricious/collections` from them and `ignoreIdenticalIds` ([collections ADR 0002](../../../collections/docs/adr/0002-a-test-collection-holds-ignore-identical-ids-and-refuses-a-judged-document-its-corpus-lacks-and-a-layout-reads-its-parts.md)), which refuses a judged document that its corpus lacks, checks each grade against the scale, and gives a `LoadedCollection`:
   - `collection`, the `TestCollection`: `corpus`, a `Corpus` of `@capricious/collections` (id → `{ title, text }`: `size` and `has` read an index in memory, `await corpus.get(id)` reads one document, and `for await` gives each document, [collections ADR 0007](../../../collections/docs/adr/0007-a-corpus-stays-on-disk-and-is-read-by-id-or-in-order.md)), `queries`, a `Map` (id → the layout's `Q`: the text, or a host's record that a `RowFormat` reads), `qrels`, a `Qrels` of `@zukhruf/evals/ranking`, and `ignoreIdenticalIds` as declared. `RetrievalEvaluator` and `DepthPool` take it. A system and `Runner` take its `Topics` (a `TestCollection` is `Topics` with its qrels): the run stage gives a system `new Topics(collection)`, the corpus, the queries and `ignoreIdenticalIds` with no qrels on them, so no system reads a grade.
   - `scale`, as declared, which `HoleFilling` puts each judge's grade on.
   - `snapshot`, the snapshot of the file system, which names the bytes of all its files ([fs ADR 0015](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/fs/docs/adr/0015-a-snapshot-names-the-bytes-of-a-whole-file-system.md)): `h1:` and the base64 of Go's `dirhash.Hash1` over every file under the folder, your own folder or the folder of a Hub commit that `hf download` printed. A copy of the folder at another path has the same snapshot, and one changed byte of any file changes it.

   A judgments file does not hold the snapshot (#8181): a grade holds for the collection as long as the judge sends its pair, with the same model, sampling and settings, as the request the grade keeps ([Fill the holes](../../../assessor/docs/recipes/fill-the-holes.md)). The runner keys each stage of a split by the snapshot and the `toJSON()` of the split's layout (`loader.layout(split)`), so a layout that reads other files for the split makes its stages stale, and by the `columns()` of that layout when they are not the default ones. A stage that renders a judge's prompt is also keyed by the `toJSON()` and the `columns()` of `loader.judgeLayout(split)`, when the collection declares one. The runner takes the snapshot from `loader.snapshot()`, one for every split, which returns the snapshot that `load(split)` gives and parses no file (`CollectionLoader#snapshot` in `packages/declarations/src/collection-loader.ts`), so a plan of the stages reads no corpus. A system gets the snapshot as its third argument, so one that keeps its index between runs keeps one for each snapshot.

## The program

```ts
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { DirFileSystem } from '@zukhruf/fs';

import { CollectionLoader, HumanGrades } from '@capricious/cli/collection';
import { BeirLayout } from '@capricious/collections';

// BEIR SciFact on the Hugging Face Hub, at the commit that MTEB 2.26.28 pins.
const { stdout } = await promisify(execFile)('hf', [
  'download',
  'mteb/scifact',
  '--repo-type',
  'dataset',
  '--revision',
  'd56462d0e63a25450459c4f213e49ffdb866f7f9',
  '--format',
  'quiet',
]);
const { snapshot, collection: scifact } = await new CollectionLoader(
  new DirFileSystem(stdout.trim()),
  (split) => new BeirLayout({ split }),
  new HumanGrades({ relevance: 'binary', relevanceLevel: 2 }),
  { ignoreIdenticalIds: false, splits: ['test'] },
).load('test');

let judgments = 0;
for (const query of scifact.qrels.queries)
  judgments += scifact.qrels.case(query).expected.size;
console.log(snapshot);
console.log(
  `${scifact.corpus.size} documents, ${scifact.queries.size} queries, ${judgments} judgments`,
);

// The first two queries, and the documents that their qrels judge.
for (const query of scifact.qrels.queries.values().take(2)) {
  console.log(`\nquery ${query}: ${scifact.queries.get(query)}`);
  for (const [document, grade] of scifact.qrels.case(query).expected)
    console.log(
      `  grade ${grade}, document ${document}: ${(await scifact.corpus.get(document))?.title}`,
    );
}
```

Run from the repository root:

```sh
node --conditions=@capricious/source load-a-test-collection.ts
```

Output (2026-12-13, a run in the retrieval-eval repo through `HfFileSystem`, before #9028 moved the program to `hf download`; the snapshot line is now the `h1:` hash of the folder, the other lines are the same):

```text
hf://datasets/mteb/scifact@d56462d0e63a25450459c4f213e49ffdb866f7f9
5183 documents, 300 queries, 339 judgments

query 1: 0-dimensional biomaterials show inductive properties.
  grade 1, document 31715818: New opportunities: the use of nanotechnologies to manipulate and track stem cells.

query 3: 1,000 genomes project enables mapping of genetic sequence variation consisting of rare variants with larger penetrance effects than common variants.
  grade 1, document 14717500: Rare Variants Create Synthetic Genome-Wide Associations
```

## Your own collection

A folder whose qrels a judge wrote as `qrels.json`:

```ts
const { collection } = await new CollectionLoader(
  new DirFileSystem('collections/my-collection'),
  () => new JsonQrelsLayout(),
  new HumanGrades({ relevance: 'graded' }),
  { ignoreIdenticalIds: false, splits: ['test'] },
).load('test');
```

## A collection that no one graded yet

A folder with the corpus and the queries and no qrels file, pooled first and then judged, as TREC pools its runs before its assessors judge ([Pool the runs to judge](../../../stages/docs/recipes/pool-the-runs-to-judge.md#pool-first-then-judge)). Declare it with the grades part `NoGrades` of `@capricious/cli/collection`: the same `CollectionLoader`, file system, layout of each split, and `{ ignoreIdenticalIds, splits }` with its optional `judgeLayout`, but no scale, since no person gave a grade for a judge's grade to be put beside; the judge's grades stay as given.

```ts
import { fileURLToPath } from 'node:url';

import { DirFileSystem } from '@zukhruf/fs';

import { CollectionLoader, NoGrades } from '@capricious/cli/collection';
import { JsonQrelsLayout } from '@capricious/collections';

// collections/evidence.ts of a root: questions and passages, no grades yet.
export default new CollectionLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  () => new JsonQrelsLayout(),
  new NoGrades(),
  { ignoreIdenticalIds: false, splits: ['test'] },
);
```

`load(split)` reads the parts with `layout(split).readTopics(fileSystem)`, which reads the corpus and every query in the order of its file and opens no qrels file, and gives a `LoadedTopics`: `topics`, the `Topics` of `@capricious/collections` (`corpus`, `queries` and `ignoreIdenticalIds`), and `snapshot`, as above. A missing corpus or queries file, or a text the layout refuses, is the same `TestCollectionError` as of `HumanGrades`, such as `corpus.jsonl is missing`.

The two grades parts are two declarations, not one loader that guesses: a collection of `HumanGrades` whose folder lacks its qrels file is still refused with `qrels.json is missing`, so a judged collection whose qrels file went missing never reads as one that no one graded, which would make its judge grade every pair again and pay for each ([collections ADR 0004](../../../collections/docs/adr/0004-topics-are-the-corpus-and-the-queries-with-no-grades-yet-and-a-depth-pool-pools-from-them-as-trectools-does.md)). An evaluation's `collection` holds either, and each stage asks its grades part what follows from it, such as whether an agreement stage exists ([ADR 0012](../../../../docs/adr/0012-a-collection-loader-composes-its-file-system-its-layout-and-its-grades.md)). The evaluation's loader tells the two parts apart by their `name`, not by class, since a declared file can resolve another copy of `@capricious/cli`.

## A collection whose queries are records

A query is the `text` of its row of `queries.jsonl` unless the layout takes a `RowFormat` of `@capricious/collections`, which reads each row into a record of yours and writes it back (`parse` and `stringify`, and `fields`, the parquet schema of each field it writes, which `MtebLayout` writes with; [collections ADR 0005](../../../collections/docs/adr/0005-a-query-is-a-string-or-a-hosts-record-and-a-query-format-reads-and-writes-its-row.md)). `MtebLayout`, `BeirLayout` and `JsonQrelsLayout` take it as `queries`, and the loader is a `CollectionLoader<YourRecord>`, whose `collection` (of `HumanGrades`) or `topics` (of `NoGrades`) hold each record by its query id. A record that is a `QueryBundle` of `@zukhruf/retrieval` reaches each system's retriever unchanged, and the judge reads its `query`, or the query of the collection's `judgeLayout` when it declares one ([ADR 0005](../../../../docs/adr/0005-a-system-gets-each-query-of-its-collection-as-the-layout-read-it.md)):

```ts
import { fileURLToPath } from 'node:url';

import { DirFileSystem } from '@zukhruf/fs';
import type { QueryBundle } from '@zukhruf/retrieval';
import { z } from 'zod';

import { CollectionLoader, NoGrades } from '@capricious/cli/collection';
import { JsonQrelsLayout, type RowFormat } from '@capricious/collections';

// queries.jsonl: {"_id":"q1","text":"What dose of apixaban…","keywords":["apixaban","dose"]}
const evidenceQuery: RowFormat<QueryBundle> = {
  parse: ({ text, keywords }) => ({
    query: z.string().parse(text),
    keywords: z.tuple([z.string()], z.string()).parse(keywords),
  }),
  stringify: ({ query, keywords }) => ({ text: query, keywords }),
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

export default new CollectionLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  () => new JsonQrelsLayout({ queries: evidenceQuery }),
  new NoGrades(),
  { ignoreIdenticalIds: false, splits: ['test'] },
);
```

A row that `parse` refuses is a `TestCollectionError` that names its line, as a text that the layout refuses is.

## Write a qrels JSON file

A later stage that makes qrels (a pool, filled qrels) writes them in the shape that `JsonQrelsLayout` reads, so ranx reads them too: `new JsonQrels().stringify(qrels)` of `@zukhruf/evals/ranking` gives the file's text, the JSON map query → document → grade, 2-space indent and a final newline, and `new JsonQrels().parse(text)` reads it back.

```ts
await mkdir(dirname(path), { recursive: true });
await writeFile(path, new JsonQrels().stringify(qrels));

const read = new JsonQrels().parse(await readFile(path, 'utf8'));
```

## When the parts do not agree

`load(split)` of either loader throws one `TestCollectionError` of `@capricious/cli/collection`, whose message names the root of the file system. A file of the layout that the file system lacks is a problem: the layout stops at the first one, a `FileNotFoundError` of `@zukhruf/fs`, which is the error's `cause`. A text that the layout refuses is one problem, its first, with the refusal as the error's `cause`, a `RefusedCollectionError` of `@capricious/collections` or a `RefusedDataError` of `@zukhruf/evals` ([the list](../../../collections/README.md#errors)): an id twice in one file, an id that is the empty string, a row without a field of BEIR's shape, a line that is not JSON, a grade that is not a whole number from -9007199254740991 to 9007199254740991, a query of the qrels that the queries lack. The refusal of a row of the corpus or the queries names its file and its line, such as `corpus.jsonl: line 2: text is a string, not 7`; that of a grade in `qrels.json` names the file, the document and the query. Then `TestCollection` refuses parts that disagree, at its first disagreement, with an `UnmatchedQrelsError` that is the error's `cause`: a judged document that the corpus lacks. `problems` lists that refusal and every grade off the scale, so one round of fixes finds each grade. A layout of your own throws a class of its own for data that it refuses, which `brandOperational` of `@zukhruf/errors` marks as one that a person can fix ([an example](../../../collections/README.md#errors)). The loader takes each error of a read that has this mark as a problem. Any other error passes as it is, such as a `TypeError` of a mistake in its code or of a fetch that failed, and the bin prints its stack. One exception: whatever the `parse` of a `RowFormat` throws refuses its row, a mistake in its code too; the thrown error is the `cause` of the `RefusedRowError`.

A folder whose qrels judge `d9` and `d8`, which its corpus lacks, and give the grades -2 and -1 on a graded scale has these `problems` (a run of `load()` on it, 2026-12-27):

```text
[
  'the qrels of the test collection judge the document "d9" for the query "q1", which its corpus lacks',
  'the grade of "d1" for query "q1" is 0 or more in a graded collection, not -2',
  'the grade of "d2" for query "q2" is 0 or more in a graded collection, not -1'
]
```

| Problem                                                                                               | When                                                 |
| ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `corpus.jsonl is missing`                                                                             | a file of the layout is not in the file system       |
| `the qrels of the test collection judge the document "d9" for the query "q1", which its corpus lacks` | the qrels judge a document that no system can return |
| `the grade of "d1" for query "q1" is 0 or 1 in a binary collection, not 2`                            | a human grade outside the declared scale             |

A row with more fields than BEIR's, such as `metadata`, loads; the extra fields are not kept.

## Why these parts

- **No own downloader.** `hf download` of huggingface_hub, Hugging Face's own CLI, pins a revision, caches each file and locks it while it downloads (`@zukhruf/fs` ADR 0018). promptfoo has a Hugging Face loader, but 0.127.0 does not export it, and it gives one test for each row of one config, so it cannot join the qrels to their queries or hold a corpus.
- **No own parsers, no own file names and no own collection rules.** The layouts of `@capricious/collections` name BEIR's files and parse them as BEIR's `GenericDataLoader` does, and its `TestCollection` holds `ignoreIdenticalIds` and refuses a judged document that the corpus lacks. The loader adds what is this repository's own: the grade scale, which is the judge's, and the snapshot.
- **One loaded value, no copied fields.** `LoadedCollection` holds the `TestCollection` beside the snapshot and the scale, not a copy of its fields, so the parts and `ignoreIdenticalIds` that a system scores with are the ones `TestCollection` checked.
- **File system and layout are separate.** A BEIR download can sit in a local folder, and your own collection can sit on the Hub, so each file system works with each layout.
