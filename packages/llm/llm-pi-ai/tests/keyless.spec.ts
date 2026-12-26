/** A keyless route reaches servers that accept a request without a key and refuse one with a wrong key. */

import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { userAgent } from '@deepseek-ai/dsh-llm'
import { assertServiceable, resolveProfiles, type PiAiProviderProfile } from '../src/config.ts'
import * as PiAi from '../src/index.ts'
import { assemble } from './assemble.ts'
import { anthropicTextEvents, closeMockServers, mockServer, textEvents } from './mock-server.ts'

const KEY_HEADERS = ['authorization', 'x-api-key', 'x-goog-api-key']

afterEach(async () => {
  await closeMockServers()
  vi.unstubAllEnvs()
})

async function harness(provider: string, profile: PiAiProviderProfile): Promise<Context> {
  // Keys that belong to other services and must never reach a keyless server.
  for (const name of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_OAUTH_TOKEN', 'GEMINI_API_KEY']) {
    vi.stubEnv(name, 'ambient-secret')
  }
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(PiAi, { providers: { [provider]: profile } })
  return ctx
}

const responsesEvents = [
  { type: 'response.created', response: { id: 'r' } },
  { type: 'response.completed', response: { id: 'r', status: 'completed', output: [], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
].map(event => JSON.stringify(event))

describe('a keyless route', () => {
  it.each([
    ['local', 'openai-completions', textEvents],
    ['local', 'openai-responses', responsesEvents],
    ['local', 'anthropic-messages', anthropicTextEvents],
    // Routes pi-ai knows would otherwise find the key in the environment.
    ['openai', 'openai-responses', responsesEvents],
    ['anthropic', 'anthropic-messages', anthropicTextEvents],
  ] as const)('sends no key for %s over %s', async (provider, api, events) => {
    const server = await mockServer([{ events: [...events] }])
    const ctx = await harness(provider, { keyless: true, api, baseURL: server.url, models: [{ id: 'm' }] })
    await assemble(ctx, { provider, model: 'm', messages: [] })
    expect(server.headers).toHaveLength(1)
    for (const name of KEY_HEADERS) expect(server.headers[0]).not.toHaveProperty(name)
    expect(JSON.stringify(server.headers[0])).not.toMatch(/ambient-secret|unused/)
    expect(server.headers[0]?.['user-agent']).toBe(userAgent())
  })

  it('keeps a key header that the deployment configured', async () => {
    const server = await mockServer([{ events: textEvents }])
    const ctx = await harness('local', {
      keyless: true, api: 'openai-completions', baseURL: server.url, models: [{ id: 'm' }], headers: { Authorization: 'Basic own' },
    })
    await assemble(ctx, { provider: 'local', model: 'm', messages: [] })
    expect(server.headers[0]?.authorization).toBe('Basic own')
  })

  it('lists its models, and asks the endpoint for more without a key', async () => {
    const server = await mockServer([{ body: JSON.stringify({ data: [{ id: 'found' }] }) }])
    const ctx = await harness('local', { keyless: true, api: 'openai-completions', baseURL: server.url, models: [{ id: 'm' }] })
    expect((await ctx.llm.listModels('local')).map(model => model.id)).toEqual(['m'])
    const found = await ctx.llm.discoverModels('llm-pi-ai', { provider: 'local', baseURL: server.url, api: 'openai-completions' })
    expect(found.map(model => model.id)).toEqual(['found'])
    for (const name of KEY_HEADERS) expect(server.headers[0]).not.toHaveProperty(name)
  })
})

describe('keyless configuration', () => {
  const route = { api: 'openai-completions', baseURL: 'https://acme.test', models: [{ id: 'm' }] }

  it('refuses a key beside it, and accepts false', () => {
    expect(() => { assertServiceable({ providers: { acme: { ...route, keyless: true, apiKeyEnv: 'ACME_KEY' } } }) })
      .toThrow(/sets both keyless and apiKeyEnv/)
    expect(() => { assertServiceable({ providers: { acme: { ...route, keyless: false, apiKeyEnv: 'ACME_KEY' } } }) }).not.toThrow()
  })

  it.each([
    ['a declared Gemini route', 'acme', { ...route, api: 'google-generative-ai' }],
    ['the installed Gemini catalog', 'google', {}],
    ['a catalog client with another sign-in', 'amazon-bedrock', {}],
  ])('refuses %s, whose client always sends a key', (_name, provider, profile) => {
    expect(() => { assertServiceable({ providers: { [provider]: { ...profile, keyless: true } } }) }).toThrow(/cannot be keyless/)
  })

  it('keeps other routes working beside a stored route it refuses', () => {
    const profiles = resolveProfiles({ bad: { ...route, keyless: true, apiKeyEnv: 'ACME_KEY' }, good: route }, 'deferred')
    expect(profiles.get('bad')).toMatchObject({ catalogError: expect.stringContaining('sets both') as string })
    expect(profiles.get('bad')?.piProvider).toBeUndefined()
    expect(profiles.get('good')?.piProvider).toBeDefined()
  })
})
