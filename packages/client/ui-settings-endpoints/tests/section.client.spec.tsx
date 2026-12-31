// @vitest-environment jsdom
/** The page as rendered: registration, the add flow by keyboard and mouse, and its read-only and error views. */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots/client'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { EndpointsSection, type EndpointsSectionProps } from '../src/client/EndpointsSection.tsx'
import { en, zh, type EndpointsKey } from '../src/client/locales.ts'
import { SetupStep, type SetupStepFace, type SetupStepProps } from '../src/client/SetupStep.tsx'
import { apply as hostApply } from '../src/index.ts'
import { mount, refuse } from './host.client.ts'

afterEach(cleanup)

const t = (key: EndpointsKey, params: Record<string, unknown> = {}): string =>
  en[key].replace(/\{(\w+)\}/g, (_match, name: string) => String(params[name]))

const LOCAL = {
  displayName: 'Local', api: 'openai-completions', baseURL: 'http://localhost:1/v1', apiKeyEnv: 'LOCAL_API_KEY',
  models: [{ id: 'local-1', contextWindow: 8192 }],
}

async function show(initial: Parameters<typeof mount>[0] = {}) {
  const host = await mount(initial)
  const props = { t, actions: host.actions, useEndpoints: bindSnapshotSelector(host.store) } as EndpointsSectionProps
  render(<EndpointsSection {...props} />)
  return host
}

describe('registration', () => {
  it('takes the Models place in Settings and leaves with its fiber', async () => {
    const host = await mount()
    expect(host.entry.options).toMatchObject({ id: 'models', order: 10 })
    expect(resolveSlotLabel(host.entry.options.label)).toBe('Models')
    await host.fiber.dispose()
    expect(host.slots.entries('settings.section')).toHaveLength(0)
    expect(hostApply).not.toThrow()
  })

  it('names no vendor beyond the hosted services', () => {
    for (const copy of [en, zh]) expect(Object.values(copy).join('\n')).not.toMatch(/deepseek/i)
  })
})

describe('SetupStep', () => {
  async function start(initial: Parameters<typeof mount>[0] = {}) {
    const host = await mount(initial)
    const owner = { stepId: 'model-endpoint', complete: vi.fn(), openSection: vi.fn() }
    const root = document.body.appendChild(document.createElement('div'))
    root.id = 'root'
    // jsdom does not define `inert`, which a browser starts at false.
    root.inert = false
    onTestFinished(() => { root.remove() })
    const step = host.slots.entries('settings.onboarding')[0]!
    const face = (step.inject as () => Record<string, unknown>)() as Record<string, unknown> & SetupStepFace
    const props = { t, ...face, useEndpoints: bindSnapshotSelector(host.store), ...owner } as unknown as SetupStepProps
    const view = render(<SetupStep {...props} />)
    return { host, owner, root, view }
  }

  it('registers one onboarding step and removes it with its fiber', async () => {
    const host = await mount()
    expect(host.slots.entries('settings.onboarding').map(entry => entry.options.id)).toEqual(['model-endpoint'])
    await host.fiber.dispose()
    expect(host.slots.entries('settings.onboarding')).toHaveLength(0)
  })

  it('opens the endpoint form for a user without a model', async () => {
    const { host, owner, root, view } = await start()
    const dialog = await screen.findByRole('dialog', { name: en.setupTitle })
    expect(root.inert).toBe(true)
    fireEvent.click(within(dialog).getByRole('button', { name: en.add }))
    expect(owner.complete).toHaveBeenCalled()
    expect(owner.openSection).toHaveBeenCalledWith('models')
    expect(host.store.getSnapshot().form?.editing).toBeUndefined()
    expect(host.store.getSnapshot().form).toBeDefined()
    view.unmount()
    expect(root.inert).toBe(false)
  })

  /** A plugin that names `section`, and registers that page unless `registered` is false. */
  function nameSetupPage(host: Awaited<ReturnType<typeof mount>>, section: string, registered = true) {
    return host.ctx.use({ inject: ['slots'], apply: (ctx: typeof host.ctx) => {
      if (registered) ctx.slots.register({ name: 'settings.section', id: section }, () => null)
      ctx.provide('modelSetupPage', { section })
    } })
  }

  it('opens the page a plugin names, without starting the endpoint form', async () => {
    const { host, owner } = await start()
    // Named after the prompt was mounted: plugins load in any order.
    await nameSetupPage(host, 'my-providers').await()
    fireEvent.click(await screen.findByRole('button', { name: en.add }))
    expect(owner.complete).toHaveBeenCalledOnce()
    expect(owner.openSection.mock.calls).toEqual([['my-providers']])
    expect(host.store.getSnapshot().form).toBeUndefined()
  })

  it('opens the endpoint form again once the naming plugin is gone', async () => {
    const { host, owner } = await start()
    const plugin = nameSetupPage(host, 'my-providers')
    await plugin.await()
    await plugin.dispose()
    fireEvent.click(await screen.findByRole('button', { name: en.add }))
    expect(owner.openSection.mock.calls).toEqual([['models']])
    expect(host.store.getSnapshot().form).toBeDefined()
  })

  it('reports a named page that is not registered and opens the endpoint form', async () => {
    const { host, owner } = await start()
    const warn = vi.spyOn(host.fiber.ctx.logger, 'warn').mockImplementation(() => {})
    await nameSetupPage(host, 'missing', false).await()
    fireEvent.click(await screen.findByRole('button', { name: en.add }))
    expect(owner.openSection.mock.calls).toEqual([['models']])
    expect(host.store.getSnapshot().form).toBeDefined()
    expect(warn.mock.calls.join()).toContain('missing')
  })

  it('can be put off', async () => {
    const { host, owner } = await start()
    fireEvent.click(await screen.findByRole('button', { name: en.setupLater }))
    expect(owner.complete).toHaveBeenCalledOnce()
    expect(owner.openSection).not.toHaveBeenCalled()
    expect(host.store.getSnapshot().form).toBeUndefined()
  })

  it.each([
    ['a saved endpoint', { profiles: { local: LOCAL } }],
    ['read-only settings', { writable: false }],
  ])('completes silently with %s', async (_name, initial) => {
    const { owner } = await start(initial)
    await waitFor(() => { expect(owner.complete).toHaveBeenCalled() })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('completes silently when the read fails', async () => {
    const host = await mount()
    host.calls.catalog.mockResolvedValue(refuse('gateway/internal', 'offline') as never)
    const complete = vi.fn()
    const props = { t, actions: host.actions, useEndpoints: bindSnapshotSelector(host.store), complete, openSection: vi.fn() }
    render(<SetupStep {...props as unknown as SetupStepProps} />)
    await waitFor(() => { expect(complete).toHaveBeenCalled() })
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('EndpointsSection', () => {
  it('adds a compatible server, its model, and the default model', async () => {
    const host = await show()
    fireEvent.click(await screen.findByRole('button', { name: en.add }))
    fireEvent.change(screen.getByLabelText(en.service), { target: { value: 'api:openai-completions' } })
    fireEvent.click(screen.getByRole('button', { name: en.save }))
    expect(screen.getByText(en.baseUrlMissing)).toBeTruthy()

    fireEvent.change(screen.getByLabelText(en.baseUrl), { target: { value: 'http://localhost:1/v1' } })
    fireEvent.change(screen.getByLabelText(en.key), { target: { value: 'none' } })
    fireEvent.click(screen.getByRole('button', { name: en.fetchModels }))
    fireEvent.click(await screen.findByLabelText('local-1'))
    const byHand = screen.getByLabelText(en.addModel)
    fireEvent.change(byHand, { target: { value: 'by-hand' } })
    fireEvent.keyDown(byHand, { key: 'Enter' })
    fireEvent.change(screen.getByLabelText(t('contextWindowNamed', { model: 'by-hand' })), { target: { value: '32,000' } })
    fireEvent.click(screen.getAllByLabelText(en.reasoning)[0]!)
    fireEvent.click(screen.getByRole('button', { name: en.save }))

    await screen.findByText('localhost:1')
    expect(host.profiles['localhost-1']!['models']).toMatchObject([
      { id: 'local-1' }, { id: 'by-hand', contextWindow: 32_000 },
    ])
    expect(screen.getByLabelText<HTMLSelectElement>(en.defaultModel).value).toBe('["localhost-1","local-1"]')
    expect(document.body.textContent).not.toContain('none')
  })

  it('groups the offered services, says what an offer remarks, and links to its key page', async () => {
    const hosted = { group: 'hosted', api: 'openai-completions', baseURL: 'https://api.acme.test/v1' } as const
    await show({
      profiles: { openai: { apiKeyEnv: 'OPENAI_API_KEY' } },
      offers: {
        acme: { ...hosted, displayName: 'Acme', label: 'China-based company', keyURL: 'https://acme.test/keys' },
        ollama: { ...hosted, displayName: 'Ollama', group: 'local', keyless: true },
      },
    })
    fireEvent.click(await screen.findByRole('button', { name: en.add }))
    const select = screen.getByLabelText<HTMLSelectElement>(en.service)
    expect(select.selectedOptions[0]!.textContent).toBe(en.serviceOpenaiCompletions)
    // A group without a member is left out.
    expect([...select.querySelectorAll('optgroup')].map(group => [group.label, ...[...group.children].map(option => option.textContent)])).toEqual([
      [en.groupCustom, en.serviceOpenaiCompletions, en.serviceOpenaiResponses, en.serviceAnthropicMessages],
      [en.groupLocal, 'Ollama'],
      [en.groupHosted, 'Acme (China-based company)', 'Anthropic', 'OpenAI (already added)'],
    ])
    expect(screen.queryByRole('link')).toBeNull()
    fireEvent.change(select, { target: { value: 'offer:acme' } })
    expect(select.value).toBe('offer:acme')
    expect(screen.getByRole('link', { name: t('keyLink', { host: 'acme.test' }) }).getAttribute('href')).toBe('https://acme.test/keys')
    fireEvent.change(select, { target: { value: 'offer:ollama' } })
    expect(screen.getByText(en.keyHintOptional)).toBeTruthy()
    expect(screen.getByText(en.modelsHintLocal)).toBeTruthy()
  })

  it('reads 128K as 128,000 and refuses a limit it cannot read', async () => {
    const host = await show({ profiles: { local: LOCAL }, keys: ['LOCAL_API_KEY'], defaultModel: { provider: 'local', model: 'local-1' } })
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Local' }))
    const field = screen.getByLabelText<HTMLInputElement>(t('contextWindowNamed', { model: 'local-1' }))
    fireEvent.change(field, { target: { value: '1,5M' } })
    fireEvent.click(screen.getByRole('button', { name: en.save }))
    expect(field.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByRole('alert').textContent).toBe(en.limitInvalid)
    expect(host.calls.mutate).not.toHaveBeenCalled()

    fireEvent.change(field, { target: { value: '128K' } })
    expect(field.value).toBe('128K')
    fireEvent.blur(field)
    expect(field.value).toBe('128000')
    fireEvent.click(screen.getByRole('button', { name: en.save }))
    await waitFor(() => { expect(host.profiles['local']!['models']).toEqual([{ id: 'local-1', contextWindow: 128_000 }]) })
  })

  it('shows a missing key, changes the default, and confirms a removal', async () => {
    const host = await show({ profiles: { local: LOCAL } })
    const row = (await screen.findByText('Local', { selector: 'span' })).closest('li')!
    expect(within(row).getByText(en.keyMissingTag)).toBeTruthy()
    fireEvent.change(screen.getByLabelText(en.defaultModel), { target: { value: '["local","local-1"]' } })
    await waitFor(() => { expect(host.selection['model']).toBe('local-1') })
    fireEvent.click(screen.getByRole('button', { name: 'Remove Local' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.remove }))
    await screen.findByText(en.empty)
    expect(host.profiles).toEqual({})
  })

  it('offers no changes while settings are read-only', async () => {
    await show({ profiles: { local: LOCAL }, writable: false })
    await screen.findByText(en.readOnly)
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByLabelText(en.defaultModel)).toHaveProperty('disabled', true)
  })

  it('searches a long model list, and Enter there does not submit the form', async () => {
    const host = await show()
    host.calls.discover.mockResolvedValue({ ok: true, value: Array.from({ length: 30 }, (_, index) => ({ id: `model-${String(index)}` })) } as never)
    fireEvent.click(await screen.findByRole('button', { name: en.add }))
    fireEvent.change(screen.getByLabelText(en.service), { target: { value: 'offer:openai' } })
    const search = await screen.findByLabelText(en.searchModels)
    fireEvent.change(search, { target: { value: 'model-27' } })
    expect(screen.getAllByRole('checkbox')).toHaveLength(1)
    expect(fireEvent.keyDown(search, { key: 'Enter' })).toBe(false)
    fireEvent.change(search, { target: { value: 'zzz' } })
    expect(screen.getByText(en.noMatch)).toBeTruthy()
  })

  it('explains a failed model fetch and still accepts an id by hand', async () => {
    const host = await show({ profiles: { local: LOCAL }, keys: ['LOCAL_API_KEY'] })
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Local' }))
    host.calls.discover.mockResolvedValueOnce(refuse('llm/discovery-failed', '404.') as never)
    fireEvent.click(screen.getByRole('button', { name: en.fetchModels }))
    await screen.findByText(t('fetchFailed', { error: '404.' }))
    expect(screen.getByLabelText(en.addModel)).toBeTruthy()
    act(() => { host.actions.close() })
    expect(screen.queryByLabelText(en.baseUrl)).toBeNull()
  })
})

describe('auxiliary model', () => {
  const field = () => screen.findByLabelText<HTMLSelectElement>(en.auxiliaryModel)
  const chosenText = (select: HTMLSelectElement) => select.selectedOptions[0]!.textContent

  it('follows the conversation until a model is pinned, and can go back', async () => {
    const host = await show({ profiles: { local: LOCAL }, auxiliary: { model: 'automatic', reasoningEffort: 'low' } })
    const select = await field()
    expect(chosenText(select)).toBe(en.auxiliaryConversation)
    fireEvent.change(select, { target: { value: '["local","local-1"]' } })
    // The old model's effort may not exist on the new one, so it is cleared.
    await waitFor(() => { expect(host.auxiliary).toEqual({ model: { provider: 'local', model: 'local-1' } }) })
    await waitFor(() => { expect(select.value).toBe('["local","local-1"]') })
    fireEvent.change(select, { target: { value: '' } })
    await waitFor(() => { expect(host.auxiliary).toEqual({ model: 'automatic' }) })
    expect(host.selection['model']).toBe('')
  })

  it('does not claim to follow the conversation when a configured candidate is used', async () => {
    await show({ profiles: { local: LOCAL }, auxiliaryAutomatic: { provider: 'local', model: 'local-1' } })
    expect(chosenText(await field())).toBe(en.auxiliaryAutomatic)
  })

  it('names a pinned model that no endpoint offers', async () => {
    await show({ profiles: { local: LOCAL }, auxiliary: { model: { provider: 'gone', model: 'old' } } })
    expect(chosenText(await field())).toBe(t('defaultModelUnavailable', { provider: 'gone', model: 'old' }))
  })

  it('reports a refused change', async () => {
    const host = await show({ profiles: { local: LOCAL } })
    const select = await field()
    host.calls.mutate.mockResolvedValueOnce(refuse('settings/invalid', 'No.') as never)
    fireEvent.change(select, { target: { value: '["local","local-1"]' } })
    await screen.findByText(t('auxiliaryFailed', { error: 'No.' }))
    expect(select.value).toBe('')
  })

  it('is left out of a profile without the auxiliary service', async () => {
    await show({ profiles: { local: LOCAL }, auxiliary: null })
    await screen.findByLabelText(en.defaultModel)
    expect(screen.queryByLabelText(en.auxiliaryModel)).toBeNull()
  })
})
