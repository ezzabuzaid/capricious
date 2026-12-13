# @capricious/assessor

This package grades the holes of a pool in place of people, and fills a test collection's qrels with the grades. An assessor is TREC's word, and UMBRELA's, for the one who grades a pair. `UmbrelaJudge` holds UMBRELA's zero-shot Bing prompt (castorini/umbrela at e2c4e412) and its 0 to 3 answer, asked as a structured `{ score }` output, and gives the prompts of the pairs and reads the grades of a batch of `@zukhruf/batch`. `JudgmentsFile` keeps one judging's grades as a file. `HoleFilling` fills the collection's qrels with every judgments file, each grade on the collection's grade scale; a human grade always wins.

The words in these documents have one meaning each. See the glossary in [GLOSSARY.md](../../GLOSSARY.md).

## Use it

```sh
npm install @capricious/assessor
```

The recipe [Judge the pool](./docs/recipes/judge-the-pool.md) grades the holes of a pool with a provider's batch API and writes a judgments file. The recipe [Fill the holes](./docs/recipes/fill-the-holes.md) fills the qrels with the judgments files.

## Errors

| Error                 | When                                                                                                                                                                                                     |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `StaleJudgmentsError` | `HoleFilling.fill` got judgments made from another snapshot of the collection. Their grades do not carry over: judge the new snapshot.                                                                   |
| a failed pair         | The provider failed the request, or the model's reply does not fit the `{ score }` output. It is no error: `Grades.failed` lists the pair with its reason, and the pair stays a hole for the next round. |

## What the package does not do

- **It does not choose the model or the provider.** `UmbrelaJudge` holds the prompt and the answer only. The caller gives the batch API, the model and its options.
- **It does not pool.** The pool is `DepthPool` of `@zukhruf/evals/ranking`. The `capricious` bin of `@capricious/cli` pools the runs inside its judge stages ([Pool the runs to judge](../cli/docs/recipes/pool-the-runs-to-judge.md)).
- **It writes no filled qrels file.** `HoleFilling.fill` gives them in memory; `new JsonQrels().stringify(filled.qrels)` of `@zukhruf/evals/ranking` gives their text ([ADR 0001](./docs/adr/0001-the-pool-and-the-filled-qrels-are-plain-qrels-json-files.md)).

## API

```ts
export class UmbrelaJudge {
  readonly prompt: string; // "umbrela qrel_zeroshot_bing sha256:<hex>": names the prompt's text
  readonly output: Output.Output<{ score: 0 | 1 | 2 | 3 }>;
  prompts(
    collection: TestCollection,
    pairs: readonly Pair[],
  ): { readonly id: string; readonly prompt: string }[];
  grades(
    pairs: readonly Pair[],
    results: AsyncIterable<BatchResult>,
  ): Promise<Grades>;
}

export class JudgmentsFile {
  constructor(path: string);
  write(judgments: Judgments): Promise<void>;
  read(): Promise<Judgments>;
}

export type GradeScale =
  | { readonly relevance: 'binary'; readonly relevanceLevel: 1 | 2 | 3 }
  | { readonly relevance: 'graded' };
export function gradesOffScale(qrels: Qrels, scale: GradeScale): string[];

export class HoleFilling {
  fill(
    loaded: {
      readonly collection: TestCollection;
      readonly snapshot: string;
      readonly scale: GradeScale;
    },
    judgments: readonly Judgments[],
  ): Filled; // { qrels, outside }
}

export class StaleJudgmentsError extends Error {
  readonly judgments: string;
  readonly snapshot: string;
  readonly collectionSnapshot: string;
}

export type { Grade, Grades, Judgments, Filled, OutsidePair };
```

## Documentation

**Recipes**

- [Judge the pool](./docs/recipes/judge-the-pool.md)
- [Fill the holes](./docs/recipes/fill-the-holes.md)

**Decisions**

- [ADR 0001](./docs/adr/0001-the-pool-and-the-filled-qrels-are-plain-qrels-json-files.md): the pool and the filled qrels are plain qrels JSON files.

**Copied code**

- [Code copied from agent-plugin's memory-curator eval](./docs/copied-from-memory-curator.md)
