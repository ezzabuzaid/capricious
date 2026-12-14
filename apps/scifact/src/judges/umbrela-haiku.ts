import { anthropic } from '@ai-sdk/anthropic';
import { AnthropicTokenCounter } from '@zukhruf/batch/anthropic';

import { UmbrelaJudge } from '@capricious/assessor';
import type { Judge } from '@capricious/cli';

export default {
  prompt: new UmbrelaJudge(),
  provider: anthropic.experimental_batch(),
  model: 'claude-haiku-5-5',
  providerOptions: { anthropic: { effort: 'low' } },
  // The reply is { "score": n } after Haiku's adaptive thinking at low
  // effort; the default would be the model's 128,000.
  maxOutputTokens: 4096,
  counter: new AnthropicTokenCounter(),
} satisfies Judge;
