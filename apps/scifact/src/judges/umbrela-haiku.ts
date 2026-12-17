import { anthropic } from '@ai-sdk/anthropic';
import { Route, WaitForEnd } from '@zukhruf/batch';
import { AnthropicTokenCounter } from '@zukhruf/batch/anthropic';

import { UmbrelaJudge } from '@capricious/assessor';
import type { Judge } from '@capricious/cli';

export default {
  prompt: new UmbrelaJudge(),
  sending: new WaitForEnd(
    new Route({
      api: anthropic.experimental_batch(),
      model: 'claude-haiku-5-5',
      providerOptions: { anthropic: { effort: 'low' } },
      counter: new AnthropicTokenCounter(),
    }),
  ),
  // Haiku 5.5 takes no temperature: @ai-sdk/anthropic 4.0.120 lists its
  // sampling as unsupported and drops a temperature with a warning, and
  // Anthropic takes no seed.
  sampling: { kind: 'fixed' },
  // The reply is { "rationale": "…", "score": n }, after Haiku's adaptive
  // thinking at low effort where it thinks; the default would be the model's
  // 128,000.
  maxOutputTokens: 4096,
} satisfies Judge;
