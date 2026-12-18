import { randomUUID } from 'node:crypto';

import type {
  BatchOptions,
  BatchRequest,
  Route,
  RoutedResult,
} from '@zukhruf/batch';
import type { Pair, Topics } from '@zukhruf/evals/ranking';

import type { Judge } from './judge.ts';
import type { Judgments } from './judgments.ts';
import type {
  JudgeModel,
  JudgedQuery,
  Prompt,
  RubricJudge,
  Sampling,
} from './rubric-judge.ts';

// A judge on the routes of its sending (ADR 0004). Its requests name no model
// or provider options of their own, so each route sends its own: a grade's
// request holds what its route sent, and the batch sends what the requests
// hold (ADR 0003).
export class RoutedJudge<G extends number> {
  readonly prompt: RubricJudge<G>;
  // The model, its sampling and the settings that each route of the judge's
  // sending sends the batch with, in the order of the routes, as each grade's
  // request and the judgments file hold them.
  readonly models: readonly [JudgeModel, ...JudgeModel[]];
  readonly #judge: Judge<G>;

  constructor(judge: Judge<G>) {
    const [first, ...more] = judge.sending.routes;
    this.prompt = judge.prompt;
    this.models = [
      routeModel(judge, first),
      ...more.map((route) => routeModel(judge, route)),
    ];
    this.#judge = judge;
  }

  prompts(
    topics: Topics<JudgedQuery>,
    pairs: readonly Pair[],
  ): Promise<Prompt[]> {
    return this.prompt.prompts(topics, pairs, this.models);
  }

  // The batch's input: each prompt with the judge's maxOutputTokens and its
  // sampling's temperature and seed.
  options(
    prompts: readonly Prompt[],
    signal: AbortSignal | undefined,
  ): BatchOptions {
    const { maxOutputTokens, sampling } = this.#judge;
    return {
      requests: prompts.map(({ id, prompt }) => ({
        id,
        type: 'text',
        prompt,
        maxOutputTokens,
        ...callSampling(sampling),
      })),
      output: this.prompt.output,
      signal,
    };
  }

  // One judgments of each route that answered: a file holds the grades of
  // one route, as it names the model and the settings they were sent with.
  async judgments(
    prompts: readonly Prompt[],
    results: AsyncIterable<RoutedResult>,
  ): Promise<readonly Judgments<G>[]> {
    const { routes } = this.#judge.sending;
    const graded = await this.prompt.read(prompts, routes, results);
    return graded
      .entries()
      .map(([route, grades]) => {
        const model = this.models[routes.indexOf(route)];
        if (model === undefined)
          throw new TypeError(
            `The judge's grades name a route of ${route.model} that its sending does not have`,
          );
        return {
          id: randomUUID(),
          judge: { ...model, prompt: this.prompt.prompt },
          ...grades,
        };
      })
      .toArray();
  }
}

function routeModel(judge: Judge<number>, route: Route): JudgeModel {
  const { providerOptions } = route;
  const { maxOutputTokens } = judge;
  return {
    model: route.model,
    sampling: judge.sampling,
    settings: {
      ...(providerOptions === undefined ? {} : { providerOptions }),
      ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    },
  };
}

// A fixed sampling sends no temperature: a model that refuses one, such as
// claude-haiku-5-5, would drop it with a warning while every request claimed
// it.
function callSampling(
  sampling: Sampling,
): Pick<BatchRequest, 'temperature' | 'seed'> {
  switch (sampling.kind) {
    case 'temperature': {
      const { temperature, seed } = sampling;
      return seed === undefined ? { temperature } : { temperature, seed };
    }
    case 'fixed':
      return {};
  }
}
