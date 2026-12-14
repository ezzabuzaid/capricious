// The AI SDK's telemetry, registered once in each thread that builds a system
// and answers its queries, records every model call that an AI SDK function
// makes into its call scope (call-scope.ts): the query whose answer made it,
// or the build. A host writes nothing. The capture cannot see a call made
// outside the AI SDK's functions, nor one whose function passes its own
// telemetry integrations or isEnabled: false.
import { ModelPrices, UnknownPriceError } from '@zukhruf/batch';
import type { ModelCall, Usage } from '@zukhruf/evals';
import {
  type EmbeddingModelUsage,
  type LanguageModelUsage,
  type Telemetry,
  registerTelemetry,
} from 'ai';

import { recordCall } from './call-scope.ts';

// The standard price: a run calls its models one by one, never in a batch.
const prices = new ModelPrices({});

// The thread's one capture: registerTelemetry adds each integration it is
// given, so a second registration would record each call twice.
const capture = { registered: false };

// Registers the capture in this thread; a second call adds nothing.
export function recordModelCalls(): void {
  if (capture.registered) return;
  capture.registered = true;
  registerTelemetry(modelCallTelemetry());
}

function modelCallTelemetry(): Telemetry {
  // An embedding, a reranking, a decision or an extraction end event carries
  // no time, so the call's ms run from its start event to its end event, both
  // of which the AI SDK fires around the one provider call; keyed by the id
  // that the two events share.
  const started = new Map<string, number>();
  const start = (id: string): void => {
    started.set(id, performance.now());
  };
  const elapsed = (id: string): number => {
    const at = started.get(id);
    if (at === undefined)
      throw new Error(`the AI SDK ended model call ${id}, which never started`);
    started.delete(id);
    return performance.now() - at;
  };
  return {
    onLanguageModelCallEnd: ({ provider, modelId, usage, performance }) =>
      recordCall({
        replayed: false,
        latencyMs: performance.responseTimeMs,
        requestModel: modelId,
        // The event names the model asked for, not the one that answered.
        responseModel: undefined,
        usage: languageUsage(provider, modelId, usage),
      }),
    onEmbedStart: ({ embedCallId }) => start(embedCallId),
    onEmbedEnd: ({ embedCallId, provider, modelId, usage }) =>
      recordCall({
        replayed: false,
        latencyMs: elapsed(embedCallId),
        requestModel: modelId,
        responseModel: undefined,
        usage: embeddingUsage(provider, modelId, usage),
      }),
    onRerankStart: ({ callId }) => start(callId),
    // A reranking reports no usage, so its tokens and its price are unknown.
    onRerankEnd: ({ callId, modelId }) =>
      recordCall({
        replayed: false,
        latencyMs: elapsed(callId),
        requestModel: modelId,
        responseModel: undefined,
        usage: undefined,
      }),
    experimental_onDecisionModelCallStart: ({ callId }) => start(callId),
    experimental_onDecisionModelCallEnd: ({
      callId,
      provider,
      modelId,
      usage,
      response,
    }) =>
      recordCall({
        replayed: false,
        latencyMs: elapsed(callId),
        requestModel: modelId,
        responseModel: response?.modelId,
        usage: partialUsage(provider, modelId, usage),
      }),
    experimental_onExtractionModelCallStart: ({ callId }) => start(callId),
    experimental_onExtractionModelCallEnd: ({
      callId,
      provider,
      modelId,
      usage,
      response,
    }) =>
      recordCall({
        replayed: false,
        latencyMs: elapsed(callId),
        requestModel: modelId,
        responseModel: response?.modelId,
        usage: partialUsage(provider, modelId, usage),
      }),
  };
}

// A language call's tokens, unknown when the provider reports no input or no
// output count. A provider that reports no cache read read nothing from a
// cache.
function languageUsage(
  provider: string,
  model: string,
  usage: LanguageModelUsage,
): Usage | undefined {
  const { inputTokens, outputTokens, inputTokenDetails } = usage;
  if (inputTokens === undefined || outputTokens === undefined) return undefined;
  return {
    input: inputTokens,
    output: outputTokens,
    cachedInput: inputTokenDetails.cacheReadTokens ?? 0,
    cost: cost(provider, model, usage),
  };
}

// An embedding's tokens are all input.
function embeddingUsage(
  provider: string,
  model: string,
  usage: EmbeddingModelUsage,
): Usage {
  return {
    input: usage.tokens,
    output: 0,
    cachedInput: 0,
    cost: cost(provider, model, usage),
  };
}

// A decision's or an extraction's tokens, which the model may leave out.
function partialUsage(
  provider: string,
  model: string,
  usage: { readonly inputTokens?: number; readonly outputTokens?: number } = {},
): Usage | undefined {
  const { inputTokens, outputTokens } = usage;
  if (inputTokens === undefined || outputTokens === undefined) return undefined;
  return languageUsage(provider, model, {
    inputTokens,
    inputTokenDetails: {
      noCacheTokens: undefined,
      cacheReadTokens: undefined,
      cacheWriteTokens: undefined,
    },
    outputTokens,
    outputTokenDetails: { textTokens: undefined, reasoningTokens: undefined },
    totalTokens: inputTokens + outputTokens,
  });
}

// The call's standard price in USD; undefined for a model that genai-prices
// has no price for.
function cost(
  provider: string,
  model: string,
  usage: LanguageModelUsage | EmbeddingModelUsage,
): number | undefined {
  try {
    return prices.cost({ provider, model, usage }).total_price;
  } catch (error) {
    if (error instanceof UnknownPriceError) return undefined;
    throw error;
  }
}
