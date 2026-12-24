// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { bindSnapshotSelector, stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import { en } from '../src/client/locales.ts'
import { PluginRegistryCard, type PluginRegistryCardProps } from '../src/client/PluginRegistryCard.tsx'
import { PluginRegistryController, type PluginRegistrySettings } from '../src/client/registry-controller.ts'

afterEach(cleanup)

/** Render the real form over a scripted Host scope. */
function show(value: PluginRegistrySettings = {}, view: 'summary' | 'page' = 'page') {
  const host = stubConfigForm<PluginRegistrySettings>()
  host.mutate.mockResolvedValue(true)
  const { hooks, ...actions } = new PluginRegistryController(host.scope).inject()
  host.publish({ status: 'ready', writable: true, value, base: {}, user: value })
  const props = {
    ...actions, view, t: (key: keyof typeof en) => en[key], usePluginRegistry: bindSnapshotSelector(hooks.pluginRegistry),
  } as PluginRegistryCardProps
  render(<PluginRegistryCard {...props} />)
  return host
}

const type = (value: string): void => { fireEvent.change(screen.getByLabelText(en.registry), { target: { value } }) }
const save = (): void => { fireEvent.click(screen.getByRole('button', { name: en.save })) }

it('shows only its one-liner in the summary', () => {
  show({}, 'summary')
  expect(document.body.textContent).toBe(en.description)
})

it('saves a self-hosted address in the form the Host compares, and clears it when emptied', async () => {
  const host = show()
  type(' http://LOCALHOST:4873 ')
  save()
  await vi.waitFor(() => {
    expect(host.mutate).toHaveBeenLastCalledWith([{ op: 'set', path: ['registry'], value: 'http://localhost:4873/' }], undefined)
  })
  cleanup()

  const saved = show({ registry: 'http://localhost:4873/' })
  type('')
  save()
  await vi.waitFor(() => { expect(saved.mutate).toHaveBeenLastCalledWith([{ op: 'unset', path: ['registry'] }], undefined) })
})

it.each(['npm.corp.example', 'ftp://npm.corp.example/', 'https://user:secret@npm.corp.example/', 'https://npm.corp.example/?token=x'])(
  'refuses %s before anything is written', (address) => {
    const host = show()
    type(address)
    expect(screen.getByText(en.invalidRegistry)).toBeTruthy()
    save()
    expect(host.mutate).not.toHaveBeenCalled()
  })
