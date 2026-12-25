/**
 * Output room pi-ai leaves in a nearly full context window.
 *
 * pi-ai lowers every output cap to the room its own, high input estimate
 * leaves, down to a single token. That cuts off the reply, and also the
 * compaction summary that would free the window.
 *
 * @module dsh-llm-pi-ai/output-room
 */

import type { Api, Context, Model } from '@earendil-works/pi-ai'
import { clampMaxTokensToContext } from '@earendil-works/pi-ai/api/simple-options'
import { estimateContextTokens } from '@earendil-works/pi-ai/utils/estimate'
import { normalizeContext } from '@earendil-works/pi-ai/utils/transcript'
import { fitOutputCap } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'

/** Smallest output kept, as one part in this many of the window. */
const MIN_OUTPUT_WINDOW_SHARE = 8

/** Largest value of that minimum. */
const MIN_OUTPUT_TOKENS = 16_384

/** Margin pi-ai holds back between its input estimate and the window. */
const PI_AI_MARGIN_TOKENS = 4_096

/**
 * Keep a usable output cap when pi-ai's estimate leaves almost none.
 *
 * The cap stays within the room `LlmRuntime` computes. pi-ai accepts no
 * minimum, so the returned model declares the window that yields the cap.
 * @param model - model the request resolves to.
 * @param context - converted request, which pi-ai estimates.
 * @param options - the same request as `LlmRuntime` sent it.
 * @returns the model unchanged when pi-ai leaves enough output, or a copy with a larger `contextWindow` for this call.
 */
export function withOutputRoom(model: Model<Api>, context: Context, options: GenerateOptions): Model<Api> {
  const maxTokens = options.maxTokens ?? model.maxTokens
  const fitted = fitOutputCap({ ...options, maxTokens }, model.contextWindow) ?? maxTokens
  const minimum = Math.min(fitted, MIN_OUTPUT_TOKENS, Math.floor(model.contextWindow / MIN_OUTPUT_WINDOW_SHARE))
  // The estimate covers the system prompt and tools only in the normalized form.
  const transcript = normalizeContext(context)
  if (clampMaxTokensToContext(model, transcript, maxTokens) >= minimum) return model
  return { ...model, contextWindow: estimateContextTokens(transcript).tokens + PI_AI_MARGIN_TOKENS + minimum }
}
