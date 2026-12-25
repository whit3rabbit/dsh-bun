/** Request metadata exposed to contributors of pi-ai transport headers and tool parameter schemas. */

import type { GenerateOptions } from '@deepseek-ai/dsh-llm'

/** Model-hidden routing metadata from the exact prepared adapter call. */
export interface PiAiRequestHeaderContext extends Readonly<Pick<GenerateOptions<string>,
  'provider' | 'model' | 'sessionId' | 'purpose'>> {
  /** Resolved endpoint of the model selected for this call. */
  readonly baseURL: string
}

/** Routing metadata of the prepared call whose tool parameter schemas are being sent. */
export interface PiAiToolParametersContext extends Readonly<Pick<GenerateOptions<string>, 'provider' | 'model'>> {
  /** Wire protocol of the selected model, such as `openai-completions`. */
  readonly api: string
  /** Resolved endpoint of the model selected for this call. */
  readonly baseURL: string
}
