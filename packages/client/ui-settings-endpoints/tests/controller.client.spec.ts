/** What the page stores, in which order, and what it keeps when a step is refused. */

import { describe, expect, it, vi } from 'vitest'
import { mount, refuse } from './host.client.ts'

const LOCAL = {
  displayName: 'Local', api: 'openai-completions', baseURL: 'http://localhost:1/v1', apiKeyEnv: 'LOCAL_API_KEY',
  headers: { 'x-team': 'a' }, models: [{ id: 'local-1', contextWindow: 8192 }],
}

const OFFERS = {
  ollama: {
    displayName: 'Ollama', group: 'local', api: 'openai-completions', baseURL: 'http://127.0.0.1:11434/v1', keyless: true,
    contextWindow: 32_768, compat: { supportsStore: false, maxTokensField: 'max_tokens' },
  },
  acme: { displayName: 'Acme', group: 'hosted', api: 'anthropic-messages', baseURL: 'https://api.acme.test', keyURL: 'https://acme.test/keys' },
  openrouter: { displayName: 'OpenRouter', group: 'gateway' },
} as const

type Host = Awaited<ReturnType<typeof mount>>

/** Fill the new-endpoint form with a server and its first listed model. */
async function fillCompatible({ actions, store }: Host): Promise<void> {
  actions.add()
  actions.changeService({ kind: 'compatible', api: 'openai-completions' })
  actions.change({ name: 'Local', baseURL: 'http://localhost:1/v1/', key: 'none' })
  actions.fetchModels()
  await vi.waitFor(() => { expect(store.getSnapshot().form?.listing).toBe('loaded') })
  actions.toggleModel('local-1')
}

describe('reading', () => {
  it('shows saved endpoints with key state and the default', async () => {
    const host = await mount({
      profiles: { local: LOCAL, openai: { apiKeyEnv: 'OPENAI_API_KEY' } }, keys: ['LOCAL_API_KEY'],
      defaultModel: { provider: 'local', model: 'local-1' },
    })
    await host.open()

    const state = host.store.getSnapshot()
    expect(state.endpoints).toMatchObject([
      { id: 'openai', service: { kind: 'catalog', provider: 'openai' }, key: { configured: false }, models: [] },
      { id: 'local', service: { kind: 'compatible', api: 'openai-completions' }, key: { configured: true }, removable: true },
    ])
    expect(state.offers.map(({ id, added }) => [id, added])).toEqual([['anthropic', false], ['openai', true]])
    expect(state.defaultModel).toEqual({ provider: 'local', model: 'local-1', usable: true })
  })

  it('reports a failed read and recovers on retry', async () => {
    const host = await mount()
    host.calls.catalog.mockResolvedValueOnce(refuse('gateway/internal', 'offline') as never)
    host.actions.load()
    await vi.waitFor(() => { expect(host.store.getSnapshot()).toMatchObject({ status: 'error', error: 'offline' }) })
    await host.open()
    expect(host.store.getSnapshot().error).toBeUndefined()
  })

  it('reads nothing until opened, then follows pushed changes', async () => {
    const host = await mount()
    host.remote.emit('llm/adapters-updated', [] as never)
    expect(host.calls.directory).not.toHaveBeenCalled()
    await host.open()
    const reads = host.calls.directory.mock.calls.length
    host.remote.emit('credentials/record-updated', [] as never)
    await vi.waitFor(() => { expect(host.calls.directory.mock.calls.length).toBeGreaterThan(reads) })
  })
})

describe('adding', () => {
  it('stores the key, then the endpoint, then the default model', async () => {
    const host = await mount()
    await host.open()
    await fillCompatible(host)
    expect(host.store.getSnapshot().form?.draft.defaultModel).toBe('local-1')
    host.actions.save()
    await vi.waitFor(() => { expect(host.store.getSnapshot().form).toBeUndefined() })

    expect(host.calls.discover).toHaveBeenCalledWith('llm-pi-ai', { baseURL: 'http://localhost:1/v1', api: 'openai-completions', apiKey: 'none' })
    expect(host.calls.setKey).toHaveBeenCalledWith('LOCAL_API_KEY', 'none')
    expect(host.calls.setKey.mock.invocationCallOrder[0]).toBeLessThan(host.calls.mutate.mock.invocationCallOrder[0]!)
    expect(host.profiles['local']).toEqual({
      apiKeyEnv: 'LOCAL_API_KEY', api: 'openai-completions', baseURL: 'http://localhost:1/v1', displayName: 'Local',
      compat: { supportsStore: false },
      models: [{ id: 'local-1', contextWindow: 128_000 }],
    })
    expect(host.selection).toEqual({ provider: 'local', model: 'local-1' })
    await vi.waitFor(() => { expect(host.store.getSnapshot().defaultModel.usable).toBe(true) })
  })

  it('starts on a server the user names, with nothing filled in or asked', async () => {
    const host = await mount({ offers: OFFERS })
    await host.open()
    host.actions.add()
    expect(host.store.getSnapshot().form).toMatchObject({
      draft: { service: { kind: 'compatible', api: 'openai-completions' }, name: '', baseURL: '' }, listing: 'idle',
    })
    expect(host.calls.discover).not.toHaveBeenCalled()
  })

  it('lists a hosted service from the installed catalog without contacting an address', async () => {
    const host = await mount()
    await host.open()
    host.actions.add()
    host.actions.changeService({ kind: 'catalog', provider: 'openai' })
    await vi.waitFor(() => { expect(host.store.getSnapshot().form?.listed).toEqual([{ id: 'gpt-x', name: 'GPT X' }]) })
    expect(host.calls.discover.mock.calls).toEqual([['llm-pi-ai', { provider: 'openai' }]])

    host.actions.change({ key: 'sk-1', defaultModel: 'gpt-x' })
    host.actions.save()
    await vi.waitFor(() => { expect(host.selection).toEqual({ provider: 'openai', model: 'gpt-x' }) })
    expect(host.profiles['openai']).toEqual({ apiKeyEnv: 'OPENAI_API_KEY', displayName: 'OpenAI' })
  })

  it('writes nothing while a requirement is unmet', async () => {
    const host = await mount()
    await host.open()
    host.actions.add()
    host.actions.changeService({ kind: 'compatible', api: 'openai-completions' })
    host.actions.fetchModels()
    expect(host.store.getSnapshot().form?.problems).toEqual(['baseUrlMissing'])
    host.actions.save()
    expect(host.store.getSnapshot().form?.problems).toEqual(['baseUrlMissing', 'modelsMissing', 'defaultMissing'])
    expect(host.calls.setKey).not.toHaveBeenCalled()
    expect(host.calls.mutate).not.toHaveBeenCalled()
  })

  it('finishes a half-saved endpoint on retry instead of adding a second one', async () => {
    const host = await mount()
    await host.open()
    await fillCompatible(host)
    const accept = host.calls.mutate.getMockImplementation()!
    host.calls.mutate.mockImplementation((ns, ...rest) =>
      ns === 'agent-default-model' ? Promise.resolve(refuse('settings/rejected', 'disk full') as never) : accept(ns, ...rest))
    host.actions.save()
    await vi.waitFor(() => { expect(host.store.getSnapshot().form?.failure).toEqual({ message: 'disk full' }) })

    host.calls.mutate.mockImplementation(accept)
    host.actions.save()
    await vi.waitFor(() => { expect(host.store.getSnapshot().form).toBeUndefined() })
    expect(Object.keys(host.profiles)).toEqual(['local'])
    expect(host.selection).toEqual({ provider: 'local', model: 'local-1' })
  })

  it('drops a listing that answers after the form changed service', async () => {
    const host = await mount()
    await host.open()
    host.actions.add()
    host.actions.changeService({ kind: 'catalog', provider: 'openai' })
    host.actions.changeService({ kind: 'compatible', api: 'openai-completions' })
    await Promise.resolve()
    await Promise.resolve()
    expect(host.store.getSnapshot().form).toMatchObject({ listed: [], listing: 'idle' })
  })
})

describe('an endpoint without a key', () => {
  const saved = (host: Host) => vi.waitFor(() => { expect(host.store.getSnapshot().form).toBeUndefined() })

  it('stores a custom server as keyless, and never gives it a key held under the same name', async () => {
    const host = await mount({ keys: ['LOCAL_API_KEY'] })
    await host.open()
    await fillCompatible(host)
    host.actions.change({ key: ' ' })
    host.actions.save()
    await saved(host)
    expect(host.calls.setKey).not.toHaveBeenCalled()
    expect(host.profiles['local']).toMatchObject({ keyless: true })
    expect(host.profiles['local']).not.toHaveProperty('apiKeyEnv')
  })

  it('stays keyless when edited, and stops being so once a key is entered', async () => {
    const { apiKeyEnv: _named, ...rest } = LOCAL
    const host = await mount({ profiles: { local: { ...rest, keyless: true } }, defaultModel: { provider: 'local', model: 'local-1' } })
    await host.open()
    host.actions.edit(host.store.getSnapshot().endpoints[0]!)
    host.actions.change({ name: 'Renamed' })
    host.actions.save()
    await saved(host)
    expect(host.profiles['local']).toEqual({ ...rest, keyless: true, displayName: 'Renamed' })

    host.actions.edit(host.store.getSnapshot().endpoints[0]!)
    host.actions.change({ key: 'sk-1' })
    host.actions.save()
    await saved(host)
    expect(host.calls.setKey).toHaveBeenCalledWith('LOCAL_API_KEY', 'sk-1')
    expect(host.profiles['local']).toMatchObject({ keyless: false, apiKeyEnv: 'LOCAL_API_KEY' })
  })

  it.each([
    ['', 'sk-1', { keyless: false, apiKeyEnv: 'LOCAL_API_KEY' }, undefined],
    ['sk-1', '', { keyless: true }, 'apiKeyEnv'],
  ])('never stores both sign-ins when the key changes from "%s" to "%s" after a half-finished save', async (first, second, expected, absent) => {
    const host = await mount()
    await host.open()
    await fillCompatible(host)
    host.actions.change({ key: first })
    const accept = host.calls.mutate.getMockImplementation()!
    host.calls.mutate.mockImplementation((ns, ...rest) =>
      ns === 'agent-default-model' ? Promise.resolve(refuse('settings/rejected', 'disk full') as never) : accept(ns, ...rest))
    host.actions.save()
    await vi.waitFor(() => { expect(host.store.getSnapshot().form?.failure).toEqual({ message: 'disk full' }) })
    host.calls.mutate.mockImplementation(accept)
    host.actions.change({ key: second })
    host.actions.save()
    await saved(host)
    expect(host.profiles['local']).toMatchObject(expected)
    if (absent !== undefined) expect(host.profiles['local']).not.toHaveProperty(absent)
  })
})

describe('adding an offered service', () => {
  const service = (host: Host, id: string) => host.store.getSnapshot().offers.find(offer => offer.id === id)!.service
  const choose = async (host: Host, id: string): Promise<void> => {
    await host.open()
    host.actions.add()
    host.actions.changeService(service(host, id))
  }
  const saved = (host: Host) => vi.waitFor(() => { expect(host.store.getSnapshot().form).toBeUndefined() })

  it('fills in a local server, asks it only on request, and stores it without a typed key', async () => {
    const host = await mount({ offers: OFFERS })
    await choose(host, 'ollama')
    expect(host.store.getSnapshot().form?.draft).toMatchObject({ name: 'Ollama', baseURL: 'http://127.0.0.1:11434/v1', key: '' })
    expect(host.calls.discover).not.toHaveBeenCalled()

    host.actions.fetchModels()
    await vi.waitFor(() => { expect(host.store.getSnapshot().form?.listing).toBe('loaded') })
    expect(host.calls.discover).toHaveBeenCalledWith('llm-pi-ai', { baseURL: 'http://127.0.0.1:11434/v1', api: 'openai-completions' })
    // The second model is also in an installed catalog, whose size says nothing about what this server loaded.
    host.actions.toggleModel('local-1')
    host.actions.toggleModel('vendor/gpt-x')
    host.actions.toggleModel('by-hand')
    host.actions.save()
    await saved(host)
    expect(host.calls.setKey).not.toHaveBeenCalled()
    expect(host.profiles['ollama']).not.toHaveProperty('apiKeyEnv')
    expect(host.profiles['ollama']).toMatchObject({
      keyless: true, displayName: 'Ollama', compat: OFFERS.ollama.compat,
      models: [{ id: 'local-1', contextWindow: 32_768 }, { id: 'vendor/gpt-x', contextWindow: 32_768 }, { id: 'by-hand', contextWindow: 32_768 }],
    })
  })

  it('adds the same server again under another id', async () => {
    const host = await mount({ offers: OFFERS, profiles: { ollama: LOCAL }, keys: ['LOCAL_API_KEY'], defaultModel: { provider: 'ollama', model: 'local-1' } })
    await choose(host, 'ollama')
    host.actions.change({ baseURL: 'http://10.0.0.2:11434/v1' })
    host.actions.toggleModel('by-hand')
    host.actions.save()
    await saved(host)
    expect(host.profiles['ollama']).toEqual(LOCAL)
    expect(host.profiles['ollama-2']).toMatchObject({ baseURL: 'http://10.0.0.2:11434/v1', keyless: true })
  })

  it('keeps a key already held under the same name', async () => {
    const host = await mount({ offers: OFFERS, keys: ['OLLAMA_API_KEY'] })
    await choose(host, 'ollama')
    host.actions.toggleModel('by-hand')
    host.actions.save()
    await saved(host)
    expect(host.calls.setKey).not.toHaveBeenCalled()
    expect(host.profiles['ollama']).toMatchObject({ apiKeyEnv: 'OLLAMA_API_KEY' })
    expect(host.profiles['ollama']).not.toHaveProperty('keyless')
  })

  it('replaces what it filled in when the service changes, and keeps a name the user typed', async () => {
    const host = await mount({ offers: OFFERS })
    await choose(host, 'ollama')
    host.actions.changeService(service(host, 'acme'))
    expect(host.store.getSnapshot().form?.draft).toMatchObject({ name: 'Acme', baseURL: 'https://api.acme.test' })
    host.actions.change({ name: 'Mine' })
    host.actions.changeService({ kind: 'compatible', api: 'openai-completions' })
    expect(host.store.getSnapshot().form).toMatchObject({ offer: undefined, draft: { name: 'Mine', baseURL: '' } })
    // A hosted service still needs its key.
    host.actions.changeService(service(host, 'acme'))
    host.actions.save()
    expect(host.store.getSnapshot().form?.problems).toEqual(['keyMissing', 'modelsMissing', 'defaultMissing'])
  })

  it('contacts a service with a live list only on request, and stores the sizes it reports', async () => {
    const host = await mount({ offers: OFFERS })
    host.calls.discover.mockResolvedValue({ ok: true, value: [{ id: 'new/model', name: 'New', contextWindow: 256_000, maxTokens: 32_000 }] } as never)
    await choose(host, 'openrouter')
    expect(host.calls.discover).not.toHaveBeenCalled()
    host.actions.fetchModels()
    await vi.waitFor(() => { expect(host.store.getSnapshot().form?.listing).toBe('loaded') })
    expect(host.calls.discover.mock.calls).toEqual([['llm-pi-ai', { provider: 'openrouter' }]])
    host.actions.toggleModel('new/model')
    host.actions.change({ key: 'sk-or' })
    host.actions.save()
    await saved(host)
    expect(host.profiles['openrouter']).toEqual({
      apiKeyEnv: 'OPENROUTER_API_KEY', displayName: 'OpenRouter',
      models: [{ id: 'new/model', name: 'New', contextWindow: 256_000, maxTokens: 32_000 }],
    })

    host.calls.discover.mockClear()
    host.actions.edit(host.store.getSnapshot().endpoints[0]!)
    expect(host.calls.discover).not.toHaveBeenCalled()
  })
})

describe('editing', () => {
  it('keeps the stored key and the fields the form does not show', async () => {
    const host = await mount({ profiles: { local: LOCAL }, keys: ['LOCAL_API_KEY'], defaultModel: { provider: 'local', model: 'local-1' } })
    await host.open()
    host.actions.edit(host.store.getSnapshot().endpoints[0]!)
    host.actions.change({ name: 'Renamed' })
    host.actions.changeModel({ id: 'local-1', contextWindow: 16_384 })
    host.actions.save()
    await vi.waitFor(() => { expect(host.store.getSnapshot().form).toBeUndefined() })

    expect(host.calls.setKey).not.toHaveBeenCalled()
    expect(host.profiles['local']).toEqual({ ...LOCAL, displayName: 'Renamed', models: [{ id: 'local-1', contextWindow: 16_384 }] })
    expect(host.calls.mutate).toHaveBeenCalledOnce()
  })

  it('edits an endpoint that signs in without a stored key, and leaves its sign-in alone', async () => {
    const { apiKeyEnv: _named, ...keyless } = LOCAL
    const host = await mount({ profiles: { local: keyless }, defaultModel: { provider: 'local', model: 'local-1' } })
    await host.open()
    host.actions.edit(host.store.getSnapshot().endpoints[0]!)
    host.actions.fetchModels()
    await vi.waitFor(() => { expect(host.store.getSnapshot().form?.listing).toBe('loaded') })
    host.actions.change({ name: 'Renamed' })
    host.actions.save()
    await vi.waitFor(() => { expect(host.store.getSnapshot().form).toBeUndefined() })
    expect(host.calls.setKey).not.toHaveBeenCalled()
    expect(host.profiles['local']).toEqual({ ...keyless, displayName: 'Renamed' })

    host.actions.edit(host.store.getSnapshot().endpoints[0]!)
    host.actions.change({ key: 'none' })
    host.actions.save()
    await vi.waitFor(() => { expect(host.profiles['local']!['apiKeyEnv']).toBe('LOCAL_API_KEY') })
    expect(host.calls.setKey).toHaveBeenCalledWith('LOCAL_API_KEY', 'none')
  })

  it('asks for a key only when the named one is known to be missing', async () => {
    const host = await mount({ profiles: { local: LOCAL }, defaultModel: { provider: 'local', model: 'local-1' } })
    await host.open()
    host.actions.edit(host.store.getSnapshot().endpoints[0]!)
    host.actions.save()
    expect(host.store.getSnapshot().form?.problems).toEqual(['keyMissing'])
    host.actions.close()

    host.calls.describeKeys.mockResolvedValue(refuse('credentials/failed', 'locked') as never)
    await host.open()
    await vi.waitFor(() => { expect(host.store.getSnapshot().endpoints[0]!.key).toBeUndefined() })
    host.actions.edit(host.store.getSnapshot().endpoints[0]!)
    host.actions.save()
    await vi.waitFor(() => { expect(host.store.getSnapshot().form).toBeUndefined() })
  })

  it('keeps the form open on a conflict so the user can save again', async () => {
    const host = await mount({ profiles: { local: LOCAL }, keys: ['LOCAL_API_KEY'], defaultModel: { provider: 'local', model: 'local-1' } })
    await host.open()
    host.actions.edit(host.store.getSnapshot().endpoints[0]!)
    host.calls.mutate.mockResolvedValueOnce(refuse('settings/conflict', 'stale') as never)
    host.actions.save()
    await vi.waitFor(() => { expect(host.store.getSnapshot().form).toMatchObject({ failure: 'conflict', saving: false }) })
    host.actions.save()
    await vi.waitFor(() => { expect(host.store.getSnapshot().form).toBeUndefined() })
  })
})

describe('default model and removal', () => {
  it('changes the default and reports a refusal', async () => {
    const host = await mount({ profiles: { local: LOCAL }, keys: ['LOCAL_API_KEY'] })
    await host.open()
    host.actions.setDefault('local', 'local-1')
    await vi.waitFor(() => { expect(host.store.getSnapshot().defaultModel.usable).toBe(true) })
    host.calls.mutate.mockResolvedValueOnce(refuse('settings/rejected', 'no') as never)
    host.actions.setDefault('local', 'other')
    await vi.waitFor(() => { expect(host.store.getSnapshot().defaultError).toBe('no') })
  })

  it('removes the endpoint with the key this page stored', async () => {
    const host = await mount({ profiles: { local: LOCAL }, keys: ['LOCAL_API_KEY'] })
    await host.open()
    host.actions.askRemove(host.store.getSnapshot().endpoints[0]!)
    host.actions.confirmRemove()
    await vi.waitFor(() => { expect(host.store.getSnapshot().removal).toBeUndefined() })
    expect(host.profiles).toEqual({})
    expect(host.keys.size).toBe(0)
  })

  it('leaves a key that the endpoint shares under another name', async () => {
    const host = await mount({ profiles: { local: { ...LOCAL, apiKeyEnv: 'SHARED_KEY' } }, keys: ['SHARED_KEY'] })
    await host.open()
    host.actions.askRemove(host.store.getSnapshot().endpoints[0]!)
    host.actions.confirmRemove()
    await vi.waitFor(() => { expect(host.profiles).toEqual({}) })
    expect(host.calls.unsetKey).not.toHaveBeenCalled()
  })

  it('keeps the endpoint and the question when the key cannot be deleted', async () => {
    const host = await mount({ profiles: { local: LOCAL }, keys: ['LOCAL_API_KEY'] })
    await host.open()
    host.calls.unsetKey.mockResolvedValueOnce(refuse('credentials/failed', 'locked') as never)
    host.actions.askRemove(host.store.getSnapshot().endpoints[0]!)
    host.actions.confirmRemove()
    await vi.waitFor(() => { expect(host.store.getSnapshot().removal).toMatchObject({ busy: false, error: 'locked' }) })
    expect(host.profiles['local']).toBeDefined()
    host.actions.cancelRemove()
    expect(host.store.getSnapshot().removal).toBeUndefined()
  })
})
