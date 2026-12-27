import type { Topics } from '@capricious/collections';

import type {
  JudgeModel,
  JudgedQuery,
  Judgments,
  RubricJudge,
} from '../index.ts';

// Gives q1's documents the grades of a test, each with the request that the
// rubric sends the model for its pair from the topics: a grade with any other
// request does not hold.
export class HandJudge<G extends number> {
  readonly #rubric: RubricJudge<G>;

  constructor(rubric: RubricJudge<G>) {
    this.#rubric = rubric;
  }

  async judge(
    topics: Topics<JudgedQuery>,
    model: JudgeModel,
    grades: Readonly<Record<string, G>>,
  ): Promise<Judgments<G>> {
    const prompts = await this.#rubric.prompts(
      topics,
      Object.keys(grades).map((document) => ({ query: 'q1', document })),
      [model],
    );
    return {
      id: 'judgments-1',
      judge: { ...model, prompt: this.#rubric.prompt },
      qrels: new Map([
        [
          'q1',
          new Map(
            prompts.map(({ document, requests: [request] }) => {
              const grade = grades[document];
              if (grade === undefined)
                throw new Error(`The prompt of ${document} has no grade`);
              return [document, { grade, request, rationale: 'a rationale' }];
            }),
          ),
        ],
      ]),
      failed: [],
      usage: { calls: 1, inputTokens: 1, outputTokens: 1, cost: 0 },
    };
  }
}
