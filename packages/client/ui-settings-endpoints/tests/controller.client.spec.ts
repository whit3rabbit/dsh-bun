/** What the page stores, in which order, and what it keeps when a step is refused. */

import { describe, expect, it, vi } from 'vitest'
import { mount, refuse } from './host.client.ts'

const LOCAL = {
  displayName: 'Local', api: 'openai-completions', baseURL: 'http://localhost:1/v1', apiKeyEnv: 'LOCAL_API_KEY',
  headers: { 'x-team': 'a' }, models: [{ id: 'local-1', contextWindow: 8192 }],
}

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
    expect(state.available).toEqual(['anthropic'])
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
      models: [{ id: 'local-1', contextWindow: 128_000 }],
    })
    expect(host.selection).toEqual({ provider: 'local', model: 'local-1' })
    await vi.waitFor(() => { expect(host.store.getSnapshot().defaultModel.usable).toBe(true) })
  })

  it('lists a hosted service from the installed catalog without contacting an address', async () => {
    const host = await mount()
    await host.open()
    host.actions.add()
    await vi.waitFor(() => { expect(host.store.getSnapshot().form?.listed).toEqual([{ id: 'gpt-x', name: 'GPT X' }]) })
    expect(host.calls.discover.mock.calls).toEqual([['llm-pi-ai', { provider: 'openai' }]])

    host.actions.change({ key: 'sk-1', defaultModel: 'gpt-x' })
    host.actions.save()
    await vi.waitFor(() => { expect(host.selection).toEqual({ provider: 'openai', model: 'gpt-x' }) })
    expect(host.profiles['openai']).toEqual({ apiKeyEnv: 'OPENAI_API_KEY' })
  })

  it('writes nothing while a requirement is unmet', async () => {
    const host = await mount()
    await host.open()
    host.actions.add()
    host.actions.changeService({ kind: 'compatible', api: 'openai-completions' })
    host.actions.fetchModels()
    expect(host.store.getSnapshot().form?.problems).toEqual(['baseUrlMissing', 'keyMissing'])
    host.actions.save()
    expect(host.store.getSnapshot().form?.problems).toEqual(['baseUrlMissing', 'keyMissing', 'modelsMissing', 'defaultMissing'])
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
    host.actions.changeService({ kind: 'compatible', api: 'openai-completions' })
    await Promise.resolve()
    await Promise.resolve()
    expect(host.store.getSnapshot().form).toMatchObject({ listed: [], listing: 'idle' })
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
