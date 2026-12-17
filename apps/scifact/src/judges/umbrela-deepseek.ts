import { Failover, NoNewCompletedFor, Route } from '@zukhruf/batch';
import { OpenRouterBatch } from '@zukhruf/batch/openrouter';

import { UmbrelaJudge } from '@capricious/assessor';
import type { Judge } from '@capricious/cli';

// The one model on each provider that OpenRouter's batch API is pinned to.
function route(provider: string): Route {
  return new Route({
    api: new OpenRouterBatch({ provider: { only: [provider] } }),
    model: 'deepseek/deepseek-v4.1-flash-1017:batch',
  });
}

export default {
  prompt: new UmbrelaJudge(),
  // Morph runs this model's batches at 0.036/0.15 per 1M tokens; Together,
  // the cheapest, failed every batch on 2026-12-12 (#7991). Morph stalled on
  // 2026-12-16/17 (#9062), so a batch whose completed count does not rise for
  // 60 minutes sends its pairs with no answer yet to Ambient, then to Sail
  // Research: the slowest healthy Morph run kept completing requests for 333
  // minutes, never an hour with no new one, so a stall is no new completed
  // request, not a slow batch.
  sending: new Failover(
    [route('morph'), route('ambient'), route('sail-research')],
    new NoNewCompletedFor(60 * 60_000),
  ),
  // UMBRELA's temperature. Morph takes temperature and seed for this model
  // (OpenRouter's endpoints list, 2026-12-16); UMBRELA sends no seed.
  sampling: { kind: 'temperature', temperature: 0 },
  // The reply is { "rationale": "…", "score": n } after its reasoning: in the
  // 277-pair judge check of 2026-12-12 the reasoning took 203 tokens at the
  // median and 652 at the 95th percentile, and 6 requests spent all of a
  // 1,024-token limit on it (finish_reason length) and gave no score.
  maxOutputTokens: 4096,
} satisfies Judge;
