/** The panel's Remote follows a browser and reports its refusals. */

import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { BrowserError, BrowserSessionError } from '@deepseek-ai/dsh-browser-cdp'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { afterEach, expect, it, vi } from 'vitest'
import BrowserUiController from '../src/index.ts'
import type { BrowserView } from '../src/types.ts'

const S1 = 's1' as SessionId
const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })

async function setup() {
  const listeners = new Set<() => void>()
  const state: { view: BrowserView } = { view: { running: false, tabs: [] } }
  const browser = {
    view: () => state.view,
    watch: (_id: SessionId, listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) },
    open: vi.fn(async () => 't1'), openUrl: vi.fn(async () => 't1'), stop: vi.fn(async () => {}),
    status: vi.fn(async () => ({ available: true, mode: 'auto', target: '/opt/chrome' })),
    testEndpoint: vi.fn(async () => ({ ok: true, product: 'Chrome/136' })),
    describeElement: vi.fn(async () => null),
    navigate: vi.fn(async () => {}), history: vi.fn(async () => {}), close: vi.fn(async () => {}), resize: vi.fn(async () => {}),
  }
  const ctx = new Context()
  contexts.push(ctx)
  ctx.provide('browserCdp', browser as never)
  const fiber = ctx.use(BrowserUiController)
  await fiber
  const change = (view: BrowserView): void => {
    state.view = view
    for (const listener of [...listeners]) listener()
  }
  return { ctx, fiber, browser, listeners, change }
}

it('streams the state now and after each change until it is stopped', async () => {
  const { ctx, fiber, listeners, change } = await setup()
  const stop = new AbortController()
  const states = ctx.browserUi.follow(S1, stop.signal)[Symbol.asyncIterator]()
  expect((await states.next()).value).toEqual({ running: false, tabs: [] })
  // A change while the reader still holds the last state is not lost.
  change({ running: true, tabs: [] })
  expect((await states.next()).value).toEqual({ running: true, tabs: [] })
  const next = states.next()
  stop.abort()
  expect((await next).done).toBe(true)
  expect(listeners.size).toBe(0)

  const other = ctx.browserUi.follow(S1, new AbortController().signal)[Symbol.asyncIterator]()
  await other.next()
  const last = other.next()
  await fiber.dispose()
  expect((await last).done).toBe(true)
})

it('passes operations on and names the reason of a refusal', async () => {
  const { ctx, browser } = await setup()
  const { signal } = new AbortController()
  const agent = { id: S1 } as Agent
  await expect(ctx.browserUi.open(agent, signal)).resolves.toBe('t1')
  await expect(ctx.browserUi.openUrl(agent, 'https://example.com/', signal)).resolves.toBe('t1')
  await ctx.browserUi.stop(S1)
  await expect(ctx.browserUi.status(true)).resolves.toEqual({ available: true, mode: 'auto', target: '/opt/chrome' })
  await expect(ctx.browserUi.testEndpoint('http://127.0.0.1:9222', signal)).resolves.toEqual({ ok: true, product: 'Chrome/136' })
  await ctx.browserUi.navigate(agent, 't1', 'https://example.com/', signal)
  await ctx.browserUi.history(S1, 't1', 'back', signal)
  await ctx.browserUi.resize(S1, 't1', 640, 480, signal)
  await expect(ctx.browserUi.describeElement(S1, 't1', { x: 1, y: 2 }, signal)).resolves.toBeNull()
  expect(browser.describeElement).toHaveBeenCalledWith(S1, 't1', { x: 1, y: 2 }, signal)
  await ctx.browserUi.closeTab(S1, 't1')
  expect(browser.openUrl).toHaveBeenCalledWith(agent, 'https://example.com/', signal)
  expect(browser.stop).toHaveBeenCalledWith(S1)
  expect(browser.status).toHaveBeenCalledWith(true)
  expect(browser.testEndpoint).toHaveBeenCalledWith('http://127.0.0.1:9222', signal)
  expect(browser.navigate).toHaveBeenCalledWith(agent, 't1', 'https://example.com/', signal)
  expect(browser.history).toHaveBeenCalledWith(S1, 't1', 'back', signal)
  expect(browser.resize).toHaveBeenCalledWith(S1, 't1', { width: 640, height: 480 }, signal)
  expect(browser.close).toHaveBeenCalledWith(S1, 't1')
  browser.navigate.mockRejectedValueOnce(new BrowserError('no', 'ORIGIN_BLOCKED'))
  await expect(ctx.browserUi.navigate(agent, 't1', 'https://example.com/', signal))
    .rejects.toMatchObject({ code: 'browserUi/failed', message: 'no', details: { reason: 'ORIGIN_BLOCKED' } })
  browser.open.mockRejectedValueOnce(new BrowserSessionError('locked', 'BROWSER_LOCKED'))
  await expect(ctx.browserUi.open(agent, signal))
    .rejects.toMatchObject({ code: 'browserUi/failed', message: 'locked', details: { reason: 'BROWSER_LOCKED' } })
  browser.open.mockRejectedValueOnce(new TypeError('defect'))
  await expect(ctx.browserUi.open(agent, signal)).rejects.toThrow(TypeError)
})
