/** Endpoint drafts: address clean-up, ids, model limits, checks, and the settings edits. */

import { describe, expect, it } from 'vitest'
import {
  UNKNOWN_CONTEXT_WINDOW, acceptsImages, defaultModelEdits, describeModels, endpointEdits, hostOf, keyRefFor,
  normalizeBaseURL, parseTokens, problemsOf, reasons, routeIdFor, withImages, withReasoning, type EndpointDraft,
} from '../src/client/endpoint.ts'

const compatible: EndpointDraft = {
  service: { kind: 'compatible', api: 'openai-completions' },
  name: '', baseURL: 'http://localhost:11434/v1/', key: 'none', models: [{ id: 'llama', contextWindow: 8192 }], defaultModel: '',
}
const hosted: EndpointDraft = { ...compatible, service: { kind: 'catalog', provider: 'openai' }, baseURL: '', models: [] }
const satisfied = { keyOptional: false, needsDefault: false }

describe('normalizeBaseURL', () => {
  it.each([
    ['openai-completions', ' https://a.example/v1/ ', 'https://a.example/v1'],
    ['openai-completions', 'https://a.example/v1/chat/completions', 'https://a.example/v1'],
    ['openai-responses', 'https://a.example/v1/responses', 'https://a.example/v1'],
    ['openai-completions', 'https://a.example/v1/models/', 'https://a.example/v1'],
    ['anthropic-messages', 'https://a.example/v1/messages', 'https://a.example'],
    ['anthropic-messages', 'https://a.example/proxy/v1', 'https://a.example/proxy'],
  ])('keeps the part of an %s address the client library does not add: %s', (api, typed, stored) => {
    expect(normalizeBaseURL(api, typed)).toBe(stored)
  })
})

describe('names', () => {
  it('derives a free route id that can begin an environment-variable name', () => {
    expect(routeIdFor('My Gateway!', [])).toBe('my-gateway')
    expect(routeIdFor('127.0.0.1:8080', [])).toBe('endpoint-127-0-0-1-8080')
    expect(routeIdFor('网关', [])).toBe('endpoint')
    expect(routeIdFor('Gateway', ['gateway', 'gateway-2'])).toBe('gateway-3')
  })

  it('names the key reference after the route', () => {
    expect(keyRefFor('my-gateway')).toBe('MY_GATEWAY_API_KEY')
    expect(keyRefFor('openai')).toBe('OPENAI_API_KEY')
  })

  it('reads the host of an http address only', () => {
    expect(hostOf(' http://localhost:11434/v1')).toBe('localhost:11434')
    expect(hostOf('ftp://a.example')).toBe('')
    expect(hostOf('a.example')).toBe('')
  })
})

describe('describeModels', () => {
  const installed = [{ id: 'claude-sonnet-4-5', contextWindow: 200_000, maxTokens: 64_000, inputModalities: ['text', 'image'] as const }]

  it('fills limits from the installed catalog across vendor prefixes and separators', () => {
    expect(describeModels([{ id: 'anthropic/claude-sonnet-4.5', name: 'Sonnet' }], installed as never)).toEqual([
      { id: 'anthropic/claude-sonnet-4.5', name: 'Sonnet', contextWindow: 200_000, maxTokens: 64_000, input: ['text', 'image'] },
    ])
  })

  it('prefers what the endpoint reports, and writes a visible fallback for an unknown model', () => {
    expect(describeModels([{ id: 'claude-sonnet-4-5', contextWindow: 32_000 }, { id: 'local', name: 'local' }], installed as never)).toEqual([
      { id: 'claude-sonnet-4-5', contextWindow: 32_000, maxTokens: 64_000, input: ['text', 'image'] },
      { id: 'local', contextWindow: UNKNOWN_CONTEXT_WINDOW },
    ])
  })
})

describe('model abilities', () => {
  it('sets image input and reasoning levels both ways', () => {
    const model = { id: 'm' }
    expect(acceptsImages(model)).toBe(false)
    expect(acceptsImages(withImages(model, true))).toBe(true)
    expect(withImages(model, false).input).toEqual(['text'])
    expect(reasons(model)).toBe(false)
    expect(reasons(withReasoning(model, true))).toBe(true)
    expect(withReasoning(model, false).reasoningEfforts).toBe(false)
  })
})

describe('problemsOf', () => {
  it('accepts a complete endpoint and a hosted service with only a key', () => {
    expect(problemsOf(compatible, satisfied)).toEqual([])
    expect(problemsOf(hosted, satisfied)).toEqual([])
  })

  it('names every unmet requirement in form order', () => {
    expect(problemsOf({ ...compatible, baseURL: '', key: '', models: [] }, { keyOptional: false, needsDefault: true }))
      .toEqual(['baseUrlMissing', 'keyMissing', 'modelsMissing', 'defaultMissing'])
    expect(problemsOf({ ...hosted, baseURL: 'localhost:1234' }, satisfied)).toEqual(['baseUrlInvalid'])
  })

  it('accepts an empty key only while the endpoint keeps its sign-in, and refuses a pasted assignment, quotes, or spaces', () => {
    expect(problemsOf({ ...compatible, key: ' ' }, { ...satisfied, keyOptional: true })).toEqual([])
    for (const key of ['OPENAI_API_KEY=sk-1', '"sk-1"', 'sk 1']) expect(problemsOf({ ...compatible, key }, satisfied)).toEqual(['keyInvalid'])
  })
})

describe('parseTokens', () => {
  it.each([
    ['32768', 32_768], ['32,768', 32_768], ['32 768', 32_768], ['128K', 128_000], ['128 k', 128_000], ['1M', 1_000_000],
    ['1.1m', 1_100_000], ['', undefined], ['  ', undefined],
  ])('reads %j as %j', (text, count) => { expect(parseTokens(text)).toBe(count) })

  it.each(['0', '0K', '32.000', '1,5M', '12,34', '-5', '128KB', 'lots', '9'.repeat(20)])('refuses %j', (text) => {
    expect(parseTokens(text)).toBeNaN()
  })

  it('blocks a save while a limit is unreadable', () => {
    for (const limit of ['contextWindow', 'maxTokens']) {
      expect(problemsOf({ ...compatible, models: [{ id: 'm', [limit]: Number.NaN }] }, satisfied)).toEqual(['limitInvalid'])
    }
  })
})

describe('settings edits', () => {
  it('stores a declared endpoint field by field, named after its host', () => {
    const draft = { ...compatible, models: [{ id: 'llama', maxTokens: undefined, compat: { supportsStore: false } }] }
    expect(endpointEdits('local', draft as never, { keyRef: 'LOCAL_API_KEY', wasKeyless: false }, { contextWindow: UNKNOWN_CONTEXT_WINDOW })).toEqual([
      { op: 'set', path: ['providers', 'local', 'apiKeyEnv'], value: 'LOCAL_API_KEY' },
      { op: 'set', path: ['providers', 'local', 'api'], value: 'openai-completions' },
      { op: 'set', path: ['providers', 'local', 'baseURL'], value: 'http://localhost:11434/v1' },
      { op: 'set', path: ['providers', 'local', 'displayName'], value: 'localhost:11434' },
      {
        op: 'set', path: ['providers', 'local', 'models'],
        value: [{ id: 'llama', compat: { supportsStore: false }, contextWindow: UNKNOWN_CONTEXT_WINDOW }],
      },
    ])
  })

  it('records no credential reference for an endpoint that names none', () => {
    expect(endpointEdits('local', compatible, undefined, { contextWindow: UNKNOWN_CONTEXT_WINDOW }).map(edit => edit.path.at(-1))).not.toContain('apiKeyEnv')
  })

  it('leaves a hosted service to its installed address, name, and catalog', () => {
    expect(endpointEdits('openai', hosted, { keyRef: 'OPENAI_API_KEY', wasKeyless: false }, { contextWindow: UNKNOWN_CONTEXT_WINDOW })).toEqual([
      { op: 'set', path: ['providers', 'openai', 'apiKeyEnv'], value: 'OPENAI_API_KEY' },
      { op: 'unset', path: ['providers', 'openai', 'baseURL'] },
      { op: 'unset', path: ['providers', 'openai', 'displayName'] },
      { op: 'unset', path: ['providers', 'openai', 'models'] },
    ])
    expect(endpointEdits('openai', { ...hosted, models: [{ id: 'gpt' }] }, { keyRef: 'K', wasKeyless: false }, { contextWindow: UNKNOWN_CONTEXT_WINDOW }).at(-1)).toMatchObject({ value: [{ id: 'gpt' }] })
  })

  it('clears the previous model\'s reasoning effort with the default', () => {
    expect(defaultModelEdits('local', 'llama')).toEqual([
      { op: 'set', path: ['provider'], value: 'local' },
      { op: 'set', path: ['model'], value: 'llama' },
      { op: 'unset', path: ['reasoningEffort'] },
    ])
  })
})
