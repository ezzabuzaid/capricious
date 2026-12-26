import type { BatchResult, LocalBatch, Route, Sending } from '@zukhruf/batch';

import type { RubricJudge, Sampling } from './rubric-judge.ts';

// What takes a judge's requests, each with its model and its provider options:
// a route of its batch sending, or its LocalBatch, which is its one route.
export type JudgeRoute = Route | LocalBatch;

// A result with the route of the judge that answered it, as a ProviderBatch
// gives each of its results.
export type JudgedResult = BatchResult & { readonly route: JudgeRoute };

// A judge: its rubric, the routes it sends on and how the model draws its
// reply. A program runs any judge's grades, so G defaults to number: a judge
// file's own type, such as RubricJudge<0 | 1 | 2 | 3> of an UmbrelaJudge,
// holds the judge's.
export type Judge<G extends number = number> = {
  readonly prompt: RubricJudge<G>;
  // How the requests are sent, of @zukhruf/batch: through a batch API, at a
  // batch's price, or one call for each request, at the full price.
  //
  // Through a batch API: new WaitForEnd(route) on one route, or new
  // Failover([route, route, ...], stall) that sends the pairs with no answer
  // yet to the next route when an attempt stalls. Each Route is a batch API
  // with its model, its provider options and, where the provider counts tokens,
  // its counter (such as AnthropicTokenCounter of @zukhruf/batch/anthropic).
  //
  // One call each: new LocalBatch({ provider, model, concurrency }), at most
  // concurrency at once, with provider options and a counter as a Route has
  // them, for a model that no batch API serves.
  //
  // @zukhruf/batch prices each result for the provider and the model that
  // answered it.
  readonly sending: Sending | LocalBatch;
  // How the model draws its reply, which each grade's request holds: the
  // temperature (and seed) that the batch sends, as UMBRELA sends 0, or fixed
  // for a model that refuses a temperature, such as Claude with its thinking.
  readonly sampling: Sampling;
  // The most tokens of one reply, thinking included; without it the AI SDK
  // asks for the model's maximum, and an estimate's high cost assumes it.
  readonly maxOutputTokens?: number;
};
