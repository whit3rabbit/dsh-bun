// @vitest-environment jsdom
/** The panel shows the tab in use, reports refusals, and passes input to the page. */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BrowserPanel, type BrowserPanelProps } from '../src/client/BrowserPanel.tsx'
import type { BrowserFailure, BrowserInjected } from '../src/client/face.ts'
import { en, type BrowserPanelKey } from '../src/client/locales.ts'
import type { BrowserTabView, BrowserView } from '../src/types.ts'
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
  const openSettings = vi.fn()
  const redetect = vi.fn(async () => ({ available: true, mode: 'auto' as const, target: '/opt/chrome' }))
  let refresh: (() => void) | undefined
  const props = (view: BrowserView | null) => ({
    ...calls as Partial<BrowserInjected>,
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
  return { ...calls, openSettings, redetect, show, refresh: () => refresh?.() }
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
  expect(screen.getByRole('status').textContent).toBe(en.lost)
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
