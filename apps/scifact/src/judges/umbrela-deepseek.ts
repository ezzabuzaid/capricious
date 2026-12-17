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
  // Ambient (0.045/0.25 per 1M tokens) first, then Sail Research
  // (0.05/0.15), both fp4. Together, the cheapest, failed every batch on
  // 2026-12-12 (#7991). Morph (fp8) stalled a batch for 21.5 h on 2026-12-16/17
  // (#9062) and then dropped batch mode for this model (a start answered 404
  // "no eligible :batch endpoint", 2026-12-17). A batch whose completed count
  // does not rise for 60 minutes sends its pairs with no answer yet to the
  // next route: our slowest healthy batch kept completing requests for 333
  // minutes, never an hour with no new one, so a stall is no new completed
  // request, not a slow batch.
  sending: new Failover(
    [route('ambient'), route('sail-research')],
    new NoNewCompletedFor(60 * 60_000),
  ),
  // UMBRELA's temperature. Ambient and Sail Research take temperature and seed
  // for this model (OpenRouter's endpoints list, 2026-12-17); UMBRELA sends no
  // seed.
  sampling: { kind: 'temperature', temperature: 0 },
  // The reply is { "rationale": "…", "score": n } after its reasoning: in the
  // 277-pair judge check of 2026-12-12 the reasoning took 203 tokens at the
  // median and 652 at the 95th percentile, and 6 requests spent all of a
  // 1,024-token limit on it (finish_reason length) and gave no score.
  maxOutputTokens: 4096,
} satisfies Judge;
