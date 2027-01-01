/** Chat Completions endpoints that return thinking as `<think>` text inside the answer. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import LlmRuntime, { createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, Message, StreamChunk, ToolCallId } from '@deepseek-ai/dsh-llm'
import * as LlmPiAi from '@deepseek-ai/dsh-llm-pi-ai'
import { assemble } from './assemble.ts'
import { closeMockServers, mockServer } from './mock-server.ts'

const contexts: Context[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await closeMockServers()
  vi.unstubAllEnvs()
})

type Delta = Record<string, unknown>

function frames(deltas: readonly Delta[], finish = 'stop'): string[] {
  return [
    ...deltas.map(delta => JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })),
    JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: finish }], usage: { prompt_tokens: 3, completion_tokens: 1 } }),
    '[DONE]',
  ]
}

const text = (...parts: string[]): Delta[] => parts.map(content => ({ content }))
const characters = (value: string): string[] => Array.from(value)
const call: Delta = { tool_calls: [{ index: 0, id: 'call_0', type: 'function', function: { name: 'lookup', arguments: '{"key":0}' } }] }
const prompt = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Check.' }] })

async function gateway(...responses: string[][]) {
  vi.stubEnv('INLINE_THINKING_KEY', 'fixture-key')
  const server = await mockServer(responses.map(events => ({ events })))
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.use(LlmRuntime)
  await ctx.use(LlmPiAi, { providers: {
    gateway: { api: 'openai-completions', baseURL: server.url, apiKeyEnv: 'INLINE_THINKING_KEY', models: [{ id: 'model' }, { id: 'other' }] },
  } })
  return { ctx, server }
}

async function blocksOf(deltas: readonly Delta[], finish?: string): Promise<readonly ContentBlock[]> {
  const { ctx } = await gateway(frames(deltas, finish))
  return (await assemble(ctx, { provider: 'gateway', model: 'model', messages: [prompt] })).message.content
}

const reasoning = (value: string) => ({ type: 'reasoning', text: value })
const answer = (value: string) => ({ type: 'text', text: value })

describe('leading <think> text', () => {
  it.each([
    ['in the chunks MiniMax sends', text('', '<think>The user wants', ' a title.', '</think>\n\nUndersta', 'nding Mutexes')],
    ['in one chunk', text('<think>The user wants a title.</think>\n\nUnderstanding Mutexes')],
    ['one character at a time', text(...characters('\n<think>The user wants a title.</think>\n\nUnderstanding Mutexes'))],
  ])('becomes a reasoning block %s', async (_name, deltas) => {
    expect(await blocksOf(deltas)).toEqual([reasoning('The user wants a title.'), answer('Understanding Mutexes')])
  })

  it('streams as reasoning before the closing tag arrives', async () => {
    const { ctx } = await gateway(frames(text('<think>one', ' two', '</think>three')))
    const chunks: StreamChunk[] = []
    for await (const chunk of ctx.llm.stream({ provider: 'gateway', model: 'model', messages: [prompt] })) chunks.push(chunk)
    expect(chunks.filter(chunk => chunk.type !== 'usage' && chunk.type !== 'finish')).toEqual([
      { type: 'block-start', index: 0, blockType: 'reasoning' },
      { type: 'reasoning-delta', index: 0, text: 'one' },
      { type: 'reasoning-delta', index: 0, text: ' two' },
      { type: 'block-end', index: 0, block: reasoning('one two') },
      { type: 'block-start', index: 1, blockType: 'text' },
      { type: 'text-delta', index: 1, text: 'three' },
      { type: 'block-end', index: 1, block: answer('three') },
    ])
  })

  it('stays reasoning when the output ends before the closing tag', async () => {
    expect(await blocksOf(text('<think>still thinking', ' </thi'), 'length')).toEqual([reasoning('still thinking </thi')])
  })

  it('keeps tool calls and later text in the order of the response', async () => {
    expect(await blocksOf([...text('<think>look', '</think>\n\n'), call], 'tool_calls')).toMatchObject([
      reasoning('look'), answer(''), { type: 'tool-call', id: 'call_0', name: 'lookup', arguments: '{"key":0}' },
    ])
    expect(await blocksOf([...text('<think>look'), call, ...text('</think>done')], 'tool_calls')).toMatchObject([
      reasoning('look'), answer('done'), { type: 'tool-call', id: 'call_0' },
    ])
  })
})

describe('a response that fails', () => {
  it.each([
    ['inside the thinking', '<think>look </th', reasoning('look </th')],
    ['before the tag is complete', '<thi', answer('<thi')],
  ])('keeps the text received %s', async (_name, received, block) => {
    // No finish_reason: pi-ai reports the stream as cut off.
    const { ctx } = await gateway([...text(received).map(delta => JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })), '[DONE]'])
    const result = await assemble(ctx, { provider: 'gateway', model: 'model', messages: [prompt] })
    expect(result.finish).toMatchObject({ kind: 'error' })
    expect(result.message.content).toEqual([block])
  })
})

describe('text about <think> tags', () => {
  it.each([
    'Use `<think>` tags.\n<think>example</think>',
    '```xml\n<think>example</think>\n```',
    '`<think>` opens a block.',
    '<thinking>example</thinking>',
    '</think> closes a block.',
    '  \n<thi',
  ])('stays in the answer: %j', async (value) => {
    expect(await blocksOf(text(...characters(value)))).toEqual([answer(value)])
  })

  it('stays in the answer after reasoning the endpoint separated itself', async () => {
    expect(await blocksOf([{ reasoning_content: 'native' }, ...text('<think>example</think> is a tag.')]))
      .toEqual([reasoning('native'), answer('<think>example</think> is a tag.')])
  })

  it('stays in the answer on a line before a tool call', async () => {
    expect(await blocksOf([...text('<thi'), call], 'tool_calls')).toMatchObject([answer('<thi'), { type: 'tool-call' }])
  })
})

describe('replay of inline thinking', () => {
  const raw = '\n<think>look\n</think>\n\nChecking.'

  async function replayed(model: string, deltas: Delta[] = text(...characters(raw))): Promise<unknown> {
    const { ctx, server } = await gateway(frames([...deltas, call], 'tool_calls'), frames(text('done')))
    const first = await assemble(ctx, { provider: 'gateway', model: 'model', messages: [prompt] })
    const history = JSON.parse(JSON.stringify([prompt, first.message])) as Message[]
    const result = createToolResultMessage({ callId: brandString<ToolCallId>('call_0'), isError: false, content: [{ type: 'text', text: 'ok' }] })
    await assemble(ctx, { provider: 'gateway', model, messages: [...history, result] })
    const { messages } = server.requests[1] as { messages: Record<string, unknown>[] }
    return messages.find(message => message['role'] === 'assistant')
  }

  it('sends the same model exactly the text it wrote', async () => {
    expect(await replayed('model')).toMatchObject({ content: raw, tool_calls: [{ id: 'call_0' }] })
  })

  it('sends the same model its thinking when no answer followed', async () => {
    expect(await replayed('model', text('<think>look</think>\n\n'))).toMatchObject({ content: '<think>look</think>\n\n' })
  })

  it('does not send the thinking to another model', async () => {
    expect(await replayed('other')).toMatchObject({ content: 'Checking.', tool_calls: [{ id: 'call_0' }] })
  })
})
