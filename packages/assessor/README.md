# @capricious/assessor

This package grades the holes of a pool in place of people, and fills a test collection's qrels with the grades. An assessor is TREC's word, and UMBRELA's, for the one who grades a pair. `RubricJudge` holds a judge's rubric: a template with `{query}` and `{passage}` and the grades it may answer with, asked as a structured `{ rationale, score }` output whose score is one of them; it gives the prompts of the pairs and judges each result of a batch of `@zukhruf/batch` as it arrives: a grade with the judge's rationale, or the reason there is none. `UmbrelaJudge` is the `RubricJudge` of UMBRELA's zero-shot Bing prompt (castorini/umbrela at e2c4e412) and its 0 to 3. `JudgmentsFile` keeps one judging's grades as a file, each grade with its rationale and its request: the SHA-256 of the whole request that the judge sent, its model, its sampling, its settings and the prompt. The sampling is declared, never the provider's default: a temperature (and a seed) that the batch sends, or `fixed` for a model that refuses a temperature ([ADR 0003](./docs/adr/0003-a-judge-declares-its-sampling-and-each-grade-keeps-its-rationale.md)). `HoleFilling` fills the collection's qrels with every judgments file, each grade on the collection's grade scale; a judge grade of a pair that people graded after the judge did is skipped, so the human grade stays, and a grade fills its hole only while the collection and the judge send its pair as the request it keeps and the judge can give that grade. A `Judge` is the rubric with the routes it sends on and its sampling; `RoutedJudge` is that judge on its routes: the model of each route, the batch's input and the reply that each result is. `JudgmentsJournal` keeps the replies of a judging in a file as they arrive (a `Journal` of `@zukhruf/journal`), so a judging whose process dies loses no reply that was paid for, and gives the judgments of each route that answered; `JudgingRoutes` makes those judgments of replies. `JudgeCheck` checks a judge against people: what a check sends, and the agreement of its grades with the people's, as kappa, alpha and tau of `@zukhruf/statistics` and, at each relevance level, the judge's true positive rate where people found a pair relevant and its false positive rate where they found one not relevant, with a kappa only where they found both ([ADR 0004](./docs/adr/0004-a-judge-sends-on-its-routes-and-the-judge-check-is-the-assessors.md)).

The words in these documents have one meaning each. See the glossary in [GLOSSARY.md](../../GLOSSARY.md).

## Use it

```sh
npm install @capricious/assessor
```

The recipe [Judge the pool](./docs/recipes/judge-the-pool.md) grades the holes of a pool with a provider's batch API and writes a judgments file; its section [Judge with your own rubric](./docs/recipes/judge-the-pool.md#judge-with-your-own-rubric) declares a `RubricJudge` in place of UMBRELA's. The recipe [Fill the holes](./docs/recipes/fill-the-holes.md) fills the qrels with the judgments files.

## Errors

`GradesOffJudgeError` and `JudgmentsFileError` are errors that a person can fix, each with one line of message, under `ErrorScope('@capricious/assessor')`, so an error of another copy of the package is one of this copy. `report` of `@zukhruf/errors` gives their message and no stack.

| Error                  | When                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `RangeError`           | `new RubricJudge(…)` got a template without `{query}` or `{passage}`, or grades that are empty, repeated, negative, not whole numbers or not least first. Its one line names each problem.                                                                                                                                                                                                                                           |
| `GradesOffJudgeError`  | `HoleFilling.fill` or `JudgeCheck.agreement` got a graded collection whose people gave a grade that its judge cannot give (`gradesOffJudge`). Its one line names the judge's grades and each pair, and `problems` lists them.                                                                                                                                                                                                        |
| `JudgmentsFileError`   | `JudgmentsFile.read` got a file that is not a judgments file, such as one written before judges declared their sampling, whose judge has no `sampling` and whose grades keep no rationale. Its one line names the file and the first problem; for that file, `judge.sampling: missing: …; delete it and judge its pairs again`.                                                                                                      |
| `TypeError`            | Two judgments files hold a grade of one pair with the request the judge sends now: `HoleFilling.fill` and `JudgeCheck` keep one grade for a pair. Its one line names the pair and both files.                                                                                                                                                                                                                                        |
| `CorruptJournalError`  | Of `@zukhruf/journal`: `JudgmentsJournal.earlier` or `keep` read a damaged line, or a reply with no judging line of its route before it. It names the file and the line. Repair that line; do not delete the file, which holds paid replies. A torn last line is dropped, with no error.                                                                                                                                             |
| `TypeError` (route)    | `JudgmentsJournal.keep` or `JudgingRoutes.judgments` got a reply of a route that the judging does not have. Its one line names the route and how many routes there are. `keep` does not write that reply; those before it stay in the journal.                                                                                                                                                                                       |
| `RangeError` (ranking) | `JudgeCheck.agreement` got a `too-few` ranking of `rankingFloor` or more systems, or a `ranked` one of fewer.                                                                                                                                                                                                                                                                                                                        |
| `RangeError` (grades)  | `JudgeCheck.agreement` got a binary collection whose people gave a grade other than 0 or 1. Its one line names each pair.                                                                                                                                                                                                                                                                                                            |
| a failed pair          | The provider failed the request, or the model's reply does not fit the `{ rationale, score }` output, such as a score that is not one of the judge's grades, or its rationale is blank. It is no error here: `Grades.failed` lists the pair with its reason, and the pair stays a hole. The judge stage of `@capricious/stages` fails once its files are written (`IncompleteJudgingError`), so the next round sends the pair again. |
| a changed pair         | The collection or the judge sends a judged pair as another request than its grade's, or the judge cannot give its grade now: a text, the model, its sampling, its settings, the prompt or the grades changed. It is no error: `Filled.changed` lists the pair, and the pair is a hole again for the next round.                                                                                                                      |

## What the package does not do

- **It does not choose the model, its sampling or the provider.** A `RubricJudge` holds the prompt and the answer only. The caller gives the batch API, or the provider for one call for each request, the model, its sampling and its options, and sends the sampling's temperature and seed with each request.
- **It sends no request.** `RoutedJudge.options` is the input of the send; the program builds the `ProviderBatch` of `@zukhruf/batch`, or takes the judge's `LocalBatch`, keeps its budget with `estimate` and sends it.
- **It does not pool.** The pool is `DepthPool` of `@capricious/collections`. The judge stage of `@capricious/stages`, which the `capricious` bin runs, pools the runs ([Pool the runs to judge](../stages/docs/recipes/pool-the-runs-to-judge.md)). The judge-check stage pools none: it takes its pairs from the collection's qrels.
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
  readonly output: Output.Output<{ rationale: string; score: G }>; // rationale first; score: a literal union of the grades
  prompts(
    topics: Topics<JudgedQuery>, // a TestCollection is Topics with its qrels
    pairs: readonly Pair[],
    models: readonly [JudgeModel, ...JudgeModel[]], // the model of each route, its sampling and its settings, in the order of the routes
  ): Promise<Prompt[]>; // awaits each document of the async Corpus
  // One reply for each result, as it arrives. The prompts that the batch was
  // sent and the routes in their order: each reply keeps the request of the
  // route that answered it, and a grade its rationale, trimmed; a blank
  // rationale is a failed reply. An id that no prompt has, or a route that is
  // not one of routes: a TypeError.
  judged(
    prompts: readonly Prompt[],
    routes: readonly [JudgeRoute, ...JudgeRoute[]],
    results: AsyncIterable<JudgedResult>,
  ): AsyncGenerator<JudgedReply<G>, void, undefined>;
}

// What came back for one request.
export type JudgedReply<G extends number> = {
  readonly route: number; // the place of the route that answered, from 0
  readonly query: string;
  readonly document: string;
  readonly request: string;
} & ReplyOutcome<G>;
export type ReplyOutcome<G extends number> =
  | {
      readonly kind: 'graded';
      readonly grade: G;
      readonly rationale: string;
      readonly usage: ReplyUsage;
    }
  | {
      readonly kind: 'failed';
      readonly reason: string;
      readonly usage?: ReplyUsage; // of a reply that was paid for
    };
// What is not known is absent, never 0: a count that the provider did not
// give or that is not a whole number of 0 or more, or the cost of a result
// with a costError. The usage of a judging has the sums of the calls that know
// each part, and in unknown how many calls do not.
export type ReplyUsage = {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly cost?: number; // US dollars
};

// UMBRELA's zero-shot Bing template, grades [0, 1, 2, 3].
export class UmbrelaJudge extends RubricJudge<0 | 1 | 2 | 3> {
  constructor();
}

// How the model draws its reply. No seed: the provider draws its own.
export type Sampling =
  | {
      readonly kind: 'temperature';
      readonly temperature: number;
      readonly seed?: number;
    }
  | { readonly kind: 'fixed' }; // a model that refuses a temperature

export type JudgeModel = {
  readonly model: string;
  readonly sampling: Sampling;
  readonly settings: Readonly<Record<string, unknown>>;
};

export type Prompt = {
  readonly id: string;
  readonly query: string;
  readonly document: string;
  readonly prompt: string;
  readonly requests: readonly [string, ...string[]]; // one per route, in their order: "sha256:<hex>" of the JSON of { model, prompt, sampling, settings }, keys sorted
};
export type Graded<G extends number> = {
  readonly grade: G;
  readonly request: string;
  readonly rationale: string; // what the reply says before its score
};

// A file does not name its judge's grades: it reads any whole grade of 0 or
// more.
export class JudgmentsFile {
  constructor(path: string);
  write(judgments: Judgments<number>): Promise<void>;
  read(): Promise<Judgments<number>>; // another shape: a JudgmentsFileError
}

// Makes the folder of a file that a power loss must not take (judgments, a run,
// a check, an agreement, the record of a decision), and syncs the parent of
// each folder that it made: a power loss does not take a new one back.
export function makeDurableFolder(path: string): Promise<void>;

// One JSON line for the judging, with the id and the judge of each route, then
// one for each reply.
export class JudgmentsJournal {
  constructor(path: string);
  // What a process that died left; undefined when it got no reply. A damaged
  // line: a CorruptJournalError of @zukhruf/journal, with the path and the
  // number of the line.
  earlier(): Promise<EarlierJudging | undefined>;
  // Appends each reply before it asks for the next. The first line goes out
  // with the first reply. A reply is not written again when the journal has
  // one for its query and its document with one of the requests of its prompt.
  keep(judging: {
    readonly prompts: readonly Prompt[];
    readonly judges: readonly [
      Judgments<number>['judge'],
      ...Judgments<number>['judge'][],
    ]; // a reply of a route outside them: a TypeError, and nothing written for it
    readonly replies: AsyncIterable<JudgedReply<number>>;
  }): Promise<void>;
  ended(): Promise<void>; // deletes the file
}
export type EarlierJudging = {
  readonly requests: number; // what it had to send
  readonly answered: number; // the replies in the journal, failed ones too
  readonly judgments: readonly Judgments<number>[]; // one per route that answered, under the ids of the journal
};

export class JudgingRoutes {
  constructor(routes: readonly Pick<Judgments<number>, 'id' | 'judge'>[]);
  // One per route that answered, the first to answer first.
  judgments<G extends number>(
    replies: readonly JudgedReply<G>[],
  ): Judgments<G>[];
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

// The rubric, the routes it sends on and how the model draws its reply.
export type Judge<G extends number = number> = {
  readonly prompt: RubricJudge<G>;
  readonly sending: Sending | LocalBatch; // @zukhruf/batch: WaitForEnd | Failover, or one call for each request
  readonly sampling: Sampling;
  readonly maxOutputTokens?: number; // none: the model's maximum
};

// A LocalBatch is the one route of its judge.
export type JudgeRoute = Route | LocalBatch;
export type JudgedResult = BatchResult & { readonly route: JudgeRoute }; // each RoutedResult of a ProviderBatch is one

export class RoutedJudge<G extends number> {
  constructor(judge: Judge<G>);
  readonly prompt: RubricJudge<G>;
  readonly routes: readonly [JudgeRoute, ...JudgeRoute[]];
  // One per route, in their order: its model, the judge's sampling, and
  // settings { providerOptions?, maxOutputTokens? } with an absent key left out.
  readonly models: readonly [JudgeModel, ...JudgeModel[]];
  // The same, each with the prompt id of the rubric.
  readonly judges: readonly [Judgments<G>['judge'], ...Judgments<G>['judge'][]];
  prompts(
    topics: Topics<JudgedQuery>,
    pairs: readonly Pair[],
  ): Promise<Prompt[]>;
  // The input of either batch: a fixed sampling sends no temperature.
  options(
    prompts: readonly Prompt[],
    signal: AbortSignal | undefined,
  ): BatchOptions;
  // RubricJudge.judged on the judge's routes.
  judged(
    prompts: readonly Prompt[],
    results: AsyncIterable<JudgedResult>,
  ): AsyncGenerator<JudgedReply<G>, void, undefined>;
}

// Any judge's judgments fill: a grade that is not one of G is a changed pair.
// judgeTopics are the texts that the judge reads, which its prompts are rendered
// from: the collection itself, or other texts of its queries and documents.
export class HoleFilling<G extends number> {
  constructor(judge: Pick<RoutedJudge<G>, 'prompt' | 'models'>); // the judge that grades the holes now, on the model of each of its routes
  // A graded collection: its people's grades, and each judge's grade of a
  // hole on its scale.
  fill(
    collection: JudgedCollection, // { collection: TestCollection<JudgedQuery>, scale: GradeScale, judgeTopics: Topics<JudgedQuery> }
    judgments: readonly Judgments<number>[],
  ): Promise<Filled>; // { qrels, outside, changed }
  // Topics that no one graded: each judge's grade as given, none before the
  // first judging, which Qrels refuses, so a map.
  fill(
    topics: UngradedTopics, // { topics: Topics<JudgedQuery>, judgeTopics: Topics<JudgedQuery> }
    judgments: readonly Judgments<number>[],
  ): Promise<FilledTopics<G>>; // { grades, outside, changed }; a TestCollection as topics: a TypeError
}

// The topics' queries that the grades judge, with the grades as their qrels.
export function gradedCollection<Q>(
  topics: Topics<Q>,
  grades: FilledTopics<number>['grades'],
): TestCollection<Q>;

export class JudgeCheck<G extends number> {
  constructor(judge: Pick<RoutedJudge<G>, 'prompt' | 'models'>);
  // The prompts of the pairs, less each that a check holds a grade of with
  // the request the judge sends now; two checks that hold one pair: a TypeError.
  unchecked(
    judgeTopics: Topics<JudgedQuery>, // the texts that the judge reads
    pairs: readonly Pair[],
    checks: readonly Judgments<number>[],
  ): Promise<Prompt[]>;
  // A graded collection whose people gave a grade off the judge: a
  // GradesOffJudgeError. A binary one whose people gave a grade other than 0
  // or 1: a RangeError.
  agreement(
    collection: JudgedCollection,
    checks: readonly Judgments<number>[],
    ranking: Ranking,
  ): Promise<Agreement>; // of the pairs that a check holds, which can be a part
}
export const rankingFloor = 5; // fewer systems give no tau
export type Ranking =
  | { readonly kind: 'too-few'; readonly systems: readonly string[] }
  | {
      readonly kind: 'ranked';
      readonly runs: readonly Run[];
      readonly measures: readonly Measure[];
    };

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
  GradesByQuery, // query → document → grade
  UnfilledPairs, // { outside, changed }
  OutsidePair,
  ChangedPair,
  Agreement,
  HumanAgreement,
  ConfusionMatrix,
  ByRelevanceLevel,
  BothClassesRates,
  OneClassRate,
  RankingAgreement,
  MeasureTau,
};
```

## Documentation

**Recipes**

- [Judge the pool](./docs/recipes/judge-the-pool.md)
- [Fill the holes](./docs/recipes/fill-the-holes.md)

**Decisions**

- [ADR 0001](./docs/adr/0001-the-pool-and-the-filled-qrels-are-plain-qrels-json-files.md): the pool and the filled qrels are plain qrels JSON files.
- [ADR 0002](./docs/adr/0002-a-judge-is-a-rubric-a-template-and-its-grades.md): a judge is a rubric, a template and its grades.
- [ADR 0003](./docs/adr/0003-a-judge-declares-its-sampling-and-each-grade-keeps-its-rationale.md): a judge declares its sampling, and each grade keeps its rationale.
- [ADR 0004](./docs/adr/0004-a-judge-sends-on-its-routes-and-the-judge-check-is-the-assessors.md): a judge sends on its routes, and the judge check is the assessor's.

**Copied code**

- [Code copied from agent-plugin's memory-curator eval](./docs/copied-from-memory-curator.md)
