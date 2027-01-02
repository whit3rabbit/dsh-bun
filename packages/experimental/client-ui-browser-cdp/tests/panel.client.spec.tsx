// @vitest-environment jsdom
/** The panel shows the tab in use, reports refusals, and passes input to the page. */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BrowserPanel, type BrowserPanelProps } from '../src/client/BrowserPanel.tsx'
import type { BrowserFailure, BrowserInjected } from '../src/client/face.ts'
import { en, type BrowserPanelKey } from '../src/client/locales.ts'
import type { BrowserElementView, BrowserTabView, BrowserView } from '../src/types.ts'
import { FakeSocket } from './fixtures.client.ts'

const t = (key: BrowserPanelKey, values: Record<string, string> = {}): string => en[key].replace(/\{(\w+)\}/gu, (_all, name: string) => values[name] ?? '')

const tab = (id: string, more: Partial<BrowserTabView> = {}): BrowserTabView =>
  ({ id, url: `http://localhost/${id}`, title: `Page ${id}`, loading: false, width: 800, height: 600, ...more })

const drawImage = vi.fn()

beforeEach(() => {
  FakeSocket.all = []
  vi.stubGlobal('WebSocket', FakeSocket)
  vi.stubGlobal('createImageBitmap', async () => ({ width: 640, height: 400, close() {} }))
  HTMLCanvasElement.prototype.getContext = (() => ({ drawImage })) as never
  HTMLCanvasElement.prototype.setPointerCapture = vi.fn()
  HTMLCanvasElement.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 300 }) as DOMRect
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); drawImage.mockClear() })

function setup(first: BrowserView | null) {
  const operation = () => vi.fn(async (..._args: unknown[]): Promise<BrowserFailure | undefined> => undefined)
  const calls = { open: operation(), go: operation(), history: operation(), close: operation(), resize: operation(), stop: operation() }
  const describe = vi.fn(async (_id: string, _at: { x: number; y: number } | null): Promise<BrowserElementView | undefined> => undefined)
  const quote = vi.fn((_element: BrowserElementView, _tab: { id: string; url: string }) => true)
  const openSettings = vi.fn()
  const redetect = vi.fn(async () => ({ available: true, mode: 'auto' as const, target: '/opt/chrome' }))
  let refresh: (() => void) | undefined
  const props = (view: BrowserView | null) => ({
    ...calls as Partial<BrowserInjected>,
    describe,
    quote,
    openSettings,
    redetect,
    pageAddress: (id: string) => `ws://host/${id}`,
    useBrowser: (select: (state: { view: BrowserView | null }) => unknown) => select({ view }),
    useTabInfo: () => ({ tab: seat }),
    t,
  }) as never as BrowserPanelProps
  const seat = { actions: { bindCommands: (commands: { refresh: () => void }) => { refresh = commands.refresh; return () => {} } } }
  const result = render(<BrowserPanel {...props(first)} />)
  const show = (view: BrowserView | null): void => { result.rerender(<BrowserPanel {...props(view)} />) }
  return { ...calls, describe, quote, openSettings, redetect, show, refresh: () => refresh?.() }
}

const address = () => screen.getByLabelText<HTMLInputElement>(en.address)
const shownPage = () => FakeSocket.all.filter(socket => socket.readyState !== 3).map(socket => socket.url)

it('opens an address in the browser it starts', async () => {
  const { go } = setup(null)
  expect(screen.getByText(en.shared)).toBeTruthy()
  expect(screen.getByLabelText<HTMLButtonElement>(en.back).disabled).toBe(true)
  fireEvent.submit(address())
  expect(go).not.toHaveBeenCalled()
  fireEvent.change(address(), { target: { value: 'localhost:3000' } })
  await act(async () => { fireEvent.submit(address()) })
  expect(go).toHaveBeenCalledWith(undefined, 'http://localhost:3000')
})

it('follows the agent, and the person\'s own choice until the agent moves on', () => {
  const tabs = [tab('t1'), tab('t2'), tab('t3', { title: '' })]
  const { show } = setup({ running: true, current: 't1', tabs })
  expect(address().value).toBe('http://localhost/t1')
  expect(shownPage()).toEqual(['ws://host/t1'])
  fireEvent.click(screen.getByText('Page t2'))
  expect(shownPage()).toEqual(['ws://host/t2'])
  show({ running: true, current: 't1', tabs: tabs.map(entry => ({ ...entry, loading: true })) })
  expect(shownPage()).toEqual(['ws://host/t2'])
  show({ running: true, current: 't3', tabs })
  expect(shownPage()).toEqual(['ws://host/t3'])
  expect(screen.getByText(en.untitled)).toBeTruthy()
  show({ running: true, current: 't1', tabs })
  expect(shownPage()).toEqual(['ws://host/t1'])
  show({ running: false, tabs: [] })
  expect(shownPage()).toEqual([])
})

it('keeps an unfinished navigation and its error out of another tab', async () => {
  const { go } = setup({ running: true, current: 't1', tabs: [tab('t1'), tab('t2')] })
  const pending = Promise.withResolvers<BrowserFailure>()
  go.mockReturnValueOnce(pending.promise)
  fireEvent.change(address(), { target: { value: 'localhost:9999' } })
  fireEvent.submit(address())
  fireEvent.click(screen.getByText('Page t2'))
  expect(address().value).toBe('http://localhost/t2')
  fireEvent.change(address(), { target: { value: 'localhost:8888' } })
  await act(async () => { pending.resolve({ reason: 'gateway/internal', message: 'failed t1' }) })
  expect(screen.queryByRole('alert')).toBeNull()
  expect(address().value).toBe('localhost:8888')
})

it('operates the shown tab', async () => {
  const { history, close, resize, open, refresh } = setup({ running: true, current: 't1', tabs: [tab('t1')] })
  for (const [label, action] of [[en.back, 'back'], [en.forward, 'forward'], [en.reload, 'reload']] as const) {
    await act(async () => { fireEvent.click(screen.getByLabelText(label)) })
    expect(history).toHaveBeenLastCalledWith('t1', action)
  }
  await act(async () => { refresh() })
  expect(history).toHaveBeenCalledTimes(4)
  await act(async () => { fireEvent.click(screen.getByLabelText(en.fit)) })
  expect(resize).toHaveBeenCalledWith('t1', 0, 0)
  await act(async () => { fireEvent.click(screen.getByLabelText(en.newTab)) })
  expect(open).toHaveBeenCalled()
  await act(async () => { fireEvent.click(screen.getByLabelText('Close “Page t1”')) })
  expect(close).toHaveBeenCalledWith('t1')
})

it('explains a refusal, and offers to ask only where asking helps', async () => {
  const { show, go } = setup({ running: true, current: 't1', tabs: [tab('t1', { refused: { url: 'https://example.com/', code: 'NEEDS_REQUEST_ACCESS' } })] })
  expect(screen.getByRole('alert').textContent).toContain('The page tried to open https://example.com, which you have not allowed')
  // An address that redirects to a site nobody allowed fails with the same refusal.
  go.mockResolvedValueOnce({ reason: 'NEEDS_REQUEST_ACCESS', message: 'refused' })
  await act(async () => { fireEvent.submit(address()) })
  expect(screen.getByRole('alert').textContent).toContain(en.ask)
  go.mockResolvedValueOnce({ reason: 'ACCESS_DENIED', message: 'no' })
  await act(async () => { fireEvent.click(screen.getByText(en.ask)) })
  expect(go).toHaveBeenCalledWith('t1', 'https://example.com/')
  expect(screen.getByRole('alert').textContent).toBe(en['error.denied'])
  show({ running: true, current: 't2', tabs: [tab('t2', { refused: { url: 'https://example.com/', code: 'LOCAL_ONLY_BLOCKED' } })] })
  expect(screen.getByRole('alert').textContent).toContain(en['error.localOnly'])
  expect(screen.getByRole('button', { name: en.openSettings })).toBeTruthy()
  go.mockResolvedValueOnce({ reason: 'gateway/internal', message: 'broken' })
  fireEvent.change(address(), { target: { value: 'localhost' } })
  await act(async () => { fireEvent.submit(address()) })
  expect(screen.getByRole('alert').textContent).toBe('That did not work: broken')
  expect(address().value).toBe('localhost')
})

it('draws pictures and sends the mouse, keys, and composed text', async () => {
  setup({ running: true, current: 't1', tabs: [tab('t1')] })
  const socket = FakeSocket.last
  act(() => { socket.open() })
  await act(async () => { socket.receive('picture') })
  const canvas = document.querySelector('canvas') as HTMLCanvasElement
  expect([canvas.width, canvas.height, drawImage.mock.calls.length]).toEqual([640, 400, 1])
  const keyboard = screen.getByLabelText<HTMLTextAreaElement>('Web page: Page t1')
  expect(keyboard.closest('[data-shortcut-region]')?.getAttribute('data-shortcut-region')).toBe('terminal')
  socket.sent.length = 0
  fireEvent.mouseDown(canvas, { clientX: 200, clientY: 150, button: 0, buttons: 1, detail: 1 })
  expect(document.activeElement).toBe(keyboard)
  fireEvent.mouseUp(canvas, { clientX: 200, clientY: 150, button: 0, detail: 1 })
  expect(fireEvent.wheel(canvas, { deltaY: 10 })).toBe(false)
  fireEvent.keyDown(keyboard, { key: 'a', code: 'KeyA' })
  expect(fireEvent.keyDown(keyboard, { key: 'r', code: 'KeyR', metaKey: true })).toBe(false)
  keyboard.value = 'に'
  fireEvent.compositionEnd(keyboard)
  expect(keyboard.value).toBe('')
  expect(socket.sent).toMatchObject([
    { type: 'mouse', event: 'down', x: 400, y: 300 }, { type: 'mouse', event: 'up' }, { type: 'mouse', event: 'wheel', deltaY: 10 },
    { type: 'key', text: 'a' }, { type: 'text', text: 'に' },
  ])
  act(() => { socket.close(1006) })
  expect(screen.getByText(en.lost).getAttribute('role')).toBe('status')
})

const PAY: BrowserElementView = { ref: 'e3', role: 'button', name: 'Pay', tag: 'button', selector: '#pay', box: { x: 100, y: 60, width: 80, height: 20 } }

async function startPicking() {
  const started = setup({ running: true, current: 't1', tabs: [tab('t1')] })
  const socket = FakeSocket.last
  act(() => { socket.open() })
  // Input counts only after the first picture.
  await act(async () => { socket.receive('picture') })
  const toggle = screen.getByRole('button', { name: en.pick })
  const status = screen.getAllByRole('status')[0] as HTMLElement
  expect(status.textContent).toBe('')
  fireEvent.click(toggle)
  expect(toggle.getAttribute('aria-pressed')).toBe('true')
  expect(status.textContent).toBe(en['pick.hint'])
  socket.sent.length = 0
  const keyboard = screen.getByLabelText<HTMLTextAreaElement>('Web page: Page t1')
  expect(document.activeElement).toBe(keyboard)
  return { ...started, socket, toggle, status, keyboard, canvas: document.querySelector('canvas') as HTMLCanvasElement }
}

it('adds the clicked element to the message, and the page gets no click', async () => {
  const { describe, quote, socket, toggle, status, canvas } = await startPicking()
  describe.mockResolvedValue(PAY)
  fireEvent.mouseMove(canvas, { clientX: 60, clientY: 35 })
  await vi.waitFor(() => { expect(screen.getByText('Pay')).toBeTruthy() })
  expect(describe).toHaveBeenCalledWith('t1', { x: 120, y: 70 })
  fireEvent.wheel(canvas, { deltaY: 10 })
  expect(screen.queryByText('Pay')).toBeNull()
  fireEvent.mouseDown(canvas, { clientX: 60, clientY: 35, button: 2, detail: 1 })
  expect(quote).not.toHaveBeenCalled()
  await act(async () => { fireEvent.mouseDown(canvas, { clientX: 60, clientY: 35, button: 0, detail: 1 }) })
  fireEvent.mouseUp(canvas, { clientX: 60, clientY: 35, button: 0, detail: 1 })
  expect(quote).toHaveBeenCalledExactlyOnceWith(PAY, { id: 't1', url: 'http://localhost/t1' })
  expect(toggle.getAttribute('aria-pressed')).toBe('false')
  expect(status.textContent).toBe('Added to your message: Pay')
  expect(socket.sent).toMatchObject([{ type: 'mouse', event: 'wheel' }])
  // The page gets the mouse again.
  fireEvent.mouseDown(canvas, { clientX: 60, clientY: 35, button: 0, detail: 1 })
  fireEvent.mouseUp(canvas, { clientX: 60, clientY: 35, button: 0, detail: 1 })
  expect(socket.sent.slice(1)).toMatchObject([{ event: 'down' }, { event: 'up' }])
})

it('picks with the keyboard, which only moves through the page', async () => {
  const { describe, quote, socket, toggle, status, keyboard } = await startPicking()
  describe.mockResolvedValue(PAY)
  fireEvent.keyDown(keyboard, { key: 'Tab', code: 'Tab' })
  await act(async () => { fireEvent.keyUp(keyboard, { key: 'Tab', code: 'Tab' }) })
  expect(describe).toHaveBeenCalledWith('t1', null)
  expect(screen.getByText('Pay')).toBeTruthy()
  fireEvent.keyDown(keyboard, { key: 'x', code: 'KeyX' })
  keyboard.value = 'pasted'
  fireEvent.input(keyboard)
  quote.mockReturnValueOnce(false)
  // The Enter that pressed the button ends here, and a held one picks only when it is released.
  await act(async () => {
    fireEvent.keyDown(keyboard, { key: 'Enter', code: 'Enter', repeat: true })
    fireEvent.keyUp(keyboard, { key: 'Enter', code: 'Enter' })
    fireEvent.keyDown(keyboard, { key: 'Enter', code: 'Enter' })
  })
  expect(quote).not.toHaveBeenCalled()
  await act(async () => { fireEvent.keyUp(keyboard, { key: 'Enter', code: 'Enter' }) })
  expect(quote).toHaveBeenCalledOnce()
  expect(status.textContent).toBe('The message box takes nothing right now, so Pay was not added.')
  expect(socket.sent).toMatchObject([{ type: 'key', key: 'Tab', event: 'down' }, { type: 'key', key: 'Tab', event: 'up' }])
  expect(document.activeElement).toBe(toggle)
  fireEvent.click(toggle)
  fireEvent.keyDown(keyboard, { key: 'Escape', code: 'Escape' })
  expect(toggle.getAttribute('aria-pressed')).toBe('false')
  expect(status.textContent).toBe('')
  expect(quote).toHaveBeenCalledOnce()
})

it('ends picking when another tab is shown', async () => {
  const { show, toggle } = await startPicking()
  show({ running: true, current: 't2', tabs: [tab('t1'), tab('t2')] })
  expect(toggle.getAttribute('aria-pressed')).toBe('false')
})

it('shows unavailable details, locked message, stop control, and missing-browser actions', async () => {
  const { go, stop, openSettings, redetect, show } = setup({ running: false, available: false, tabs: [] })
  expect(screen.getByText(en.unavailable)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en.openSettings }))
  expect(openSettings).toHaveBeenCalledTimes(1)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en['settings.redetect'] })) })
  expect(redetect).toHaveBeenCalledTimes(1)

  show({ running: true, tabs: [tab('t1')] })
  await act(async () => { fireEvent.click(screen.getByLabelText(en.stop)) })
  expect(stop).toHaveBeenCalledTimes(1)

  go.mockResolvedValueOnce({ reason: 'BROWSER_UNAVAILABLE', message: 'No browser at http://127.0.0.1:9222' })
  fireEvent.change(address(), { target: { value: 'localhost:3000' } })
  await act(async () => { fireEvent.submit(address()) })
  expect(screen.getByRole('alert').textContent).toContain('No browser at http://127.0.0.1:9222')

  go.mockResolvedValueOnce({ reason: 'BROWSER_LOCKED', message: 'locked' })
  await act(async () => { fireEvent.submit(address()) })
  expect(screen.getByRole('alert').textContent).toBe(en['error.locked'])
})
