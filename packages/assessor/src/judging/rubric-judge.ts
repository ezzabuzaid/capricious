import { hash } from 'node:crypto';

import type { BatchResult } from '@zukhruf/batch';
import type { Pair, Topics } from '@zukhruf/evals/ranking';
import { Output, tokenUsage } from 'ai';
import { z } from 'zod';

// The grades that a judge may give, least first: whole numbers of 0 or more,
// as a qrels holds them, since a pool marks a hole with -1. G is their union,
// such as 0 | 1 | 2, so a grade the judge cannot give does not type-check.
export type JudgeGrades<G extends number> = readonly [G, ...G[]];

// A query as the judge reads it: a string, or a host's record whose query is
// its information need (@zukhruf/retrieval's QueryBundle, ADR 0013). The
// judge renders the need alone, so a string query's prompt is the prompt of
// its record { query } too.
export type JudgedQuery = string | { readonly query: string };

// How the model draws its reply (ADR 0003): at a temperature the judge sends,
// as UMBRELA sends 0, with a seed where the provider takes one; or fixed by a
// model that refuses a temperature, as a reasoning model does. No seed is a
// state of its own: the provider draws its own.
export type Sampling =
  | {
      readonly kind: 'temperature';
      readonly temperature: number;
      readonly seed?: number;
    }
  | { readonly kind: 'fixed' };

// The model that a judge's prompts are sent to, its sampling and the other
// settings it is sent them with, as a judgments file records them.
export type JudgeModel = {
  readonly model: string;
  readonly sampling: Sampling;
  readonly settings: Readonly<Record<string, unknown>>;
};

// The prompt of one pair as the judge sends it. request is the SHA-256 of the
// whole batch request, "sha256:<hex>": the model, its sampling, its settings
// and the prompt, the judge's template, which its prompt id names, with the
// query's information need and the passage's text in it. A grade keeps it, so
// it holds for a collection only while the collection and the judge send the
// same request for its pair.
export type Prompt = {
  readonly id: string;
  readonly query: string;
  readonly document: string;
  readonly prompt: string;
  readonly request: string;
};

// A grade, the request of the prompt it answers, and the judge's rationale:
// what its reply says before the score.
export type Graded<G extends number> = {
  readonly grade: G;
  readonly request: string;
  readonly rationale: string;
};

export type Grades<G extends number> = {
  // query → document → graded
  readonly qrels: ReadonlyMap<string, ReadonlyMap<string, Graded<G>>>;
  readonly failed: readonly {
    readonly query: string;
    readonly document: string;
    readonly request: string;
    readonly reason: string;
  }[];
  // The calls that answered; cost in US dollars, the sum of the cost that
  // @zukhruf/batch gives each answered result.
  readonly usage: {
    readonly calls: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cost: number;
  };
};

// A judge's rubric, as UMBRELA's prompt_file, promptfoo's rubricPrompt and
// DeepEval's G-Eval rubric take one: a template that holds {query} and
// {passage}, and the grades that it asks the model to answer with, as a
// structured { rationale, score } output whose score is one of them. The
// rationale comes first, as autoevals asks for its reasons before its choice,
// so the model writes why before it scores (ADR 0003).
export class RubricJudge<const G extends number> {
  // "sha256:<hex>" of the template: names the prompt's text.
  readonly prompt: string;
  readonly grades: JudgeGrades<G>;
  readonly output: Output.Output<{ rationale: string; score: G }>;
  readonly #template: string;
  readonly #answer: z.ZodObject<{
    rationale: z.ZodString;
    score: z.ZodLiteral<G>;
  }>;

  constructor({
    template,
    grades,
  }: {
    readonly template: string;
    readonly grades: JudgeGrades<G>;
  }) {
    const problems = [
      ...['{query}', '{passage}']
        .filter((slot) => !template.includes(slot))
        .map((slot) => `its template has no ${slot}`),
      ...gradeProblems(grades),
    ];
    if (problems.length > 0)
      throw new RangeError(`A RubricJudge is refused: ${problems.join('; ')}`);
    this.prompt = `sha256:${hash('sha256', template, 'hex')}`;
    this.grades = grades;
    this.#template = template;
    this.#answer = z.object({
      rationale: z.string(),
      score: z.literal(grades),
    });
    this.output = Output.object({ schema: this.#answer });
  }

  // Title and text join with a space, as the indexer joins them. The id is
  // the pair's index: Anthropic request ids take only letters, digits, "_"
  // and "-".
  prompts(
    topics: Topics<JudgedQuery>,
    pairs: readonly Pair[],
    { model, sampling, settings }: JudgeModel,
  ): Prompt[] {
    return pairs.map(({ query, document }, index) => {
      const asked = topics.queries.get(query);
      const found = topics.corpus.get(document);
      if (asked === undefined || found === undefined)
        throw new TypeError(
          `The pair of query ${query} and document ${document} is not in the collection's queries and corpus`,
        );
      const need = typeof asked === 'string' ? asked : asked.query;
      const passage = [found.title, found.text].filter(Boolean).join(' ');
      const prompt = this.#render(need, passage);
      return {
        id: String(index),
        query,
        document,
        prompt,
        request: `sha256:${hash('sha256', canonical({ model, sampling, settings, prompt }), 'hex')}`,
      };
    });
  }

  // The prompts that the batch was sent, so each grade keeps the request of
  // the prompt that was paid for. A reply whose score is not one of the
  // grades fails the output, and a reply whose rationale is blank gives no
  // why, so its pair is failed.
  async read(
    prompts: readonly Prompt[],
    results: AsyncIterable<BatchResult>,
  ): Promise<Grades<G>> {
    const sent = new Map(prompts.map((prompt) => [prompt.id, prompt]));
    const qrels = new Map<string, Map<string, Graded<G>>>();
    const failed: Grades<G>['failed'][number][] = [];
    const tokens = tokenUsage();
    let cost = 0;
    for await (const result of results) {
      const prompt = sent.get(result.id);
      if (prompt === undefined)
        throw new TypeError(`No pair has the request id ${result.id}`);
      const { query, document, request } = prompt;
      if (result.status !== 'succeeded') {
        failed.push({
          query,
          document,
          request,
          reason:
            result.status === 'failed' ? result.error.message : result.status,
        });
        continue;
      }
      tokens.record(result.usage);
      cost += result.cost.total_price;
      if (result.outputError !== undefined) {
        failed.push({
          query,
          document,
          request,
          reason: result.outputError.message,
        });
        continue;
      }
      const answer = this.#answer.parse(result.output);
      const rationale = answer.rationale.trim();
      if (rationale === '') {
        failed.push({
          query,
          document,
          request,
          reason: 'the reply gives no rationale',
        });
        continue;
      }
      qrels
        .getOrInsertComputed(query, () => new Map())
        .set(document, { grade: answer.score, request, rationale });
    }
    const { inputTokens, outputTokens } = tokens.totals;
    return {
      qrels,
      failed,
      usage: { calls: tokens.records.length, inputTokens, outputTokens, cost },
    };
  }

  // One pass, so a placeholder inside an inserted text stays as it is; a
  // function replacement, so a "$" in the text is not a replacement pattern.
  #render(query: string, passage: string): string {
    const slots = { query, passage };
    return this.#template.replace(
      /\{(query|passage)\}/g,
      (_, slot: keyof typeof slots) => slots[slot],
    );
  }
}

// Each grade a whole number of 0 or more, given once, in ascending order, so
// the least grade is the first.
function gradeProblems(grades: readonly number[]): string[] {
  if (grades.length === 0) return ['it has no grades'];
  return grades.flatMap((grade, at) => {
    if (!Number.isInteger(grade) || grade < 0)
      return [`its grade ${grade} is not a whole number of 0 or more`];
    if (grades.indexOf(grade) !== at) return [`its grade ${grade} is repeated`];
    const before = grades[at - 1];
    if (before !== undefined && before > grade)
      return [
        `its grade ${grade} comes after ${before}: give the grades least first`,
      ];
    return [];
  });
}

// JSON as a judgments file writes it, with the keys of each object sorted, so
// a request hashes the same whatever order a declaration or a file gives the
// settings in.
function canonical(request: JudgeModel & { readonly prompt: string }): string {
  return JSON.stringify(request, (_, value: unknown) =>
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value).toSorted(([a], [b]) => compareKeys(a, b)),
        )
      : value,
  );
}

function compareKeys(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}
