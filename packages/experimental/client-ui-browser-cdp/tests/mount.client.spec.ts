// @vitest-environment jsdom
/** Registration of the panel and the approval card, and when the panel opens by itself. */

import { Context, Service } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { RemoteResult, TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { fileAddressFor } from '@deepseek-ai/dsh-util-workspace-path'
import { afterEach, expect, it, vi } from 'vitest'
import { BrowserOpener, type BrowserOpenerInjected } from '../src/client/BrowserOpener.tsx'
import { BrowserPanel } from '../src/client/BrowserPanel.tsx'
import { BrowserSettings } from '../src/client/BrowserSettings.tsx'
import { BrowserTitle } from '../src/client/BrowserTitle.tsx'
import type { BrowserInjected } from '../src/client/face.ts'
import { inject, mountBrowserUi } from '../src/client/mount.ts'
import { SiteApproval } from '../src/client/SiteApproval.tsx'
import type { BrowserElementView, BrowserView } from '../src/types.ts'

const REMOTE: TypertRemoteContribution = { package: '@deepseek-ai/dsh-client-ui-browser-cdp', descriptors: [] }
const S1 = 's1' as SessionId
const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })

const OK: RemoteResult<undefined> = { ok: true, value: undefined }
const settle = () => new Promise((resolve) => { setTimeout(resolve, 0) })

const scope = {
  getSnapshot: () => ({ status: 'ready', value: undefined, writable: true }), subscribe: () => () => {},
}

async function setup() {
  const ctx = new Context()
  contexts.push(ctx)
  const unmount = vi.fn(async () => {})
  class Remote extends Service {
    constructor() { super(ctx, 'remote') }
    async $mount() { return unmount }
  }
  const { readable, writable } = new TransformStream<BrowserView, BrowserView>()
  const writer = writable.getWriter()
  const browserUi = {
    follow: () => Object.assign((async function* () { yield* readable })(), { dispose() {} }),
    open: vi.fn(async (): Promise<RemoteResult<string>> => ({ ok: true, value: 't1' })),
    openUrl: vi.fn(async (): Promise<RemoteResult<string>> => ({ ok: true, value: 't1' })),
    stop: vi.fn(async () => OK),
    status: vi.fn(async () => ({ ok: true, value: { available: true, mode: 'auto', target: '/opt/chrome' } })),
    testEndpoint: vi.fn(async () => ({ ok: true, value: { ok: true, product: 'Chrome/136' } })),
    navigate: vi.fn(async (): Promise<RemoteResult<undefined>> => OK),
    describeElement: vi.fn(async (): Promise<RemoteResult<BrowserElementView | null>> => ({ ok: true, value: null })),
    history: vi.fn(async () => OK), closeTab: vi.fn(async () => OK), resize: vi.fn(async () => OK),
  }
  Object.assign(new Remote(), { browserUi })
  ctx.provide('remote:browserUi', browserUi)
  ctx.provide('locale', new LocaleRuntime(ctx))
  ctx.locale.setLocale('en')
  const input = { insertQuote: vi.fn(() => true), focus: vi.fn() }
  const session = { get: vi.fn((_name: string): unknown => ({ input: { for: () => input } })) }
  ctx.provide('sessions', { scope: () => session } as never)
  ctx.provide('uiSession', { pendingInteractions: { getSnapshot: () => new Map() } } as never)
  const tabs: { id: string; kind: string }[] = []
  const openResourceIn = vi.fn()
  const openTabIn = vi.fn((_session: SessionId, kind: string) => { tabs.push({ id: kind, kind }) })
  ctx.provide('sidebarRight', { tabsIn: () => tabs, openTabIn, openResourceIn } as never)
  ctx.provide('configForms', { get: () => scope } as never)
  const register = vi.fn((_definition: { id: string; kind: string; patterns?: unknown }) => () => {})
  ctx.provide('sidebarRightTabs', { register } as never)
  await ctx.use(SlotRegistry)
  ctx.slots.register({ name: 'root', children: {
    'conversation.composer': { kind: 'chain', scope: 'session' },
    'conversation.session.header.actions': { kind: 'list', scope: 'session' },
    'plugins.bundle.config': { kind: 'keyed', scope: 'root' },
    'sidebar.right.pane.tab': { kind: 'keyed', scope: 'session' },
    'sidebar.right.pane.tab.title': { kind: 'keyed', scope: 'session' },
  } } as never, () => null)
  let dispose: (() => Promise<void>) | undefined
  await ctx.use({ inject: [...inject], apply: async (plugin: Context) => { dispose = await mountBrowserUi(plugin, REMOTE) } })
  const entry = (slot: Parameters<typeof ctx.slots.entries>[0], component: unknown) =>
    ctx.slots.entries(slot).find(candidate => candidate.component === component)
  const face = entry('sidebar.right.pane.tab', BrowserPanel)?.inject?.(S1 as never) as never as BrowserInjected & BrowserOpenerInjected
  const push = async (view: BrowserView): Promise<void> => {
    await writer.write(view)
    await settle()
  }
  return {
    input, session, unmount, browserUi, register, tabs, openTabIn, openResourceIn, entry, face, push,
    dispose: async () => { await dispose?.() },
  }
}

const view = (...ids: string[]): BrowserView => ({
  running: true, tabs: ids.map(id => ({ id, url: '', title: '', loading: false, width: 1, height: 1 })),
})

it('registers a tab type that claims no address, and withdraws everything', async () => {
  const { register, entry, dispose, unmount } = await setup()
  expect(register).toHaveBeenCalledWith(expect.objectContaining({ kind: 'agent-browser' }))
  expect(register.mock.calls[0]?.[0].patterns).toBeUndefined()
  expect(entry('sidebar.right.pane.tab.title', BrowserTitle)).toBeDefined()
  expect(entry('conversation.session.header.actions', BrowserOpener)).toBeDefined()
  expect(entry('conversation.composer', SiteApproval)).toBeDefined()
  expect(entry('plugins.bundle.config', BrowserSettings)?.options.key).toBe('@deepseek-ai/dsh-browser-bundle')
  await dispose()
  expect(entry('sidebar.right.pane.tab', BrowserPanel)).toBeUndefined()
  expect(unmount).toHaveBeenCalledTimes(1)
})

it('opens the panel once for each browser the agent starts', async () => {
  const { face, push, openTabIn, tabs } = await setup()
  const release = face.watchBrowser()
  await push({ running: false, tabs: [] })
  await push({ running: true, tabs: [] })
  expect(openTabIn).not.toHaveBeenCalled()
  await push(view('t1'))
  expect(openTabIn).toHaveBeenCalledWith(S1, 'agent-browser')
  tabs.length = 0
  await push(view('t1', 't2'))
  await push(view())
  await push(view('t3'))
  expect(openTabIn).toHaveBeenCalledTimes(1)
  await push({ running: false, tabs: [] })
  await push(view('t1'))
  expect(openTabIn).toHaveBeenCalledTimes(2)
  await push({ running: false, tabs: [] })
  await push(view('t1'))
  expect(openTabIn).toHaveBeenCalledTimes(2)
  release()
})

it('opens each page the agent writes once, and none written before this window looked', async () => {
  const { face, push, openResourceIn } = await setup()
  const release = face.watchBrowser()
  const wrote = (id: number, path: string) => push({ running: false, tabs: [], written: { id, path } })
  await wrote(1, '/work/old.html')
  await wrote(1, '/work/old.html')
  expect(openResourceIn).not.toHaveBeenCalled()
  await wrote(2, '/work/new page.html')
  await wrote(3, '/work/new page.html')
  expect(openResourceIn.mock.calls).toEqual([[S1, fileAddressFor(S1, undefined, '/work/new page.html')]])
  // The Host started again and counts anew.
  await push({ running: false, tabs: [] })
  await wrote(1, '/work/other.html')
  expect(openResourceIn).toHaveBeenCalledTimes(2)
  release()
})

it('starts a tab for an address when none is shown, and reports the first failure', async () => {
  const { face, browserUi } = await setup()
  await expect(face.go(undefined, 'https://example.com')).resolves.toBeUndefined()
  expect(browserUi.openUrl).toHaveBeenCalledWith(S1, 'https://example.com')
  await face.go('t2', 'https://example.com')
  expect(browserUi.navigate).toHaveBeenCalledWith(S1, 't2', 'https://example.com')
  expect(browserUi.open).not.toHaveBeenCalled()
  browserUi.openUrl.mockResolvedValueOnce({ ok: false, error: new RemoteError('browserUi/failed', 'none', { reason: 'BROWSER_UNAVAILABLE' }) })
  await expect(face.go(undefined, 'https://example.com')).resolves.toEqual({ reason: 'BROWSER_UNAVAILABLE', message: 'none' })
  browserUi.navigate.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'broken', {}) })
  await expect(face.go('t2', 'https://example.com')).resolves.toEqual({ reason: 'gateway/internal', message: 'broken' })
})

it('describes an element, and adds it to the message box without sending', async () => {
  const { face, browserUi, input, session } = await setup()
  const element: BrowserElementView = {
    ref: 'e3', role: 'button', name: 'Pay', tag: 'button', selector: '#pay', box: { x: 1, y: 2, width: 3, height: 4 },
  }
  await expect(face.describe('t1', { x: 5, y: 6 })).resolves.toBeUndefined()
  expect(browserUi.describeElement).toHaveBeenCalledWith(S1, 't1', { x: 5, y: 6 })
  browserUi.describeElement.mockResolvedValueOnce({ ok: true, value: element })
  await expect(face.describe('t1', null)).resolves.toBe(element)
  expect(face.quote(element, { id: 't1', url: 'http://localhost/' })).toBe(true)
  expect(input.insertQuote).toHaveBeenCalledWith(expect.stringContaining('e3 in tab t1'), expect.objectContaining({ label: 'Pay', detail: '<button>' }))
  expect(input.focus).toHaveBeenCalledOnce()
  input.insertQuote.mockReturnValueOnce(false)
  expect(face.quote(element, { id: 't1', url: '' })).toBe(false)
  session.get.mockReturnValueOnce(undefined)
  expect(face.quote(element, { id: 't1', url: '' })).toBe(false)
  expect(input.focus).toHaveBeenCalledOnce()
})

it('evicts cached session face when the last subscriber leaves', async () => {
  const { entry } = await setup()
  const injectFace = entry('sidebar.right.pane.tab', BrowserPanel)?.inject as unknown as (id: SessionId) => BrowserInjected & BrowserOpenerInjected
  const first = injectFace(S1)
  const second = injectFace(S1)
  expect(second).toBe(first)
  const release = first.watchBrowser()
  release()
  const third = injectFace(S1)
  expect(third).not.toBe(first)
})
