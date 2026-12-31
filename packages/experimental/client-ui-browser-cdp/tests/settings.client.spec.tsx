// @vitest-environment jsdom
/** The browser's settings: which sites it accepts, and that everything waits for one save. */
import { bindSnapshotSelector, stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { BrowserSettings, type BrowserSettingsProps } from '../src/client/BrowserSettings.tsx'
import { en } from '../src/client/locales.ts'
import { BrowserSettingsForm, typedSite, type BrowserSettingsValue } from '../src/client/settings-form.ts'

const forms: BrowserSettingsForm[] = []
afterEach(() => {
  cleanup()
  for (const form of forms.splice(0)) form.dispose()
})

const VALUE: BrowserSettingsValue = {
  localOnly: true, allowLoopbackWithoutPrompt: true, allowedOrigins: ['https://example.com'], blockedOrigins: [],
  openWrittenPages: false, headless: true, executablePath: '', cdpEndpoint: '',
}

function mount(writable = true, extras?: Parameters<BrowserSettingsForm['inject']>[0]) {
  const scope = stubConfigForm<BrowserSettingsValue>()
  scope.publish({ status: 'ready', value: VALUE, base: VALUE, user: {}, writable, revision: 3 })
  const form = new BrowserSettingsForm(scope.scope)
  forms.push(form)
  const { hooks, ...actions } = form.inject(extras)
  const t = (key: keyof typeof en, values: Record<string, string> = {}) =>
    Object.entries(values).reduce<string>((text, [name, value]) => text.replace(`{${name}}`, value), en[key])
  const props = { view: 'page', ...actions, useSettings: bindSnapshotSelector(hooks.settings), t } as BrowserSettingsProps
  return { scope, page: render(<BrowserSettings {...props} />) }
}

it('stages switches, sites, and text until one save', async () => {
  const { scope, page } = mount()
  fireEvent.click(page.getByRole('switch', { name: en['settings.localOnly'] }))
  const window = page.getByRole('switch', { name: en['settings.window'] })
  expect(window.getAttribute('aria-checked')).toBe('false')
  fireEvent.click(window)
  fireEvent.click(page.getByRole('button', { name: 'Remove https://example.com' }))
  const blocked = page.getByRole('textbox', { name: 'Blocked sites: site address' })
  fireEvent.change(blocked, { target: { value: '*.Example.org' } })
  fireEvent.keyDown(blocked, { key: 'Enter' })
  expect(page.getByText('*.example.org')).toBeTruthy()
  fireEvent.change(page.getByLabelText(en['settings.endpoint']), { target: { value: 'http://127.0.0.1:9222' } })
  expect(scope.mutate).not.toHaveBeenCalled()
  fireEvent.click(page.getByRole('button', { name: en['settings.save'] }))
  await vi.waitFor(() => { expect(scope.mutate).toHaveBeenCalledTimes(1) })
  const [ops, revision] = scope.mutate.mock.calls[0] ?? []
  expect(revision).toBe(3)
  expect(ops).toHaveLength(5)
  expect(ops).toEqual(expect.arrayContaining([
    { op: 'set', path: ['localOnly'], value: false },
    { op: 'set', path: ['headless'], value: false },
    { op: 'set', path: ['allowedOrigins'], value: [] },
    { op: 'set', path: ['blockedOrigins'], value: ['*.example.org'] },
    { op: 'set', path: ['cdpEndpoint'], value: 'http://127.0.0.1:9222' },
  ]))
})

it('keeps text that names no site, and refuses a browser on another computer', () => {
  const { page } = mount()
  const allowed = page.getByRole('textbox', { name: 'Allowed sites: site address' })
  fireEvent.change(allowed, { target: { value: 'ftp://example.com' } })
  fireEvent.keyDown(allowed, { key: 'Enter' })
  expect(page.getByRole('alert').textContent).toBe('Enter a site address, such as https://example.com')
  expect(allowed).toHaveProperty('value', 'ftp://example.com')
  fireEvent.change(page.getByLabelText(en['settings.endpoint']), { target: { value: 'http://192.168.1.4:9222' } })
  expect(page.getByText(en['settings.endpoint.invalid'])).toBeTruthy()
  expect(page.getByRole('button', { name: en['settings.save'] })).toHaveProperty('disabled', true)
})

it('disables every control while settings are read-only', () => {
  const { page } = mount(false)
  expect(page.getByText(en['settings.readOnly'])).toBeTruthy()
  for (const control of [...page.getAllByRole('switch'), ...page.getAllByRole('textbox')]) expect(control).toHaveProperty('disabled', true)
})

it.each([
  ['allowedOrigins', 'example.com/path', 'https://example.com'],
  ['allowedOrigins', 'http://localhost:3000/x', 'http://localhost:3000'],
  ['allowedOrigins', 'localhost:3000', 'http://localhost:3000'],
  ['allowedOrigins', '127.0.0.1:3000', 'http://127.0.0.1:3000'],
  ['allowedOrigins', '[::1]:3000', 'http://[::1]:3000'],
  ['allowedOrigins', '*.example.com', undefined],
  ['allowedOrigins', 'https://user:secret@example.com', undefined],
  ['allowedOrigins', '  ', undefined],
  ['blockedOrigins', 'Example.com', 'example.com'],
  ['blockedOrigins', '*.example.com', '*.example.com'],
  ['blockedOrigins', 'https://example.com/a', 'https://example.com'],
  ['blockedOrigins', 'http://localhost:3000', 'http://localhost:3000'],
  ['blockedOrigins', 'localhost:3000', 'localhost:3000'],
  ['blockedOrigins', '::1', '::1'],
  ['blockedOrigins', 'fe80::1', 'fe80::1'],
  ['blockedOrigins', 'a.*.com', undefined],
  ['blockedOrigins', '*.', undefined],
  ['blockedOrigins', 'file:///etc', undefined],
] as const)('reads a site for %s from %j', (field, text, expected) => {
  expect(typedSite(field, text)).toBe(expected)
})

it('shows browser status, supports re-detect and test connection, and dims overridden controls', async () => {
  const loadStatus = vi.fn(async () => ({ available: false, mode: 'auto' as const, error: 'No browser found' }))
  const testEndpoint = vi.fn(async () => ({ ok: true, product: 'Chrome/136.0' }))
  const { page } = mount(true, { loadStatus, testEndpoint })
  await vi.waitFor(() => { expect(page.getByText('No browser found')).toBeTruthy() })
  fireEvent.click(page.getByRole('button', { name: en['settings.redetect'] }))
  await vi.waitFor(() => { expect(loadStatus).toHaveBeenCalledWith(true) })
  fireEvent.change(page.getByLabelText(en['settings.endpoint']), { target: { value: 'http://127.0.0.1:9222' } })
  expect(page.getByRole('switch', { name: en['settings.window'] })).toHaveProperty('disabled', true)
  expect(page.getByLabelText(en['settings.executable'])).toHaveProperty('disabled', true)
  fireEvent.click(page.getByRole('button', { name: en['settings.endpoint.test'] }))
  await vi.waitFor(() => { expect(page.getByText('Connected: Chrome/136.0')).toBeTruthy() })
  fireEvent.change(page.getByLabelText(en['settings.endpoint']), { target: { value: 'http://127.0.0.1:99999' } })
  expect(page.getByText(en['settings.endpoint.invalid'])).toBeTruthy()
  expect(page.getByRole('button', { name: en['settings.save'] })).toHaveProperty('disabled', true)
})
