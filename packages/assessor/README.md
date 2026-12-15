# @capricious/assessor

This package grades the holes of a pool in place of people, and fills a test collection's qrels with the grades. An assessor is TREC's word, and UMBRELA's, for the one who grades a pair. `RubricJudge` holds a judge's rubric: a template with `{query}` and `{passage}` and the grades it may answer with, asked as a structured `{ score }` output whose score is one of them; it gives the prompts of the pairs and reads the grades of a batch of `@zukhruf/batch`. `UmbrelaJudge` is the `RubricJudge` of UMBRELA's zero-shot Bing prompt (castorini/umbrela at e2c4e412) and its 0 to 3. `JudgmentsFile` keeps one judging's grades as a file, each grade with its request: the SHA-256 of the whole batch request that the judge sent, its model, its settings and the prompt. `HoleFilling` fills the collection's qrels with every judgments file, each grade on the collection's grade scale; a human grade always wins, and a grade fills its hole only while the collection and the judge send its pair as the request it keeps and the judge can give that grade.

The words in these documents have one meaning each. See the glossary in [GLOSSARY.md](../../GLOSSARY.md).

## Use it

```sh
npm install @capricious/assessor
```

The recipe [Judge the pool](./docs/recipes/judge-the-pool.md) grades the holes of a pool with a provider's batch API and writes a judgments file; its section [Judge with your own rubric](./docs/recipes/judge-the-pool.md#judge-with-your-own-rubric) declares a `RubricJudge` in place of UMBRELA's. The recipe [Fill the holes](./docs/recipes/fill-the-holes.md) fills the qrels with the judgments files.

## Errors

| Error                 | When                                                                                                                                                                                                                                                                                              |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RangeError`          | `new RubricJudge(…)` got a template without `{query}` or `{passage}`, or grades that are empty, repeated, negative, not whole numbers or not least first. Its one line names each problem.                                                                                                        |
| `GradesOffJudgeError` | `HoleFilling.fill` got a graded collection whose people gave a grade that its judge cannot give (`gradesOffJudge`). Its one line names the judge's grades and each pair, and `problems` lists them.                                                                                               |
| `JudgmentsFileError`  | `JudgmentsFile.read` got a file that is not a judgments file, such as one of the earlier format, whose grades keep no request. Its one line names the file and the first problem.                                                                                                                 |
| a failed pair         | The provider failed the request, or the model's reply does not fit the `{ score }` output, such as a score that is not one of the judge's grades. It is no error: `Grades.failed` lists the pair with its reason, and the pair stays a hole for the next round.                                   |
| a changed pair        | The collection or the judge sends a judged pair as another request than its grade's, or the judge cannot give its grade now: a text, the model, its settings, the prompt or the grades changed. It is no error: `Filled.changed` lists the pair, and the pair is a hole again for the next round. |

## What the package does not do

- **It does not choose the model or the provider.** A `RubricJudge` holds the prompt and the answer only. The caller gives the batch API, the model and its options.
- **It does not pool.** The pool is `DepthPool` of `@zukhruf/evals/ranking`. The `capricious` bin of `@capricious/cli` pools the runs inside its judge stages ([Pool the runs to judge](../cli/docs/recipes/pool-the-runs-to-judge.md)).
- **It writes no filled qrels file.** `HoleFilling.fill` gives them in memory; `new JsonQrels().stringify(filled.qrels)` of `@zukhruf/evals/ranking` gives their text ([ADR 0001](./docs/adr/0001-the-pool-and-the-filled-qrels-are-plain-qrels-json-files.md)).

## API

```ts
// The grades a judge may answer with, least first: whole numbers of 0 or more.
// G is their union, so a grade the judge cannot give does not type-check.
export type JudgeGrades<G extends number> = readonly [G, ...G[]];

// new RubricJudge({ template, grades: [0, 1, 2] }) is a RubricJudge<0 | 1 | 2>.
export class RubricJudge<const G extends number> {
  // A template without {query} or {passage}, or grades that are empty,
  // repeated, negative, not whole or not least first: a RangeError.
  constructor(rubric: {
    readonly template: string;
    readonly grades: JudgeGrades<G>;
  });
  readonly prompt: string; // "sha256:<hex>" of the template: names the prompt's text
  readonly grades: JudgeGrades<G>;
  readonly output: Output.Output<{ score: G }>; // score: a literal union of the grades
  prompts(
    topics: Topics<JudgedQuery>, // a TestCollection is Topics with its qrels
    pairs: readonly Pair[],
    model: JudgeModel, // the model the prompts are sent to, and its settings
  ): Prompt[];
  // The prompts that the batch was sent: each grade keeps its request.
  read(
    prompts: readonly Prompt[],
    results: AsyncIterable<BatchResult>,
  ): Promise<Grades<G>>;
}

// UMBRELA's zero-shot Bing template, grades [0, 1, 2, 3].
export class UmbrelaJudge extends RubricJudge<0 | 1 | 2 | 3> {
  constructor();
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
export type Graded<G extends number> = {
  readonly grade: G;
  readonly request: string;
};

// A file does not name its judge's grades: it reads any whole grade of 0 or
// more.
export class JudgmentsFile {
  constructor(path: string);
  write(judgments: Judgments<number>): Promise<void>;
  read(): Promise<Judgments<number>>; // another shape: a JudgmentsFileError
}

export type GradeScale =
  | { readonly relevance: 'binary'; readonly relevanceLevel: number } // a grade of the judge above its least
  | { readonly relevance: 'graded' };
export function gradeOnScale(grade: number, scale: GradeScale): number; // a judge's grade: 1 or 0 at relevanceLevel binary, as given graded
export function gradesOffScale(qrels: Qrels, scale: GradeScale): string[]; // 0 or 1 binary, 0 or more graded
export function gradesOffJudge(
  qrels: Qrels,
  grades: readonly number[],
): string[]; // a graded collection's grades the judge cannot give

// Any judge's judgments fill: a grade that is not one of G is a changed pair.
export class HoleFilling<G extends number> {
  constructor(judge: RubricJudge<G>, model: JudgeModel); // the judge that grades the holes now, and its model
  // A graded collection: its people's grades, and each judge's grade of a
  // hole on its scale.
  fill(
    collection: JudgedCollection, // { collection: TestCollection<JudgedQuery>, scale: GradeScale }
    judgments: readonly Judgments<number>[],
  ): Filled; // { qrels, outside, changed }
  // Topics that no one graded: each judge's grade as given, none before the
  // first judging, which Qrels refuses, so a map.
  fill(
    topics: UngradedTopics, // { topics: Topics<JudgedQuery> }
    judgments: readonly Judgments<number>[],
  ): FilledTopics<G>; // { grades, outside, changed }; a TestCollection as topics: a TypeError
}

export class JudgmentsFileError extends Error {
  readonly file: string;
}

export type {
  JudgedQuery,
  Grades,
  Judgments,
  JudgedCollection,
  UngradedTopics,
  Filled,
  FilledTopics,
  OutsidePair,
  ChangedPair,
};
```

## Documentation

**Recipes**

- [Judge the pool](./docs/recipes/judge-the-pool.md)
- [Fill the holes](./docs/recipes/fill-the-holes.md)

**Decisions**

- [ADR 0001](./docs/adr/0001-the-pool-and-the-filled-qrels-are-plain-qrels-json-files.md): the pool and the filled qrels are plain qrels JSON files.
- [ADR 0002](./docs/adr/0002-a-judge-is-a-rubric-a-template-and-its-grades.md): a judge is a rubric, a template and its grades.

**Copied code**

- [Code copied from agent-plugin's memory-curator eval](./docs/copied-from-memory-curator.md)
