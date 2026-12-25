/** A nearly full context window still leaves the model room to reply or to write a summary. */

import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import LlmRuntime, { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ReasoningEffortId, ToolSchema } from '@deepseek-ai/dsh-llm'
import * as PiAi from '../src/index.ts'
import { assemble } from './assemble.ts'
import { anthropicTextEvents, closeMockServers, mockServer, textEvents } from './mock-server.ts'

afterEach(async () => {
  await closeMockServers()
  vi.unstubAllEnvs()
})

/** Output cap on the wire for a prompt of `inputTokens`, at the four characters per token the engine assumes. */
async function sentCap(
  contextWindow: number,
  inputTokens: number,
  maxTokens?: number,
  route: { api: 'openai-completions' | 'anthropic-messages'; effort?: string } = { api: 'openai-completions' },
  system?: string,
  tools?: ToolSchema[],
): Promise<{ cap: number; budget: number | undefined }> {
  vi.stubEnv('PI_OUTPUT_ROOM_KEY', 'fixture-key')
  const server = await mockServer([{ events: route.api === 'openai-completions' ? textEvents : anthropicTextEvents }])
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(PiAi, { providers: { gateway: {
    apiKeyEnv: 'PI_OUTPUT_ROOM_KEY', api: route.api, baseURL: server.url,
    models: [{ id: 'm', contextWindow, ...route.effort === undefined ? {} : { reasoningEfforts: { high: 'high' } } }],
  } } })
  const result = await assemble(ctx, {
    provider: 'gateway', model: 'm',
    messages: [createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'word'.repeat(inputTokens) }] })],
    ...system === undefined ? {} : { system },
    ...tools === undefined ? {} : { tools },
    ...maxTokens === undefined ? {} : { maxTokens },
    ...route.effort === undefined ? {} : { reasoningEffort: brandString<ReasoningEffortId>(route.effort) },
  })
  expect(result.finish).toEqual({ kind: 'stop' })
  const sent = server.requests[0] as { max_tokens?: number; max_completion_tokens?: number; thinking?: { budget_tokens?: number } }
  return { cap: sent.max_tokens ?? sent.max_completion_tokens ?? Number.NaN, budget: sent.thinking?.budget_tokens }
}

it.each([
  // At the default compaction threshold, and past it, pi-ai alone would leave little or 1 token.
  // Below the full minimum, three quarters of the room is kept.
  [32_768, 26_214, 4_096],
  [32_768, 28_500, 3_195],
  [128_000, 102_400, 16_000],
  [128_000, 112_300, 11_769],
  [200_000, 175_000, 16_384],
  // No room at all: the smallest cap LlmRuntime sends.
  [32_768, 33_000, 1_024],
])('window %i with %i input tokens keeps %i output tokens', async (window, input, cap) => {
  expect((await sentCap(window, input)).cap).toBe(cap)
  expect((await sentCap(window, input, 65_536)).cap).toBe(cap)
})

it('counts the system prompt and tools as input', async () => {
  const tool: ToolSchema = { name: 'read', description: 'word'.repeat(8_000), parameters: { type: 'object', properties: {} } }
  const { cap } = await sentCap(32_768, 10_214, undefined, undefined, 'word'.repeat(8_000), [tool])
  expect(cap).toBe(4_096)
})

it('never raises a lower configured cap', async () => {
  expect((await sentCap(32_768, 26_214, 500)).cap).toBe(500)
})

it('leaves the cap to pi-ai while its margin leaves enough', async () => {
  // pi-ai counts 80,000 tokens, at 3.5 characters each, and holds back another 15%.
  expect((await sentCap(128_000, 70_000)).cap).toBe(36_000)
  expect((await sentCap(1_000_000, 400_000, 64_000)).cap).toBe(64_000)
})

it('fits a thinking budget inside the kept output', async () => {
  const { cap, budget } = await sentCap(32_768, 26_214, undefined, { api: 'anthropic-messages', effort: 'high' })
  expect(cap).toBe(4_096)
  expect(budget).toBe(3_072)
})
