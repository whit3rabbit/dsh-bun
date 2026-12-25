/** Tool parameter contributions reach the provider without changing the declared schemas. */

import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { createDeveloperMessage, createMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ToolSchema } from '@deepseek-ai/dsh-llm'
import * as PiAi from '../src/index.ts'
import { assemble } from './assemble.ts'
import { closeMockServers, mockServer, textEvents } from './mock-server.ts'

afterEach(async () => {
  await closeMockServers()
  vi.unstubAllEnvs()
})

const parameters = Object.freeze({ type: 'object', properties: Object.freeze({ value: Object.freeze({ type: ['string', 'null'] }) }) })
const read: ToolSchema = { name: 'read', description: 'Read a file', parameters }
const search: ToolSchema = { name: 'search', description: 'Search files', parameters }
const user = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Go' }] })

async function harness(baseURL: string): Promise<Context> {
  vi.stubEnv('PI_TOOL_PARAMETERS_KEY', 'fixture-key')
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(PiAi, { providers: {
    gateway: { apiKeyEnv: 'PI_TOOL_PARAMETERS_KEY', api: 'openai-completions', baseURL, models: [{ id: 'm' }] },
    moonshotai: { apiKeyEnv: 'PI_TOOL_PARAMETERS_KEY', baseURL },
  } })
  return ctx
}

it('sends declared schemas without a listener, adapted ones with listeners, and declared ones after disposal', async () => {
  const server = await mockServer(Array.from({ length: 3 }, () => ({ events: textEvents })))
  const ctx = await harness(server.url)
  const send = () => assemble(ctx, { provider: 'gateway', model: 'm', messages: [user], tools: [read] })
  await send()
  const seen: PiAi.PiAiToolParametersContext[] = []
  const remove = ctx.on('llm-pi-ai/tool-parameters', (request, declared, next) => {
    seen.push(request)
    expect(Object.isFrozen(request)).toBe(true)
    expect(declared).toBe(parameters)
    return { ...next(), title: 'outer' }
  })
  const removeInner = ctx.on('llm-pi-ai/tool-parameters', (_request, _declared, next) => ({ ...next(), title: 'inner', $comment: 'inner' }))
  await send()
  remove()
  removeInner()
  await send()
  expect(seen).toEqual([{ provider: 'gateway', model: 'm', api: 'openai-completions', baseURL: server.url }])
  const sent = server.requests.map(request => (request as { tools: { function: { parameters: unknown } }[] }).tools[0]?.function.parameters)
  expect(sent).toEqual([parameters, { ...parameters, title: 'outer', $comment: 'inner' }, parameters])
})

it('adapts a tool that the conversation adds later', async () => {
  const server = await mockServer([{ events: textEvents }])
  const ctx = await harness(server.url)
  ctx.on('llm-pi-ai/tool-parameters', (_request, _declared, next) => ({ ...next(), title: 'adapted' }))
  const addition = createDeveloperMessage({ source: { kind: 'tool-registry' }, content: [{ type: 'tool-addition', toolName: search.name }] })
  const result = await assemble(ctx, {
    provider: 'moonshotai', model: 'kimi-k3', tools: [read, search],
    messages: [createMessage({ role: 'system', source: { kind: 'system-prompt' }, content: [{ type: 'text', text: 'System' }] }), user, addition],
    toolHistory: { tools: [read], updates: [{ messageId: addition.id, additions: [search] }] },
  })
  expect(result.finish).toEqual({ kind: 'stop' })
  const { tools, ...rest } = server.requests[0] as { tools: unknown[] }
  // The route declares only the first tool up front; the second one arrives in the history.
  expect(tools).toHaveLength(1)
  const request = JSON.stringify({ tools, ...rest })
  expect(request.match(/"name":"(?:read|search)"/gu)).toHaveLength(2)
  expect(request.match(/"title":"adapted"/gu)).toHaveLength(2)
})

it.each([['Error', new Error('fixture failure')], ['non-Error', 'fixture failure']])('names the tool and sends nothing when a listener throws a %s', async (_kind, thrown) => {
  const server = await mockServer([])
  const ctx = await harness(server.url)
  ctx.on('llm-pi-ai/tool-parameters', () => { throw thrown })
  const result = await assemble(ctx, { provider: 'gateway', model: 'm', messages: [user], tools: [read] })
  expect(result.finish).toMatchObject({ kind: 'error', failure: {
    code: 'INVALID_REQUEST', message: 'pi-ai tool parameter preparation failed for tool "read": fixture failure',
  } })
  expect(server.requests).toHaveLength(0)
})
