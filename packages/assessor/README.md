# @capricious/assessor

This package grades the holes of a pool in place of people, and fills a test collection's qrels with the grades. An assessor is TREC's word, and UMBRELA's, for the one who grades a pair. `UmbrelaJudge` holds UMBRELA's zero-shot Bing prompt (castorini/umbrela at e2c4e412) and its 0 to 3 answer, asked as a structured `{ score }` output, and gives the prompts of the pairs and reads the grades of a batch of `@zukhruf/batch`. `JudgmentsFile` keeps one judging's grades as a file, each grade with its request: the SHA-256 of the whole batch request that the judge sent, its model, its settings and the prompt. `HoleFilling` fills the collection's qrels with every judgments file, each grade on the collection's grade scale; a human grade always wins, and a grade fills its hole only while the collection and the judge send its pair as the request it keeps.

The words in these documents have one meaning each. See the glossary in [GLOSSARY.md](../../GLOSSARY.md).

## Use it

```sh
npm install @capricious/assessor
```

The recipe [Judge the pool](./docs/recipes/judge-the-pool.md) grades the holes of a pool with a provider's batch API and writes a judgments file. The recipe [Fill the holes](./docs/recipes/fill-the-holes.md) fills the qrels with the judgments files.

## Errors

| Error                | When                                                                                                                                                                                                                                          |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `JudgmentsFileError` | `JudgmentsFile.read` got a file that is not a judgments file, such as one of the earlier format, whose grades keep no request. Its one line names the file and the first problem.                                                             |
| a failed pair        | The provider failed the request, or the model's reply does not fit the `{ score }` output. It is no error: `Grades.failed` lists the pair with its reason, and the pair stays a hole for the next round.                                      |
| a changed pair       | The collection or the judge sends a judged pair as another request than its grade's: a text, the model, its settings or the prompt changed. It is no error: `Filled.changed` lists the pair, and the pair is a hole again for the next round. |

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
    model: JudgeModel, // the model the prompts are sent to, and its settings
  ): Prompt[];
  // The prompts that the batch was sent: each grade keeps its request.
  grades(
    prompts: readonly Prompt[],
    results: AsyncIterable<BatchResult>,
  ): Promise<Grades>;
}

export type JudgeModel = {
  readonly model: string;
  readonly settings: Readonly<Record<string, unknown>>;
};

export type Prompt = {
  readonly id: string;
  readonly query: string;
  readonly document: string;
  readonly prompt: string;
  readonly request: string; // "sha256:<hex>" of the JSON of { model, prompt, settings }, keys sorted
};
export type Graded = { readonly grade: Grade; readonly request: string };

export class JudgmentsFile {
  constructor(path: string);
  write(judgments: Judgments): Promise<void>;
  read(): Promise<Judgments>; // another shape: a JudgmentsFileError
}

export type GradeScale =
  | { readonly relevance: 'binary'; readonly relevanceLevel: 1 | 2 | 3 }
  | { readonly relevance: 'graded' };
export function gradesOffScale(qrels: Qrels, scale: GradeScale): string[];

export class HoleFilling {
  constructor(judge: UmbrelaJudge, model: JudgeModel); // the judge that grades the holes now, and its model
  fill(
    loaded: {
      readonly collection: TestCollection;
      readonly scale: GradeScale;
    },
    judgments: readonly Judgments[],
  ): Filled; // { qrels, outside, changed }
}

export class JudgmentsFileError extends Error {
  readonly file: string;
}

export type { Grade, Grades, Judgments, Filled, OutsidePair, ChangedPair };
```

## Documentation

**Recipes**

- [Judge the pool](./docs/recipes/judge-the-pool.md)
- [Fill the holes](./docs/recipes/fill-the-holes.md)

**Decisions**

- [ADR 0001](./docs/adr/0001-the-pool-and-the-filled-qrels-are-plain-qrels-json-files.md): the pool and the filled qrels are plain qrels JSON files.

**Copied code**

- [Code copied from agent-plugin's memory-curator eval](./docs/copied-from-memory-curator.md)
