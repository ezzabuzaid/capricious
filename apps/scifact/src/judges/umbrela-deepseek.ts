import { OpenRouterBatch } from '@zukhruf/batch/openrouter';

import { UmbrelaJudge } from '@capricious/assessor';
import type { Judge } from '@capricious/cli';

export default {
  prompt: new UmbrelaJudge(),
  // Morph runs this model's batches at 0.036/0.15 per 1M tokens; Together,
  // the cheapest, failed every batch on 2026-12-12 (#7991).
  provider: new OpenRouterBatch({ provider: { only: ['morph'] } }),
  model: 'deepseek/deepseek-v4.1-flash-1017:batch',
  // The reply is { "score": n } after its reasoning: in the 277-pair judge
  // check of 2026-12-12 the reasoning took 203 tokens at the median and 652
  // at the 95th percentile, and 6 requests spent all of a 1,024-token limit
  // on it (finish_reason length) and gave no score.
  maxOutputTokens: 4096,
} satisfies Judge;
