import type { Sending } from '@zukhruf/batch';

import type { RubricJudge, Sampling } from './rubric-judge.ts';

// A judge: its rubric, the routes it sends on and how the model draws its
// reply. A program runs any judge's grades, so G defaults to number: a judge
// file's own type, such as RubricJudge<0 | 1 | 2 | 3> of an UmbrelaJudge,
// holds the judge's.
export type Judge<G extends number = number> = {
  readonly prompt: RubricJudge<G>;
  // How the batch is sent, of @zukhruf/batch: new WaitForEnd(route) on one
  // route, or new Failover([route, route, ...], stall) that sends the pairs
  // with no answer yet to the next route when an attempt stalls. Each Route
  // is a batch API with its model, its provider options and, where the
  // provider counts tokens, its counter (such as AnthropicTokenCounter of
  // @zukhruf/batch/anthropic). @zukhruf/batch prices each result for the
  // provider and the model of the route that answered it.
  readonly sending: Sending;
  // How the model draws its reply, which each grade's request holds: the
  // temperature (and seed) that the batch sends, as UMBRELA sends 0, or fixed
  // for a model that refuses a temperature, such as Claude with its thinking.
  readonly sampling: Sampling;
  // The most tokens of one reply, thinking included; without it the AI SDK
  // asks for the model's maximum, and an estimate's high cost assumes it.
  readonly maxOutputTokens?: number;
};
