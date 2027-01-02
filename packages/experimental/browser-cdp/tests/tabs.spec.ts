import { describe, expect, it, vi } from 'vitest'
import { CdpConnection, type CdpTransport } from '../src/cdp.ts'
import { SitePolicy } from '../src/policy.ts'
import { BrowserTabs, type Tab } from '../src/tabs.ts'

/** A browser that accepts every command and opens one page per `Target.createTarget`. */
async function fakeBrowser(maxTabs = 3) {
  const sent: { method: string; params: Record<string, unknown>; sessionId?: string }[] = []
  let receive: (message: string) => void = () => {}
  let targets = 0
  let failing: string | undefined
  let silent: string | undefined
  const held: (() => void)[] = []
  const emit = (message: unknown): void => { receive(JSON.stringify(message)) }
  const attach = (targetId: string, openerId?: string): void => {
    emit({ method: 'Target.attachedToTarget', params: { sessionId: `s-${targetId}`, targetInfo: { targetId, type: 'page', url: '', title: '', openerId } } })
  }
  const transport: CdpTransport = {
    send(text) {
      const message = JSON.parse(text) as { id: number; method: string; params: Record<string, unknown>; sessionId?: string }
      sent.push(message)
      const answer = (): void => {
        if (message.method === failing) {
          emit({ id: message.id, error: { message: 'gone' } })
          return
        }
        const targetId = `T${targets}`
        const result = message.method === 'Target.getTargets' ? { targetInfos: [] } : { targetId }
        if (message.method === 'Target.createTarget') {
          targets++
          attach(targetId)
        }
        emit({ id: message.id, result })
      }
      if (message.method === silent) held.push(answer)
      else queueMicrotask(answer)
    },
    listen(onMessage) { receive = onMessage },
    close() {},
  }
  const policy = new SitePolicy(
    () => ({ localOnly: false, allowLoopbackWithoutPrompt: true, allowedOrigins: ['https://ok.test'], blockedOrigins: [] }),
    () => ({ ports: [1], hosts: [] }),
    () => [],
  )
  const tabs = await BrowserTabs.open(
    new CdpConnection(transport, 1_000), policy,
    { maxTabs, operationTimeoutMs: 200, maxConsoleEntries: 2, maxNetworkEntries: 2 }, { width: 10, height: 10 },
  )
  const event = (tab: Tab, method: string, params: Record<string, unknown>): void => { emit({ method, params, sessionId: tab.sessionId }) }
  return {
    tabs, sent, attach, event,
    emitTo: (sessionId: string, method: string, params: Record<string, unknown>) => { emit({ method, params, sessionId }) },
    fail: (method: string) => { failing = method },
    /** Leave a command unanswered until the returned function runs. */
    hold: (method: string) => {
      silent = method
      return () => {
        silent = undefined
        for (const answer of held.splice(0)) answer()
      }
    },
    arrive: (tab: Tab, url: string) => { event(tab, 'Page.frameNavigated', { frame: { id: tab.targetId, url, loaderId: url } }) },
    pause: (tab: Tab, url: string, frameId = tab.targetId, networkId = url) => {
      event(tab, 'Fetch.requestPaused', { requestId: `r-${url}`, networkId, frameId, request: { url } })
      return sent.at(-1)?.method
    },
    navigations: () => sent.filter(entry => entry.method === 'Page.navigate').map(entry => entry.params.url),
  }
}

describe('navigation gate', () => {
  it('covers a new page before the page runs', async () => {
    const { tabs, sent } = await fakeBrowser()
    await tabs.create()
    const methods = sent.map(entry => entry.method)
    expect(methods.indexOf('Fetch.enable')).toBeGreaterThan(0)
    expect(methods.indexOf('Fetch.enable')).toBeLessThan(methods.indexOf('Runtime.runIfWaitingForDebugger'))
  })

  it('judges the main page and leaves frames to the proxy', async () => {
    const { tabs, pause } = await fakeBrowser()
    const tab = await tabs.create()
    expect(pause(tab, 'https://no.test/', 'child')).toBe('Fetch.continueRequest')
    expect(pause(tab, 'https://ok.test/')).toBe('Fetch.continueRequest')
    expect(tab.refused).toBeUndefined()
    expect(pause(tab, 'https://no.test/')).toBe('Fetch.failRequest')
    expect(tab.refused).toMatchObject({ code: 'NEEDS_REQUEST_ACCESS', url: 'https://no.test/' })
  })

  it('lets local pages, but not public ones, use the permission for this computer', async () => {
    const { tabs, pause, arrive } = await fakeBrowser()
    const tab = await tabs.create()
    arrive(tab, 'http://localhost:3000/')
    expect(pause(tab, 'http://localhost:4000/')).toBe('Fetch.continueRequest')
    // A redirect counts as started by the server that sent it.
    expect(pause(tab, 'https://ok.test/', tab.targetId, 'chain')).toBe('Fetch.continueRequest')
    expect(pause(tab, 'http://localhost:4000/', tab.targetId, 'chain')).toBe('Fetch.failRequest')
    arrive(tab, 'https://ok.test/')
    expect(pause(tab, 'http://localhost:4000/')).toBe('Fetch.failRequest')
  })

  it('does not lend the caller\'s permission to a page that moves at the same time', async () => {
    const { tabs, pause, arrive } = await fakeBrowser()
    const tab = await tabs.create()
    arrive(tab, 'https://ok.test/')
    const opening = tabs.navigate(tab, 'http://localhost:3000/#part', 'commit', 500)
    expect(pause(tab, 'http://localhost:4000/')).toBe('Fetch.failRequest')
    tab.refused = undefined
    expect(pause(tab, 'http://localhost:3000/')).toBe('Fetch.continueRequest')
    arrive(tab, 'http://localhost:3000/#part')
    await expect(opening).resolves.toBeUndefined()
  })

  it('leaves a page that arrived without a request and is not allowed', async () => {
    const { tabs, pause, arrive, navigations } = await fakeBrowser()
    const tab = await tabs.create()
    pause(tab, 'https://ok.test/a')
    arrive(tab, 'https://ok.test/a')
    arrive(tab, 'https://ok.test/prefetched')
    arrive(tab, 'chrome-error://chromewebdata/')
    expect(navigations()).toEqual([])
    arrive(tab, 'https://no.test/prefetched')
    expect(navigations()).toEqual(['about:blank'])
    expect(tab.refused).toMatchObject({ code: 'NEEDS_REQUEST_ACCESS', url: 'https://no.test/prefetched' })
  })
})

describe('tabs', () => {
  it('closes a popup over the limit without letting it load anything', async () => {
    const { tabs, sent, attach } = await fakeBrowser(1)
    await tabs.create()
    const before = sent.length
    attach('P1', 'T0')
    await vi.waitFor(() => { expect(sent.at(-1)?.method).toBe('Target.closeTarget') })
    expect(sent.slice(before).map(entry => [entry.method, entry.params])).toEqual([
      ['Fetch.enable', { patterns: [{ requestStage: 'Request' }] }],
      ['Runtime.runIfWaitingForDebugger', {}],
      ['Target.closeTarget', { targetId: 'P1' }],
    ])
    expect(tabs.list()).toHaveLength(1)
  })

  it('refuses each of several tabs opened at once beyond the limit', async () => {
    const { tabs } = await fakeBrowser(1)
    const results = await Promise.allSettled([tabs.create(), tabs.create(), tabs.create()])
    expect(results.map(result => result.status === 'fulfilled' ? 'open' : (result.reason as { code?: string }).code).sort()).toEqual(['CDP_FAILED', 'CDP_FAILED', 'open'])
    expect(tabs.list()).toHaveLength(1)
  })

  it.each(['Target.createTarget', 'Page.enable'])('stops waiting for a new tab while %s is unanswered, and closes it later', async (method) => {
    const { tabs, sent, hold } = await fakeBrowser()
    const release = hold(method)
    const controller = new AbortController()
    const reason = new Error('stopped')
    const canceled = expect(tabs.create(controller.signal)).rejects.toBe(reason)
    controller.abort(reason)
    await canceled
    await expect(tabs.create()).rejects.toMatchObject({ code: 'CDP_TIMEOUT' })
    release()
    await vi.waitFor(() => { expect(sent.filter(entry => entry.method === 'Target.closeTarget')).toHaveLength(2) })
    expect(tabs.list()).toEqual([])
  })

  it('keeps a page paused when the gate cannot be installed', async () => {
    const { tabs, sent, fail } = await fakeBrowser()
    fail('Fetch.enable')
    await expect(tabs.create()).rejects.toMatchObject({ code: 'CDP_FAILED' })
    expect(sent.map(entry => entry.method)).not.toContain('Runtime.runIfWaitingForDebugger')
    expect(tabs.list()).toEqual([])
  })

  it('reports a page that never arrives and a canceled wait', async () => {
    const { tabs } = await fakeBrowser()
    const tab = await tabs.create()
    await expect(tabs.navigate(tab, 'https://ok.test/', 'load', 20)).rejects.toMatchObject({ code: 'CDP_TIMEOUT' })
    const controller = new AbortController()
    const waiting = tabs.navigate(tab, 'https://ok.test/', 'load', 5_000, controller.signal)
    const reason = new Error('stopped')
    setTimeout(() => { controller.abort(reason) }, 10)
    await expect(waiting).rejects.toBe(reason)
  })

  it('follows frames with their own process, also nested ones, and forgets them', async () => {
    const { tabs, sent, emitTo } = await fakeBrowser()
    const tab = await tabs.create()
    const attach = (from: string, id: string) => {
      emitTo(from, 'Target.attachedToTarget', { sessionId: id, targetInfo: { targetId: `f-${id}`, type: 'iframe', parentFrameId: `p-${id}` } })
    }
    attach(tab.sessionId, 'a')
    attach('a', 'b')
    expect([...tab.frameSessions.values()]).toMatchObject([{ sessionId: 'a', parentFrameId: 'p-a' }, { sessionId: 'b', parentFrameId: 'p-b' }])
    expect(sent.filter(entry => entry.method === 'Target.setAutoAttach').map(entry => entry.sessionId)).toEqual([undefined, tab.sessionId, 'a', 'b'])
    emitTo('a', 'Target.detachedFromTarget', { sessionId: 'b' })
    expect([...tab.frameSessions.keys()]).toEqual(['a'])
    for (let index = 0; index < 40; index++) attach(tab.sessionId, `x${index}`)
    expect(tab.frameSessions.size).toBe(30)
    expect(sent.filter(entry => entry.method === 'Target.detachFromTarget')).toHaveLength(11)
    await tabs.close(tab.id)
    attach('a', 'late')
    expect(tab.frameSessions.size).toBe(0)
  })

  it('lets something of the user go to a frame only when its site is allowed', async () => {
    const { tabs, arrive } = await fakeBrowser()
    const tab = await tabs.create()
    arrive(tab, 'https://ok.test/')
    const check = (address: string) => () => { tabs.assertSiteAllowed(tab, address) }
    for (const address of ['https://ok.test/frame', 'blob:https://ok.test/1', 'about:blank']) expect(check(address)).not.toThrow()
    for (const address of ['https://no.test/', 'blob:https://no.test/1', 'http://localhost:4000/']) {
      expect(check(address)).toThrow(expect.objectContaining({ code: 'NEEDS_REQUEST_ACCESS' }) as Error)
    }
    arrive(tab, 'http://localhost:3000/')
    expect(check('http://localhost:4000/')).not.toThrow()
    expect(tabs.refusesSite('http://127.0.0.1:1/')).toBe(true)
    expect(tabs.refusesSite('https://no.test/')).toBe(false)
  })

  it('keeps only the newest records', async () => {
    const { tabs, event } = await fakeBrowser()
    const tab = await tabs.create()
    for (const value of ['a', 'b', undefined]) event(tab, 'Runtime.consoleAPICalled', { type: 'log', args: [{ value }] })
    expect(tab.console.map(entry => entry.text)).toEqual(['b', 'undefined'])
    for (const id of ['1', '2', '3']) event(tab, 'Network.requestWillBeSent', { requestId: id, request: { method: 'GET', url: `https://ok.test/${id}` } })
    event(tab, 'Network.loadingFailed', { requestId: '3', errorText: 'net::ERR_FAILED' })
    expect(tab.network).toMatchObject([{ requestId: '2' }, { requestId: '3', failure: 'net::ERR_FAILED' }])
  })
})
