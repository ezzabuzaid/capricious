# Recipe: Declare an evaluation in folders

**Use case.** You want to score retrieval systems on a test collection, and compare them. You do not write a script for each stage. You write down what exists: the collection, the systems, the judge when one grades the pool, the evaluation and the comparisons, one file for each; a file can also hold an object of systems. The `capricious` bin finds the files, checks them, and derives the stages and their files ([ADR 0002](../adr/0002-a-declared-evaluation-is-evaluations-and-comparisons-run-by-a-runner-that-only-orders-public-pieces.md)). This recipe uses SciFact's root as the example: `apps/scifact`, this repo's example root.

**What you need.** The `@capricious/cli` package for the types, the collection's `CollectionLoader` and the bin, `@capricious/collections` for the collection's layout, `@capricious/assessor` for the judge's prompt, `@zukhruf/evals` for the measures, and a `Retriever` of `@zukhruf/retrieval` for each system. The judge needs a provider's batch API, such as `OpenRouterBatch` of `@zukhruf/batch/openrouter` with `@openrouter/ai-sdk-provider` beside it, which SciFact uses, or `anthropic.experimental_batch()` of `@ai-sdk/anthropic`; or any provider of the AI SDK, for [one call for each request](#a-judge-that-sends-one-call-for-each-request). The bin runs from `packages/cli/dist`, so build it first with `npx nx run cli:build`.

## The steps

1. Make a root folder. It holds the lock, `capricious.lock.json`, and an optional `capricious.config.ts`.
2. In the srcDir, write the collection file in `collections/`.
3. Write the systems in `systems/`: a file for each one, or a file that exports an object of them.
4. Write the judge file in `judges/`, when the collection's qrels have holes for a judge to grade. A collection whose qrels are complete needs none.
5. Write the evaluation file in `evaluations/`. It imports the collection, the systems and the judge, if it has one.
6. Write one file for each comparison in `comparisons/`. Each one imports its evaluation.
7. To confirm a change on a held-out split, write a file in `decisions/` ([Confirm a decision](./confirm-a-decision.md)).
8. To test the judge against a pass mark, write a file in `checks/` ([Check a judge against a pass mark](./check-a-judge-against-a-pass-mark.md)).
9. Run `npx capricious list --root <root>`. It loads and checks every evaluation, comparison, decision and check.

## The program

The program is SciFact's root. These are its files as they were in the retrieval-eval repo on 2026-12-13, with each import of the framework under the package names of this repo; since 2026-12-14 they are in this repo's `apps/scifact`.

### The config

The root's `capricious.config.ts` default-exports a `Config` (`packages/declarations/src/config.ts`). `srcDir` holds the declared folders of the steps above, and its default is `./src`. `outDir` holds the outputs, and its default is `./output`. Each one is absolute or relative to the root. The loader refuses an `outDir` outside the root, because the lock records each output by its path under the root (`loadConfig`, `packages/declarations/src/config.ts`). A root that does not list the file gets the two defaults. When the root lists it and Node does not find it, as for a symbolic link whose target is gone, every command that reads the root stops with exit code 1 and names the file with `cannot be opened`, as for a declaration file ([below](#what-the-loaders-refuse)). When the root or the srcDir does not exist or is a file, every command that reads the root stops with exit code 1 and one line, `There is no folder <folder>: make it, or correct the path`. A command that lists a declared folder stops with the same line when that folder is a file or a symbolic link whose target is gone; the srcDir need not have each folder. A root whose srcDir exists and declares nothing is legal: `list` prints nothing and exits 0. When you have no permission to list a folder that the loaders list, the command stops with exit code 1 and prints Node's `EACCES` error, which names the folder, with its stack. SciFact writes the two defaults:

```ts title="apps/scifact/capricious.config.ts"
import type { Config } from '@capricious/cli';

export default {
  srcDir: './src',
  outDir: './output',
} satisfies Config;
```

### The collection

A collection file default-exports a `CollectionLoader`: the file system, the collection layout of each split, its grades (`new HumanGrades(scale)` with the grade scale of its qrels, [GLOSSARY.md](../../GLOSSARY.md), or `new NoGrades()`), whether its queries are documents of its corpus and its splits. SciFact reads the test split of `mteb/scifact`'s Hugging Face dataset card at one commit, from the folder that `hf download` of Python's huggingface_hub prints (`@zukhruf/fs` ADR 0018). Its qrels are binary at relevance level 2, and its queries are not documents of its corpus:

```ts title="apps/scifact/src/collections/scifact.ts"
import { DirFileSystem } from '@zukhruf/fs';
import { Command, ExitError } from '@zukhruf/process';

import { CollectionLoader, HumanGrades } from '@capricious/cli/collection';
import { MtebLayout } from '@capricious/collections';

// mteb/scifact at one commit, every file of it, in the cache of Python's
// huggingface_hub: hf download prints the folder of the commit there (fs ADR
// 0018 of @zukhruf/fs). The whole commit, so the folder and its snapshot are
// the same on every machine.
const download = await new Command(
  'hf',
  [
    'download',
    'mteb/scifact',
    '--repo-type',
    'dataset',
    '--revision',
    'd56462d0e63a25450459c4f213e49ffdb866f7f9',
    '--format',
    'quiet',
  ],
  { env: process.env, clock: globalThis },
).run();
if (download.exitCode !== 0) throw new ExitError('hf download', download);

// People graded only the pairs they found relevant, as 1. A judge's 2 or more
// counts as that 1: TREC DL's relevance level for UMBRELA's 0 to 3.
export default new CollectionLoader(
  new DirFileSystem(download.stdout.trim()),
  (split) => new MtebLayout({ split }),
  new HumanGrades({ relevance: 'binary', relevanceLevel: 2 }),
  { ignoreIdenticalIds: false, splits: ['test'] },
);
```

A collection declares its splits, each of which is run, judged and scored apart ([ADR 0006](../adr/0006-a-collection-declares-its-splits.md)): a dataset with a dev and a test split is one file, `(split) => new MtebLayout({ subset, split })` with `splits: ['dev', 'test']`, not a file per split.

A collection that no one graded yet, with a corpus and queries and no qrels file, default-exports a `CollectionLoader` whose grades are `new NoGrades()`: it reads no qrels file and gives no grade scale. Its runs are pooled first and judged, and the judge's grades are its only grades ([Load a test collection](../../packages/cli/docs/recipes/load-a-test-collection.md#a-collection-that-no-one-graded-yet)).

The file systems and the layouts are in [Load a test collection](../../packages/cli/docs/recipes/load-a-test-collection.md). Import the layouts, the query formats, `Topics`, `TestCollection` and `DepthPool` from `@capricious/collections`, not from `@zukhruf/evals/ranking`. The classes tell each other by `instanceof`, so a layout or a `DepthPool` of `@capricious/collections` takes a `TestCollection` of `@zukhruf/evals/ranking` as one with no grades, with no error ([Move from `@zukhruf/evals/ranking`](../../packages/collections/README.md#move-from-zukhrufevalsranking)).

### A system

A system file exports a `System` (`packages/declarations/src/declarations.ts`), as its default export if it holds one:

```ts
export type System<Q extends QueryType = string> = (
  collection: Topics<Q>,
  scope: AsyncDisposableStack,
  snapshot: string,
  signal: AbortSignal,
) => Promise<Retriever<Q>>;
```

`Q` is the collection's query: a string, as SciFact's, or a record that the collection's layout reads with a `RowFormat` of `@capricious/collections` ([A collection whose queries are records](../../packages/cli/docs/recipes/load-a-test-collection.md#a-collection-whose-queries-are-records)). The retriever gets each query as the layout read it, so a record that is a `QueryBundle` of `@zukhruf/retrieval` (`query`, `keywords`, `customEmbeddings`) reaches it whole: a keyword retriever matches its `keywords`, and the judge's `{query}` is its `query`, or that of the collection's [`judgeLayout`](#a-text-that-only-the-judge-reads) ([ADR 0005](../adr/0005-a-system-gets-each-query-of-its-collection-as-the-layout-read-it.md)). Such an evaluation writes `satisfies Evaluation<ItsRecord>`.

The function gets the topics of the loaded collection, a `Topics` of `@capricious/collections` (its corpus, its queries and `ignoreIdenticalIds`, with no qrels on them, of a graded collection too, so a system never reads a grade), and gives a ready `Retriever`. Its answer is a list of passages, best first; the run file keeps that order, tied documents too, and scores each document by its place, so a scored answer fits and its scores are not read. The snapshot names the collection's files, so a system that keeps its index between runs, as agent-backlog's systems do, keeps one for each snapshot; SciFact's systems leave it out. It indexes the corpus itself. It puts what it holds, such as an index, on `scope`. The run stage disposes the scope after the run (`InThread` of `@capricious/run`, `packages/run/src/in-thread.ts`); with `--workers` above 1, `OnWorkers` runs the system on each worker, which builds it on its own scope and disposes it before it exits (`serve`, `packages/run/src/serve.ts`). Give `signal` to what the build waits for, such as a `fetch`: it aborts when the run is aborted, and the run does not wait for the build after that ([ADR 0004](../adr/0004-a-run-answers-its-queries-on-worker-threads-each-with-its-own-system.md)). The evaluation never sees how a system indexes. A system over a search API or over an index that already exists does not read the corpus. It only gives a retriever. The retriever lists in `unavailable` the classes of the errors that mean that its source did not answer, so a query that ends in one is asked again; `[]` says that it has none, and a system with no list is refused when it is built ([ADR 0008](../adr/0008-a-run-asks-a-query-again-after-a-transient-failure.md)).

```ts title="apps/scifact/src/systems/sqlite-bm25.ts"
import { OrMatch, SqliteBM25Retriever } from '@zukhruf/retrieval/sqlite';

import type { Topics } from '@capricious/collections';

import { Fts5Indexer } from '../indexing/fts5-indexer.ts';

export default async function sqliteBm25(
  collection: Topics,
  scope: AsyncDisposableStack,
) {
  const index = scope.use(
    await new Fts5Indexer({ tokenize: 'porter unicode61' }).index(collection),
  );
  return new SqliteBM25Retriever({ matching: new OrMatch(index.keywordIndex) });
}
```

`apps/scifact/src/systems/sqlite-bm25-unicode61.ts` is the same file with `tokenize: 'unicode61'`. `Fts5Indexer` is in `src/indexing/`, a folder that the bin does not read: a declared file can import any module.

**A system returns passages whose source is a document id of the collection's corpus.** A run file ranks documents, so each passage's `source` becomes a line of the run file: the first passage of each source in the answer gives its document its place, the document in place i of n scores n - i, and later passages of that source are dropped (MaxP, Dai and Callan, SIGIR 2019). `Runner` fails a query when its answer holds a source that the corpus does not hold (`reduce` in `packages/run/src/runner.ts`). The reason of the failed query reads:

```text
<n> of <m> passages come from documents the corpus does not hold, the first "<source>": a run ranks documents of the corpus, so give each passage the id of its document as its source
```

So a system that indexes chunks gives each chunk the id of its document as its source, and the runner keeps each document once, by its best chunk. SciFact's `Fts5Indexer` indexes each document as one passage whose id and source are the document's id, so each document of a run is one passage. When the collection sets `ignoreIdenticalIds`, `Runner` gives each `retrieve` a `filter` that leaves out the query's own document, and fails a query whose answer still holds it: a system that asks other retrievers gives them the call's options, `filter` included ([ADR 0016](../adr/0016-a-run-leaves-the-querys-own-document-out-at-retrieval.md)). A system with a filter of its own joins it with the filter it is given, when it is given one, under `AND`, `{ operator: 'AND', conditions: [own, options.filter] }`, and lets neither replace the other: `{ filter: own, ...options }` loses the system's own filter, and no query fails for it. A run with a failed query writes no run file. The failures of all queries are in one `RunError`, or in one `OwnDocumentError` when an answer holds the query's own document ([Run several systems](../../packages/run/docs/recipes/run-several-systems.md)).

### The judge

A judge file default-exports a `Judge` (`packages/assessor/src/judging/judge.ts`, re-exported by `@capricious/cli`): the prompt, a `RubricJudge` of `@capricious/assessor` (UMBRELA's is `new UmbrelaJudge()`; a rubric of your own is `new RubricJudge({ template, grades })`, [Judge with your own rubric](../../packages/assessor/docs/recipes/judge-the-pool.md#judge-with-your-own-rubric)), how its requests are sent (`sending` of `@zukhruf/batch`: through a batch API, `new WaitForEnd(route)` or `new Failover([route, route, ...], new NoNewCompletedFor(ms))`, each `Route` a provider's batch API with its model, its options and an optional token counter; or [one call for each request](#a-judge-that-sends-one-call-for-each-request), `new LocalBatch({ provider, model, concurrency })`), its sampling and the most output tokens of one reply. The judge grades the holes of the pool. The name of its file names the judge, as the name of a collection's file names the collection: the judge's grades of a collection go to `judgments/<collection>/<split>/<judge>/`, so SciFact's are in `apps/scifact/output/judgments/scifact/test/umbrela-deepseek/`. So the judge's file is in `judges/`, and an evaluation that writes its judge inline does not load:

```ts title="apps/scifact/src/judges/umbrela-deepseek.ts"
import { Failover, NoNewCompletedFor, Route } from '@zukhruf/batch';
import { OpenRouterBatch } from '@zukhruf/batch/openrouter';

import { UmbrelaJudge } from '@capricious/assessor';
import type { Judge } from '@capricious/cli';

// The one model on each provider that OpenRouter's batch API is pinned to.
function route(provider: string): Route {
  return new Route({
    api: new OpenRouterBatch({ provider: { only: [provider] } }),
    model: 'deepseek/deepseek-v4.1-flash-1017:batch',
  });
}

export default {
  prompt: new UmbrelaJudge(),
  // Ambient (0.045/0.25 per 1M tokens) first, then Sail Research
  // (0.05/0.15), both fp4. Together, the cheapest, failed every batch on
  // 2026-12-12 (#7991). Morph (fp8) stalled a batch for 21.5 h on 2026-12-16/17
  // (#9062) and then dropped batch mode for this model (a start answered 404
  // "no eligible :batch endpoint", 2026-12-17). A batch whose completed count
  // does not rise for 60 minutes sends its pairs with no answer yet to the
  // next route: our slowest healthy batch kept completing requests for 333
  // minutes, never an hour with no new one, so a stall is no new completed
  // request, not a slow batch.
  sending: new Failover(
    [route('ambient'), route('sail-research')],
    new NoNewCompletedFor(60 * 60_000),
  ),
  // UMBRELA's temperature. Ambient and Sail Research take temperature and seed
  // for this model (OpenRouter's endpoints list, 2026-12-17); UMBRELA sends no
  // seed.
  sampling: { kind: 'temperature', temperature: 0 },
  // The reply is { "rationale": "…", "score": n } after its reasoning: in the
  // 277-pair judge check of 2026-12-12 the reasoning took 203 tokens at the
  // median and 652 at the 95th percentile, and 6 requests spent all of a
  // 1,024-token limit on it (finish_reason length) and gave no score.
  maxOutputTokens: 4096,
} satisfies Judge;
```

- `sampling` is required: `{ kind: 'temperature', temperature, seed? }` for a model that takes a temperature, which the batch sends with each request (UMBRELA sends 0; a seed only where the provider takes one), or `{ kind: 'fixed' }` for a model that refuses a temperature, such as `claude-haiku-5-5` (`apps/scifact/src/judges/umbrela-haiku.ts`), for which nothing is sent. Each grade's request holds it, so a change of it makes every judged pair a hole again ([assessor ADR 0003](../../packages/assessor/docs/adr/0003-a-judge-declares-its-sampling-and-each-grade-keeps-its-rationale.md)). Each grade also keeps the judge's rationale, which the reply writes before its score.
- `maxOutputTokens` caps each reply, its reasoning included. Without it, the AI SDK asks for the model's maximum output, and the high bound of the estimate assumes that maximum for each pair.
- A `counter`, of a route or of a `LocalBatch`, is optional. It counts each request through the provider's own count endpoint, which is free, so `plan` can show what a judge stage would pay before it is paid. `@zukhruf/batch` gives `AnthropicTokenCounter` from `@zukhruf/batch/anthropic` ([its ADR 0010](https://github.com/JanuaryLabs/zukhruf/tree/main/packages/batch/docs/adr/0010-a-batch-estimates-a-send-from-the-providers-own-token-count-and-its-price.md)). Built with no `apiKey`, it reads `ANTHROPIC_API_KEY` when it counts, as the AI SDK's `anthropic` provider does, so the judge file reads no environment variable; the bin loads `--env-file` before it runs a stage. A send may fail over to any route, so only a judge whose every route, or whose `LocalBatch`, has a counter has an estimate; any other has a `plan` line that says the cost is unknown. SciFact's routes have none: OpenRouter has no count endpoint.

### A judge that sends one call for each request

A batch API costs about half as much, and not every model has one: a `:batch` endpoint can want your own provider key, and a login with a plan has no batch API at all. Such a judge declares a `LocalBatch`, with any provider of the AI SDK:

```ts
import { anthropic } from '@ai-sdk/anthropic';
import { LocalBatch } from '@zukhruf/batch';

import { UmbrelaJudge } from '@capricious/assessor';
import type { Judge } from '@capricious/cli';

export default {
  prompt: new UmbrelaJudge(),
  sending: new LocalBatch({
    provider: anthropic,
    model: 'claude-haiku-5-5',
    providerOptions: { anthropic: { effort: 'low' } },
    concurrency: 8,
  }),
  sampling: { kind: 'fixed' },
  maxOutputTokens: 4096,
} satisfies Judge;
```

- `concurrency` is the most calls at once. It has no default, as the limit is your account's. The stages of a root run one at a time, so it is the limit of the whole command.
- A provider keeps no copy of these answers, so the journal of the judge stage is the only one ([A judge that stops](./run-a-declared-evaluation.md#a-judge-that-stops)). The next `judge` sends the pairs that have no reply there.
- A judge that moves from a batch API to one call for each request keeps its grades, as long as its model, its provider options, its sampling and its `maxOutputTokens` stay the same.
- @zukhruf/batch finds the price by the provider's own name, and refuses a model with no price before the first call.

### A text that only the judge reads

A document can say what the judge should decide alone. A ticket that someone closed as a duplicate names its twin, and the judge that reads the note grades the note. The systems search the ticket as it stands, and the judge should read it as it was filed. Give the collection a `judgeLayout`, any layout of `@capricious/collections` over the same file system, as a TREC topic has a title that systems search and a narrative that assessors read:

```ts
import { DirFileSystem } from '@zukhruf/fs';

import { CollectionLoader, NoGrades } from '@capricious/cli/collection';
import { MtebLayout, TextDocument, TextQuery } from '@capricious/collections';

export default new CollectionLoader(
  new DirFileSystem('/data/tickets'),
  (split) => new MtebLayout({ subset: 'duplicate', split }),
  new NoGrades(),
  {
    ignoreIdenticalIds: true,
    splits: ['dev', 'test'],
    judgeLayout: (split) =>
      new MtebLayout({
        subset: 'duplicate',
        split,
        queries: new TextQuery({ text: 'filed' }),
        documents: new TextDocument({ text: 'filed' }),
      }),
  },
);
```

- The judge reads the column `filed` of the same rows: `queries` and `documents` name the field that is the text ([Give a judge another text of the same row](../../packages/collections/README.md#give-a-judge-another-text-of-the-same-row)). A layout of another subset with the default columns is an `MtebLayout<string>`: without `<string>`, TypeScript takes the query type from the option, `JudgedQuery`, and asks for a `RowFormat` in `queries`.
- Every prompt of the judge holds the texts of `judgeLayout`: those of `judge` and `judge-check`, and those that `score`, `confirm` and a check render to find the grades that hold. A system never gets them. With no `judgeLayout`, the judge reads what the systems read.
- `layout` alone says which queries and documents the collection has. So `judgeLayout` has to read each of them, under the same ids; what it reads beyond them is left out. One that lacks a text is refused by `plan` and by each command that reads the judge's grades, such as `judge`, `score`, `compare`, `confirm` and `repro`, before a system runs or a request is sent: `judgeLayout of the split dev reads no document "3887", which layout reads; a judge layout reads every query and document of its split (1 document, 0 queries missing)`.
- To add or edit it makes the runs of the collection stale once, as the collection's file is in their code. Each grade whose text changed is a hole again, and the judge is paid for it again.
- The `columns()` of a layout names the fields that it reads, so a change of the column is in the definition of each stage that renders a prompt. A layout of your own names them itself ([ADR 0021](../adr/0021-a-collection-declares-the-layout-that-only-its-judge-reads.md)).

### The evaluation

An evaluation file default-exports an `Evaluation` (`packages/declarations/src/declarations.ts`), one of two kinds. A judged evaluation declares the collection, the systems by name, the run depth, the pool depth, the judge, an optional budget and the measures. An evaluation with no judge declares neither a pool nor a judge ([below](#an-evaluation-with-no-judge)). Both kinds can declare `slices` ([below](#a-part-of-the-collection-scored-apart)). It imports each piece, so each reference has a type, and "go to definition" works:

```ts title="apps/scifact/src/evaluations/scifact-bm25.ts"
import {
  NormalizedDcg,
  RankedRecall,
  ReciprocalRank,
  Unjudged,
} from '@zukhruf/evals/ranking';

import type { Evaluation } from '@capricious/cli';

import scifact from '../collections/scifact.ts';
import umbrela from '../judges/umbrela-deepseek.ts';
import unicode61 from '../systems/sqlite-bm25-unicode61.ts';
import porter from '../systems/sqlite-bm25.ts';

export default {
  collection: scifact,
  systems: { 'sqlite-bm25': porter, 'sqlite-bm25-unicode61': unicode61 },
  depth: 100,
  pool: { depth: 10 },
  judge: umbrela,
  measures: [
    new NormalizedDcg({ k: 10 }),
    new ReciprocalRank(),
    new RankedRecall({ k: 100 }),
    new Unjudged({ k: 10 }),
  ],
} satisfies Evaluation;
```

- The key of a system is its name. It names the run file and the TREC run (the `systems` of `ScoredSystems`, `packages/declarations/src/declarations.ts`). A renamed system file renames nothing.
- `depth` is one number for all systems of the evaluation: how many passages the run asks each system for, for each query. It also sets the window of a fusion that has none of its own ([below](#the-depth-and-the-window-of-a-fusion)). `pool.depth` is how many documents of each run go into the pool. Every evaluation of one collection and one judge shares one pool, at the deepest `pool.depth` among them.
- `judge` names one judge, whose file in `judges/` says how it grades; the evaluation says which judge's grades its scores read. To compare two judges, declare two evaluations of the same collection and systems, each with its judge: they share the runs, and each has its own judge stage, grades and scores.
- Each measure names itself, as ir_measures prints it, from its options: `nDCG@10`, `RR`, `R@100` and `Unjudged@10` here (`Measure` of `@zukhruf/evals/ranking`, its ranking ADR 0020). That name keys its lines in the scores file and names it in the comparisons and the decisions. A measure of your own implements `Measure<'OffTopic@10'>`, a name with no white space.
- `budget` is optional: the most, in US dollars, that one send of `judge` or `judge-check` may cost at the high bound of its estimate. Only a judge whose every route, or whose `LocalBatch`, has a `counter` takes one (`CountedJudge`), because the cost of an uncounted send is not known before it is paid; the type and the loader both refuse a budget beside any other judge. Write the judge with `satisfies Judge`: an annotation, `const judge: Judge`, loses the type of its counter, and the budget beside it does not compile. Before each send, the judge stage counts the pairs, and refuses a batch whose high bound is above the budget, in one line, with nothing sent. A judge stage pools every evaluation of its split and judge, so it keeps the lowest budget that one of them declares. SciFact declares none, since its judge's routes have no counter.

### The depth and the window of a fusion

`Runner` gives the evaluation's `depth` to each `retrieve` as its `topK` (`answer` in `packages/run/src/runner.ts`). A `FusionRetriever` of `@zukhruf/retrieval` with no `rankWindowSize` asks each of its retrievers for the `topK` of the call, so the depth is also its window: how many passages of each list it fuses. A product that asks the same fusion for 10 fuses 10 of each, and can show another top 10: a passage at place 15 of both lists is not in the product's answer, and can be the first of a run at depth 100.

To score the system that the product runs, keep the product's window in the system file, in one of two ways:

- **Pin the `topK`.** The system asks its fusion for the `topK` that the product asks for, whatever depth the run asks. Its run then holds at most that many documents for each query, so a measure with a deeper cutoff, such as `R@100`, reads no more than those.
- **Set `rankWindowSize` on the fusion**, when the product sets it. The fusion then fuses the same lists at each depth up to that size. A `rankWindowSize` below the depth throws a `RangeError`, and the run fails: pin the `topK` too.

A system of SciFact's root that fuses two BM25 retrievers, one for each tokenizer, as a product that shows 10 would pin the `topK` so (SciFact does not declare it):

```ts title="src/systems/bm25-fusion.ts"
import { FusionRetriever } from '@zukhruf/retrieval';
import { OrMatch, SqliteBM25Retriever } from '@zukhruf/retrieval/sqlite';

import type { Topics } from '@capricious/collections';

import { Fts5Indexer } from '../indexing/fts5-indexer.ts';

export default async function bm25Fusion(
  collection: Topics,
  scope: AsyncDisposableStack,
) {
  const porter = scope.use(
    await new Fts5Indexer({ tokenize: 'porter unicode61' }).index(collection),
  );
  const unicode61 = scope.use(
    await new Fts5Indexer({ tokenize: 'unicode61' }).index(collection),
  );
  const fusion = new FusionRetriever({
    retrievers: {
      porter: {
        retriever: new SqliteBM25Retriever({
          matching: new OrMatch(porter.keywordIndex),
        }),
      },
      unicode61: {
        retriever: new SqliteBM25Retriever({
          matching: new OrMatch(unicode61.keywordIndex),
        }),
      },
    },
  });
  return {
    unavailable: fusion.unavailable,
    retrieve: (
      query: string,
      options?: Parameters<typeof fusion.retrieve>[1],
    ) => fusion.retrieve(query, { ...options, topK: 10 }),
  };
}
```

### A part of the collection, scored apart

The rows of a dataset can hold a fact beside the text, such as whether the text of a ticket is known to be the text on the day it was filed. `slices` scores the pairs whose two rows have the named values, beside the whole split. Each slice is a `PairSlice` of `@capricious/collections`:

```ts title="src/evaluations/tiny-eval.ts"
import { HitRate, NormalizedDcg } from '@zukhruf/evals/ranking';

import type { Evaluation } from '@capricious/cli';
import { PairSlice } from '@capricious/collections';

import tiny from '../collections/tiny.ts';
import judge from '../judges/judge.ts';
import first from '../systems/first.ts';
import second from '../systems/second.ts';

export default {
  collection: tiny,
  systems: { first, second },
  depth: 3,
  pool: { depth: 3 },
  judge,
  measures: [new NormalizedDcg({ k: 10 }), new HitRate({ k: 1 })],
  slices: [
    new PairSlice({
      name: 'proven',
      query: { proven: true },
      document: { proven: true },
    }),
  ],
} satisfies Evaluation;
```

`score` prints the whole split as before, then how much of it the slice holds, and its table (2026-12-27, the root of `packages/cli/src/testing/sliced-root.ts`):

```text
$ capricious score tiny-eval
run:tiny@dev/first: up to date
run:tiny@dev/second: up to date
score:tiny-eval@dev: running
┌─────────┬─────────┬───────────┐
│ (index) │ nDCG@10 │ Success@1 │
├─────────┼─────────┼───────────┤
│ first   │ 0.7627  │ 0.5       │
│ second  │ 0.6577  │ 0.5       │
└─────────┴─────────┴───────────┘
output/scores/tiny-eval/dev/first.txt: 2 measures
output/scores/tiny-eval/dev/second.txt: 2 measures
output/scores/tiny-eval/dev/unjudged/first.txt: Unjudged@3
output/scores/tiny-eval/dev/unjudged/second.txt: Unjudged@3
proven: 1 of 4 queries, 3 of 16 judged pairs, 1 relevant; 1 proven query has no relevant pair in it; a null leaves 1 query and 1 document unknown
proven: no two systems can be told apart at 0.05 on 1 query: a two-sided sign-flip test gives no p below 1
┌─────────┬─────────┬───────────┬────────────┐
│ (index) │ nDCG@10 │ Success@1 │ Unjudged@3 │
├─────────┼─────────┼───────────┼────────────┤
│ first   │ 0.6309  │ 0         │ 0          │
│ second  │ 1       │ 1         │ 0          │
└─────────┴─────────┴───────────┴────────────┘
output/scores/tiny-eval/dev/slices/proven
score:tiny-eval@dev: done
```

`compare` ends with the difference on the slice, `judge-check` with the judge's agreement by slice, and `confirm` with the slices of the record:

```text
proven: 1 of 4 queries, 3 of 16 judged pairs, 1 relevant; 1 proven query has no relevant pair in it; a null leaves 1 query and 1 document unknown
  second against first, no test: nDCG@10 difference 0.3691, Success@1 difference 1.0000
```

```text
proven: the judge agrees with people on 2 of 2 pairs in it and 1 of 3 outside it, and on 1 of 1 that a null leaves unknown
```

```text
  proven: 1 of 2 queries, 3 of 8 judged pairs, 1 relevant; a null leaves 1 document unknown
    nDCG@10: 0.6309 to 1.0000, difference 0.3691, no test
```

- A query whose row does not match leaves the mean, and a document whose row does not match leaves the qrels and every run before any measure ([Score a run on a slice of the pairs](../../packages/collections/README.md#score-a-run-on-a-slice-of-the-pairs)). So compare systems inside the slice, and never its level with that of the whole split.
- **A slice describes and decides nothing.** It has no p, no interval and no verdict, and it is no part of a decision's rule ([ADR 0022](../adr/0022-a-slice-of-a-collection-is-scored-beside-the-whole-and-decides-nothing.md)).
- A slice that is added, changed or removed asks the judge nothing and runs no system again, but for a system that no file of `systems/` exports, such as one that the evaluation's own file builds: its runs are keyed by the evaluation's file, so any edit of that file makes them stale and they run again. A file of `systems/` exports a system as its default export, by a name, or as a value of an object. Its columns are those of the rows that `layout` reads, not of `judgeLayout`.
- A null is "not known", so it is no match, and the counts say how many rows it leaves unknown.
- A slice with no relevant pair prints `<slice>: no score: <reason>`, where the reason counts the queries and the documents that match, and the command goes on. A column that the files lack, a value of another type, or a value that no row has fails the score stage after the whole split is written. A `confirm` then writes no record, so the split is not spent. Such a column, or a value that no row has, fails the agreement stage of `judge-check` too, after the agreement of every pair is written, and no slice is counted.

### An evaluation with no judge

A collection whose qrels are complete has nothing to grade: every document that its qrels leave out is not relevant, as in BEIR's and MTEB's retrieval tasks. Its evaluation declares neither `pool` nor `judge`, since the pool exists only to feed a judge, and no `budget` ([ADR 0011](../adr/0011-an-evaluation-of-complete-qrels-declares-no-judge.md)). It has no judge, judge-check or agreement stage; its score stage reads the collection's qrels as they are, as ir_measures and pytrec_eval score a run. The fruit root of [Confirm a decision](./confirm-a-decision.md) declares one:

```ts title="src/evaluations/fruit-eval.ts"
import { NormalizedDcg, ReciprocalRank } from '@zukhruf/evals/ranking';

import fruit from '../collections/fruit.ts';
import byId from '../systems/by-id.ts';
import exact from '../systems/exact.ts';
import reverse from '../systems/reverse.ts';

export default {
  collection: fruit,
  systems: { 'by-id': byId, exact, reverse },
  depth: 8,
  measures: [new NormalizedDcg({ k: 10 }), new ReciprocalRank()],
};
```

- The judge tells the two kinds apart: `satisfies Evaluation` refuses a `judge` with no `pool`, a `pool` with no `judge` and a `budget` with no judge, and so does the loader.
- Its collection is a `CollectionLoader` with `new HumanGrades(scale)`: a collection with `new NoGrades()` holds no grade, so an evaluation of one needs a pool and a judge.
- A hole counts as not relevant. The coverage of each run is `Unjudged@<depth>`, the share of the whole run that the qrels leave out, and the score stage warns when it is above 0, as it does of a judged evaluation; of sparse qrels, such as BEIR's, it is always above 0.
- `capricious judge <evaluation>` and `capricious judge-check <evaluation>` refuse it, in one line, `<evaluation> declares no judge`, with exit 1. Its comparisons and decisions run as those of a judged evaluation.

### A comparison

A comparison file default-exports a `Comparison` (`packages/declarations/src/declarations.ts`): the evaluation that it imports, the design and the paired test's resamples and seed. You write it before the scores exist ([GLOSSARY.md](../../GLOSSARY.md)). The design has one of two shapes:

- `many-to-one`: a baseline, its changes, a primary measure and secondary measures.
- `all-pairs`: the systems, at least two, and the measures.

The design decides the correction, so a comparison names no alpha and no correction (`Comparison`, `packages/declarations/src/declarations.ts`). SciFact compares the two tokenizers:

```ts title="apps/scifact/src/comparisons/porter-vs-unicode61.ts"
import type { Comparison } from '@capricious/cli';

import evaluation from '../evaluations/scifact-bm25.ts';

export default {
  evaluation,
  design: {
    kind: 'many-to-one',
    baseline: 'sqlite-bm25',
    changes: ['sqlite-bm25-unicode61'],
    primary: 'nDCG@10',
    secondaries: ['RR', 'R@100'],
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Comparison<typeof evaluation>;
```

A system in a design is a `SystemRef` (`packages/declarations/src/declarations.ts`): its name, or `{ system, at }`, its past version. A past version is the system's run file as the root's git holds it at the revision `at`, a commit sha or a tag, scored with today's judgments and measures. Its label is `<system>@<at>`. A comparison of a system with its last release names the release's tag:

```ts title="comparisons/sqlite-bm25-vs-v1.ts"
import type { Comparison } from '@capricious/cli';

import evaluation from '../evaluations/scifact-bm25.ts';

export default {
  evaluation,
  design: {
    kind: 'many-to-one',
    baseline: { system: 'sqlite-bm25', at: 'v1' },
    changes: ['sqlite-bm25'],
    primary: 'nDCG@10',
    secondaries: ['RR', 'R@100'],
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Comparison<typeof evaluation>;
```

A revision that moves with each commit, such as `HEAD` or a branch, is refused: `capricious diff <comparison> --at HEAD` compares each system with its run file at `HEAD`, outside the lock ([A comparison with the run file at HEAD](./compare-declared-evaluations.md#a-comparison-with-the-run-file-at-head)). Until 2026-12-16 SciFact declared `sqlite-bm25-vs-head.ts` and `sqlite-bm25-unicode61-vs-head.ts` at `HEAD` (#8777).

`satisfies Comparison<typeof evaluation>` narrows each system name to a key of the evaluation's `systems`, and each measure name to the name of one of its `measures` (`MeasureNameOf` in `declarations.ts`). So a misspelled name does not compile, nor a name that no measure gives itself, such as `MRR` for `RR` or `S@5` for `Success@5`, as long as every measure's name is a literal type: each measure of `@zukhruf/evals` types its name from its options, and a measure of your own implements `Measure<'OffTopic@10'>` or declares `readonly name = 'OffTopic@10' as const`. One measure whose name is typed `string` lets any name compile, and the loader refuses the name at load: `design.primary: MRR is not a measure of the evaluation`.

### List what the root declares

Run the command from this repo's root:

```sh
npx capricious list --root apps/scifact
```

Output (2026-12-15):

```text
scifact-bm25  collection scifact  splits test  judge umbrela-deepseek  systems sqlite-bm25, sqlite-bm25-unicode61
porter-vs-unicode61  evaluation scifact-bm25  split test  many-to-one  systems sqlite-bm25, sqlite-bm25-unicode61
sqlite-bm25-unicode61-vs-head  evaluation scifact-bm25  split test  many-to-one  systems sqlite-bm25-unicode61@HEAD, sqlite-bm25-unicode61
sqlite-bm25-vs-head  evaluation scifact-bm25  split test  many-to-one  systems sqlite-bm25@HEAD, sqlite-bm25
```

Since 2026-12-16 (#8777) the two `-vs-head` comparisons are gone, and `list` prints the evaluation and `porter-vs-unicode61`.

## What the output shows

- One line for each evaluation: its name, its collection, its splits, its judge, or `no judge`, and its systems; `--json` gives the judge of an evaluation with no judge as `null`. The name of an evaluation is the name of its file in `evaluations/`. The name of the collection is the name of its file in `collections/`, and the name of the judge is the name of its file in `judges/`.
- One line for each comparison: its name, its evaluation, its design and its systems by label. A past version shows as its label, such as `sqlite-bm25@v1`.
- One line for each decision, then one for each check, when the root declares them.
- `list` loads and checks each file, and runs no stage (`surveyRoot(folder)`, `packages/stages/src/root.ts`). When a file does not load, `list` prints the files that load, then fails with each problem. `--json` prints the same rows as JSON.

A collection file can name a folder of data that does not exist, is a file, or is a symbolic link whose target is gone. Then each command that reads the collection, such as `plan`, `repro`, `run --limit` and `qrels`, stops with exit code 1 and names both: `<collection file> has 1 problem:`, then `- There is no folder <folder>: make it, or correct the path` (`DeclaredCollection`, `packages/stages/src/held-out.ts`). `list` reads no collection, so it prints its lines and exits 0. But on a root that declares a decision, every command, `list` too, reads each collection first to find the held-out splits (`findHeldOut`, the same file), so `list` stops with the same two lines. One command differs: on a root with no decision, `judge-check` of a check reads the graded pairs first, and names the folder and the file that it misses in it, not the collection file (`refuseMisfit`, `packages/stages/src/check-stage.ts`).

When the folder is there but a file of the layout is not, `run --limit` and `qrels` stop with `The test collection in <folder> has 1 problem:`, then a line such as `- corpus.jsonl is missing`. When that file is a symbolic link whose target is gone, `plan`, `run --limit` and `qrels` name the collection file, then `- <folder> has no file "corpus.jsonl": put it there, or correct the name`.

## What the loaders refuse

`DeclarationLoader` checks each default export by its shape, not by its class, because a declared file and the bin can resolve two copies of a package (`members`, `packages/declarations/src/owned-pieces.ts`). It puts every problem of one file in one `DeclarationError`, whose message is `<file> has <n> problems:` with one `- <field>: <problem>` line for each (`DeclarationError`, `packages/declarations/src/errors.ts`). The type already refuses most of these problems. The loader refuses them again because a file can leave out `satisfies` (`fitProblems`, `packages/declarations/src/comparison.ts`).

An evaluation (`packages/declarations/src/evaluation.ts`, and `packages/declarations/src/owned-pieces.ts` for its collection and its judge). To find the check of a row, search those two files for the message text of the row after its field, without what the code fills in: a name, a number, or the `is not` and `it has no …` around a piece such as `a Measure`. Three kinds of text are not in those files. The text of the row of the file's name is in `nameProblems` of `packages/declarations/src/declared-files.ts`. The text of the row of a `relevanceLevel` that is not a grade of the judge is in `packages/declarations/src/grades.ts`. For a message of zod, search for the last name of its field that is not an index, or for `strictObject` when the key is unrecognized or the field is `the default export`:

| What                                                                                                                                 | The problem in the message                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An evaluation with the name of a comparison, a decision or a check                                                                   | `the file's name: is the name of a comparison too, <file>`, `… of a decision too, <file>`, or `… of a check too, <file>`                                                                                                                                                                                   |
| A collection that no file of `collections/` default-exports                                                                          | `collection: is not the default export of a file in collections/`                                                                                                                                                                                                                                          |
| A collection that two files default-export                                                                                           | `collection: is the default export of <file> and <file>`                                                                                                                                                                                                                                                   |
| A collection with no `load` or `peopleGraded` method, or no `splits` or `grades` object, or `null` for either                        | `collection: is not a CollectionLoader: it has no load method`, `… it has no peopleGraded method`, `… it has no splits object`, `… it has no grades object`, or more, joined by `and no`                                                                                                                   |
| A judge that no file of `judges/` default-exports, such as one written in the evaluation's file                                      | `judge: is not the default export of a file in judges/`                                                                                                                                                                                                                                                    |
| A judge that two files default-export                                                                                                | `judge: is the default export of <file> and <file>`                                                                                                                                                                                                                                                        |
| A collection split with a character other than letters, digits, `_`, `.` and `-`, or the split `.` or `..`                           | `collection.splits.<index>: names a stage, a folder and a glob: letters, digits, "_", "." and "-", not "." or ".."`                                                                                                                                                                                        |
| A collection split named twice                                                                                                       | `collection.splits: names <split> twice`                                                                                                                                                                                                                                                                   |
| A collection with an empty list of splits                                                                                            | `collection.splits.0: Invalid input: expected string, received undefined` (zod's message)                                                                                                                                                                                                                  |
| A collection whose grades is not a grades part                                                                                       | `collection.grades.name: is not a grades part: its name is <name>, not "HumanGrades" or "NoGrades"`                                                                                                                                                                                                        |
| A grade scale whose `relevance` is not `binary` or `graded`                                                                          | `collection.grades.scale.relevance: Invalid discriminator value. Expected 'binary' \| 'graded'` (zod's message)                                                                                                                                                                                            |
| A binary scale's `relevanceLevel` that is not a whole number                                                                         | `collection.grades.scale.relevanceLevel: Invalid input: expected int, received number` (zod's message)                                                                                                                                                                                                     |
| A binary scale's `relevanceLevel` that is not a grade of the judge above its least                                                   | `collection.grades.scale.relevanceLevel: is 3, not a grade of the judge above its least: 1, 2`                                                                                                                                                                                                             |
| A system key with a character other than letters, digits, `_`, `.` and `-`, or the key `.` or `..`                                   | `systems.<key>: names a run file and a TREC run: letters, digits, "_", "." and "-"`                                                                                                                                                                                                                        |
| A system that is not a function                                                                                                      | `systems.<key>: is not a system: a function from the collection to a retriever`                                                                                                                                                                                                                            |
| A measure whose name is empty or holds white space                                                                                   | `measures.<index>.name: names a measure of a trec_eval -q line: not empty, no white space`                                                                                                                                                                                                                 |
| A measure named `runid`, whose line `runid all <run>` names the run in a scores file, as in trec_eval -q                             | `measures.<index>.name: is the line of a trec_eval -q file that names the run, not a measure`                                                                                                                                                                                                              |
| A measure with no `name` string, no `score` method or no `higherIsBetter` boolean                                                    | `measures.<index>: is not a Measure: it has no name string`, `… it has no score method`, `… it has no higherIsBetter boolean`, or more, joined by `and no`                                                                                                                                                 |
| Two measures of one name, such as two `new NormalizedDcg({ k: 10 })`                                                                 | `measures: names nDCG@10 twice: each measure keys its own lines of a scores file`                                                                                                                                                                                                                          |
| A slice that is no `PairSlice`                                                                                                       | `slices.<index>: is not a PairSlice of @capricious/collections, such as new PairSlice({ name, query, document }): it has no …`                                                                                                                                                                             |
| Two slices of one name                                                                                                               | `slices: names <name> twice: each slice has a folder of scores files of its own`                                                                                                                                                                                                                           |
| A slice whose name no system could have                                                                                              | `slices.<index>.name: is "<name>", and a slice names a folder of scores files: letters, digits, "_", "." and "-", not "." or ".."`                                                                                                                                                                         |
| A judge's `prompt` with no `prompt` string, no `prompts` or `judged` method, or no `grades` or `output` object, or `null` for either | `judge.prompt: is not a RubricJudge: it has no prompt string`, `… it has no grades object`, `… it has no output object`, `… it has no prompts method`, `… it has no judged method`, or more, joined by `and no`                                                                                            |
| A judge's `sending` with no `stalled` or `refused` method, or no `routes` object, or `null` for it                                   | `judge.sending: is not a sending of @zukhruf/batch, such as new WaitForEnd(route) or new Failover([route, route], new NoNewCompletedFor(ms)): it has no routes object`, `… it has no stalled method`, `… it has no refused method`, or more, joined by `and no`                                            |
| A `sending` with an empty list of routes                                                                                             | `judge.sending.routes.0: Invalid input: expected object, received undefined` (zod's message)                                                                                                                                                                                                               |
| A route whose batch API has no `provider` string or no `doStartBatch` method                                                         | `judge.sending.routes.<index>.api: is not a batch API, such as anthropic.experimental_batch(): it has no …`                                                                                                                                                                                                |
| A route with an empty `model`                                                                                                        | `judge.sending.routes.<index>.model: Too small: expected string to have >=1 characters` (zod's message)                                                                                                                                                                                                    |
| A route with no `model`                                                                                                              | `judge.sending.routes.<index>.model: Invalid input: expected string, received undefined` (zod's message)                                                                                                                                                                                                   |
| A route with no `request` method                                                                                                     | `judge.sending.routes.<index>.request: is missing: a route renders each request with its request method`                                                                                                                                                                                                   |
| A judge with no `sampling`                                                                                                           | `judge.sampling: is missing: declare { kind: 'temperature', temperature } for a model that takes one, with a seed where its provider takes one, or { kind: 'fixed' } for a model that refuses a temperature`                                                                                               |
| A `sampling` whose `kind` is not `temperature` or `fixed`                                                                            | `judge.sampling.kind: Invalid discriminator value. Expected 'temperature' \| 'fixed'` (zod's message)                                                                                                                                                                                                      |
| A sampling `temperature` below 0                                                                                                     | `judge.sampling.temperature: Too small: expected number to be >=0` (zod's message)                                                                                                                                                                                                                         |
| A sampling `seed` that is not a whole number                                                                                         | `judge.sampling.seed: Invalid input: expected int, received number` (zod's message)                                                                                                                                                                                                                        |
| A judge's `maxOutputTokens` that is not a whole number of 1 or more                                                                  | `judge.maxOutputTokens: Too small: expected number to be >=1` for 0, `judge.maxOutputTokens: Invalid input: expected int, received number` for 1.5 (zod's messages)                                                                                                                                        |
| A route's counter with no `count` method                                                                                             | `judge.sending.routes.<index>.counter: is not a token counter, such as AnthropicTokenCounter of @zukhruf/batch/anthropic: it has no count method`                                                                                                                                                          |
| A `sending` with a `send` method and no `routes`, such as a `ProviderBatch`, that is no `LocalBatch`                                 | `judge.sending: is not a LocalBatch of @zukhruf/batch, such as new LocalBatch({ provider, model, concurrency }): it has no model string and no concurrency number`                                                                                                                                         |
| A `LocalBatch` with an empty `model`, or whose counter has no `count` method                                                         | `judge.sending.model: …` or `judge.sending.counter: …`, as for a route                                                                                                                                                                                                                                     |
| A budget that is 0 or less                                                                                                           | `budget: Too small: expected number to be >0` (zod's message)                                                                                                                                                                                                                                              |
| A budget that is not a finite number                                                                                                 | `budget: Invalid input: expected number, received <what it is>`, such as `received string`, `received NaN` or `received Infinity` (zod's message)                                                                                                                                                          |
| A budget beside a judge with a route with no counter, or whose `LocalBatch` has none                                                 | `budget: needs a judge whose every route has a counter, such as AnthropicTokenCounter of @zukhruf/batch/anthropic: without one the cost of a batch is not known before it is paid, so the budget cannot be kept`, or `budget: needs a judge whose LocalBatch has a counter, …`, once the other fields load |
| A judge with no pool                                                                                                                 | `pool: is missing: a judge grades the pool of the runs, so an evaluation with a judge declares its pool, as { depth }`, once the other fields load                                                                                                                                                         |
| A pool with no judge                                                                                                                 | `judge: is missing: a pool feeds only a judge, so an evaluation with a pool declares its judge; one whose qrels are complete declares neither`, once the other fields load                                                                                                                                 |
| A budget with no judge                                                                                                               | `budget: is the most that a judge batch may cost, and the evaluation declares no judge`, once the other fields load                                                                                                                                                                                        |
| No judge, of a collection with `NoGrades`                                                                                            | `collection: has NoGrades, so it holds no grades: an evaluation with no judge scores the qrels of a collection with HumanGrades; declare a pool and a judge to grade its topics`, once the other fields load                                                                                               |
| A depth or a pool depth that is not a whole number of 1 or more                                                                      | `depth: Too small: expected number to be >=1` for 0, `depth: Invalid input: expected int, received number` for 1.5, and the same for `pool.depth` (zod's messages)                                                                                                                                         |
| A pool depth more than the depth                                                                                                     | `pool.depth: is more than depth: a pool takes the top documents of runs that hold depth documents`                                                                                                                                                                                                         |
| A field that is left out, or that holds another type of value                                                                        | `<field>: Invalid input: expected <type>, received <type>`, such as `measures: Invalid input: expected array, received undefined` (zod's message), when no other row has the field's own message                                                                                                           |
| A whole number above 9007199254740991 or below -9007199254740991                                                                     | `<field>: Too big: expected int to be <=9007199254740991`, or `<field>: Too small: expected int to be >=-9007199254740991` (zod's messages)                                                                                                                                                                |
| A default export that is a list, a string, a number or `null`, or no default export                                                  | `the default export: Invalid input: expected object, received array`, `… received string`, `… received number`, `… received null`, or `… received undefined` for none (zod's messages)                                                                                                                     |
| A key that the type does not have                                                                                                    | `the default export: Unrecognized key: "<key>"`, or `… Unrecognized keys: "<key>", "<key>"` for more than one; a key inside a field has that field, such as `judge: Unrecognized key: "<key>"` (zod's messages)                                                                                            |

The file of a system is the file of `systems/` that exports it: as its default export, by a name, or as a value of an object that it exports, such as a grid of systems, `export const grid = { 'k1-0.6': bm25({ k1: 0.6 }) }`. The loader looks one level into such an object, at its plain values: not into a list, and not at what a getter gives. An evaluation must not add a system to such an object: the loader then takes the object's file for the file of the system, so an edit of the evaluation does not make its runs stale. If more than one file exports the system, the file whose default export it is comes first. A system does not have to be in `systems/`: the loader records the evaluation's own file as the file of a system that no file of `systems/` exports, so each edit of the evaluation makes its runs stale (`resolve`, `packages/declarations/src/evaluation.ts`). A judge has to be in `judges/`, as a collection has to be in `collections/`: the name of its file names the folder of its grades, `judgments/<collection>/<split>/<judge>/` (`findOwner`, `packages/declarations/src/owned-pieces.ts`, #7862).

A comparison (`packages/declarations/src/comparison.ts`). To find the check of a row, search that file for the message text of the row in the same way; the code also fills in `system` and `measure` before `of the evaluation`. The text of the two `split` rows is in `packages/declarations/src/errors.ts`, and that of the two rows of the file's name is in `nameProblems` of `packages/declarations/src/declared-files.ts`, which checks a declaration of each kind. For the `ExitError`, search for `git rev-parse`. For a message of zod, search in the same way as for an evaluation:

| What                                                                          | The problem in the message                                                                                                                                                                                     |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A comparison with the name of an evaluation                                   | `the file's name: is the name of an evaluation too, <file>`                                                                                                                                                    |
| A comparison with the name of a decision or a check                           | `the file's name: is the name of a decision too, <file>`, or `… of a check too, <file>`                                                                                                                        |
| An `evaluation` that is not an object, or none                                | `evaluation: is not an evaluation`                                                                                                                                                                             |
| An evaluation that no file of `evaluations/` default-exports                  | `evaluation: is not the default export of a file in <srcDir>/evaluations`                                                                                                                                      |
| An evaluation that does not load                                              | each of its problems, after `evaluation (<name>): `                                                                                                                                                            |
| A design whose `kind` is not `many-to-one` or `all-pairs`                     | `design.kind: Invalid discriminator value. Expected 'many-to-one' \| 'all-pairs'` (zod's message)                                                                                                              |
| A system that is not a name or `{ system, at }`                               | `design.baseline: Invalid input`, and the same for `design.changes.<index>` and `design.systems.<index>` (zod's message)                                                                                       |
| No change, or fewer than two systems                                          | `design.changes.0: Invalid input`, or `design.systems.<index>: Invalid input` for each one that is missing (zod's messages)                                                                                    |
| An all-pairs design with an empty list of measures                            | `design.measures.0: Invalid input: expected string, received undefined` (zod's message)                                                                                                                        |
| An empty name of a system or a measure                                        | `design.baseline: Too small: expected string to have >=1 characters`, and the same for each other name of the design (zod's message)                                                                           |
| A design that names an unknown system                                         | `design.baseline: <name> is not a system of the evaluation`, and the same for `design.changes` and `design.systems`                                                                                            |
| A design that names an unknown measure                                        | `design.primary: <name> is not a measure of the evaluation`, and the same for `design.secondaries` and `design.measures`                                                                                       |
| The baseline among the changes                                                | `design.changes: holds the baseline <label>: a change is compared with the baseline`                                                                                                                           |
| The primary measure among the secondary measures                              | `design.secondaries: holds the primary measure <name>`                                                                                                                                                         |
| A system or a measure named twice                                             | `design.changes: names <name> twice`, and the same for the other lists                                                                                                                                         |
| A revision with white space, or empty                                         | `design.baseline.at: is a git revision: not empty, no space`, and the same for `design.changes.<index>.at` and `design.systems.<index>.at`                                                                     |
| A revision that moves with each commit: `HEAD`, `@`, a branch, a reflog entry | `design.baseline: <label> is at <what moves>, which moves with each commit: name a commit sha or a tag, or compare …`, and the same for `design.changes` and `design.systems`                                  |
| A past version, in a root that is not in a git repository                     | no problem of the file: the load stops with an `ExitError`, `git rev-parse ended (exit code 128): fatal: not a git repository …`                                                                               |
| Resamples that are not a whole number of 1 or more                            | `test.resamples: Too small: expected number to be >=1` for 0, `test.resamples: Invalid input: expected int, received number` for 1.5 (zod's messages)                                                          |
| A seed that is not a whole number                                             | `test.seed: Invalid input: expected int, received number` (zod's message)                                                                                                                                      |
| No split, of a collection that has more than one                              | `split: no split is named, and the collection has 2: dev, test`                                                                                                                                                |
| A split that the collection does not declare                                  | `split: the collection has no split "<split>"; it has: <splits>`                                                                                                                                               |
| A field that is left out, or that holds another type of value                 | `<field>: Invalid input: expected <type>, received <type>`, such as `test: Invalid input: expected object, received undefined` (zod's message), when no other row has the field's own message                  |
| A whole number above 9007199254740991 or below -9007199254740991              | `<field>: Too big: expected int to be <=9007199254740991`, or `<field>: Too small: expected int to be >=-9007199254740991` (zod's messages)                                                                    |
| A default export that is not an object, or none                               | `the default export: Invalid input: expected object, received <what it is>`, such as `received array`, or `received undefined` for none (zod's message)                                                        |
| A key that the type does not have                                             | `the default export: Unrecognized key: "<key>"`, or `… Unrecognized keys: "<key>", "<key>"` for more than one; a key inside a field has that field, such as `test: Unrecognized key: "<key>"` (zod's messages) |

The loaders compare systems by label. So `sqlite-bm25@v1` as the baseline and `sqlite-bm25` as the change are two systems, and such a comparison loads.

A file that throws while Node loads it, such as a file with a syntax error, is a problem of that file: `does not load: <reason>`, where the reason is the whole message of an error that a person can fix, such as the `ExitError` of a process, and the first line of any other error (`loadFailure`, `packages/declarations/src/declared-files.ts`). A file that the folder lists and that Node does not find, such as a symbolic link whose target is gone, is a problem of that file too: `cannot be opened: the folder lists it, but Node finds no file there, as for a symbolic link whose target is gone` (`importDeclared`, in the same file). A name that the folder does not list stops the command with an `UnknownNameError`, whose message lists the names that the folder has (`packages/declarations/src/errors.ts`).

## Where the outputs go

Each output is under the outDir, in a folder of the declarations that it depends on (`packages/stages/src/paths.ts`):

| Output                   | Depends on                           | Path                                                                                                            |
| ------------------------ | ------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| Run file                 | a split of a collection and a system | `runs/<collection>/<split>/<system>.txt`                                                                        |
| Speed record of a run    | a split of a collection and a system | `runs/<collection>/<split>/<system>.json`                                                                       |
| Judgments                | a split of a collection and a judge  | `judgments/<collection>/<split>/<judge>/<id>.json`                                                              |
| Judge check              | a split of a collection and a judge  | `judge-checks/<collection>/<split>/<judge>/<id>.json`                                                           |
| Agreement                | a split of a collection and a judge  | `agreements/<collection>/<split>/<judge>.json`                                                                  |
| Scores                   | a split of an evaluation             | `scores/<evaluation>/<split>/<system>.txt`                                                                      |
| Scores of a past version | a split of an evaluation             | `scores/<evaluation>/<split>/<system>@<first 12 characters of the git blob>.txt`                                |
| Coverage                 | a split of an evaluation             | `scores/<evaluation>/<split>/unjudged/<system>.txt`, and `<system>@<blob>.txt` of a past version                |
| Scores of a slice        | a split of an evaluation             | `scores/<evaluation>/<split>/slices/<slice>/`, with the files of the scores and the coverage, and `counts.json` |
| Verdicts                 | a comparison                         | `verdicts/<comparison>.json`                                                                                    |
| Report page              | a comparison                         | `reports/<comparison>.html`                                                                                     |
| Decision record          | a held-out split of a decision       | `decisions/<decision>/<split>.<key>.json`                                                                       |
| Verdict of a check       | a check                              | `checks/<check>.json`                                                                                           |

So two evaluations of one collection and one judge read one folder of judgments for each split, and one judge stage of the split grades the pool of both: a grade belongs to a (query, document) pair, not to an evaluation (`CollectionJudgePaths.from`, `packages/stages/src/paths.ts`; [Run a declared evaluation](./run-a-declared-evaluation.md#the-stages-and-the-lock)). An evaluation with another judge of the same collection has its own folder. Each split has its own folder beside the others', since the engine refuses an output inside another stage's output ([ADR 0006](../adr/0006-a-collection-declares-its-splits.md)). The filled qrels are no output: the judge and score stages compute them in memory ([Export an evaluation's filled qrels](./export-filled-qrels.md)).

## Things to know

- **The bin reads only the `*.ts` files directly in each folder.** It reads `evaluations/`, `comparisons/`, `decisions/` and `checks/` to find the declarations, and `collections/`, `systems/` and `judges/` to find the file that declares each piece, by identity (`declaredFiles`, `loadedFiles` and `findOwners`, `packages/declarations/src/declared-files.ts`). Other folders of the srcDir, such as SciFact's `indexing/`, are plain modules.
- **A file holds data and instances only.** A system file holds one function, or an object of them. The behaviour stays in the public pieces, which a script can also call: `Runner`, `DepthPool` and `RetrievalEvaluator` of `@capricious/collections`, `compareRuns` of `@zukhruf/evals/ranking`, the judge, `HoleFilling`, `timedLog` and `ReportPage` ([ADR 0002](../adr/0002-a-declared-evaluation-is-evaluations-and-comparisons-run-by-a-runner-that-only-orders-public-pieces.md)).
- **One evaluation serves many comparisons.** A third system adds one run file. A new question about the scores is a new comparison file, with its own baseline.
- **Run the stages with the bin.** `plan`, `run`, `score`, `compare`, `report` and `repro [<stage>]` are in [Run a declared evaluation](./run-a-declared-evaluation.md) and [Compare declared evaluations](./compare-declared-evaluations.md), `confirm <decision>` is in [Confirm a decision](./confirm-a-decision.md), and `judge-check <check>` is in [Check a judge against a pass mark](./check-a-judge-against-a-pass-mark.md). `judge` and `judge-check` send paid calls, and no other command runs them. `plan` shows each stale judge stage with its pairs and their estimated cost when the judge has a counter and the runs are up to date, and only counts: the count calls are free.
