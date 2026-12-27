import type { BatchOptions, BatchRequest } from '@zukhruf/batch';

import type { Pair, Topics } from '@capricious/collections';

import type { Judge, JudgeRoute, JudgedResult } from './judge.ts';
import type { JudgedReply } from './judged-reply.ts';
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
  // In the order of the judge's sending; a LocalBatch is the one route of its
  // judge.
  readonly routes: readonly [JudgeRoute, ...JudgeRoute[]];
  // The model, its sampling and the settings that each route of the judge's
  // sending sends the batch with, in the order of the routes, as each grade's
  // request and the judgments file hold them.
  readonly models: readonly [JudgeModel, ...JudgeModel[]];
  // The judge on each route, in the order of the routes, as a judgments names
  // it.
  readonly judges: readonly [Judgments<G>['judge'], ...Judgments<G>['judge'][]];
  readonly #judge: Judge<G>;

  constructor(judge: Judge<G>) {
    const { sending } = judge;
    // Not by class: a judge's file and this package can resolve two copies of
    // @zukhruf/batch, whose classes differ.
    this.routes = 'routes' in sending ? sending.routes : [sending];
    const [first, ...more] = this.routes;
    this.prompt = judge.prompt;
    this.models = [
      routeModel(judge, first),
      ...more.map((route) => routeModel(judge, route)),
    ];
    const { prompt } = judge.prompt;
    const [model, ...others] = this.models;
    this.judges = [
      { ...model, prompt },
      ...others.map((other) => ({ ...other, prompt })),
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

  // One reply for each of results, as it arrives.
  judged(
    prompts: readonly Prompt[],
    results: AsyncIterable<JudgedResult>,
  ): AsyncGenerator<JudgedReply<G>, void, undefined> {
    return this.prompt.judged(prompts, this.routes, results);
  }
}

function routeModel(judge: Judge, route: JudgeRoute): JudgeModel {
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
