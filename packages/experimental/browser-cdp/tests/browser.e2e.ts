/** Runs an installed Chromium against local servers. Skipped where none is installed. */

import { createHash } from 'node:crypto'
import { createSocket } from 'node:dgram'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Duplex } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startAddressProxy, type RefusedRequest } from '../src/address-proxy.ts'
import { findBrowser, isExecutableFile } from '../src/executable.ts'
import { launchBrowser } from '../src/launch.ts'
import { SitePolicy, type SitePolicySettings } from '../src/policy.ts'
import { BrowserTabs, type Tab } from '../src/tabs.ts'

const executable = await findBrowser(process.env.DSH_TEST_BROWSER, {
  platform: process.platform, env: process.env, home: homedir(), usable: isExecutableFile,
}).catch(() => undefined)

const cleanups: (() => Promise<unknown>)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

type Handler = (req: IncomingMessage, res: ServerResponse) => void

async function serve(
  handler: Handler,
  onUpgrade?: (req: IncomingMessage, socket: Duplex) => void,
  onConnection?: () => void,
): Promise<number> {
  const server = createServer(handler)
  const sockets = new Set<Duplex>()
  server.on('connection', (socket) => {
    sockets.add(socket)
    onConnection?.()
  })
  server.on('upgrade', onUpgrade ?? ((_req, socket) => { socket.destroy() }))
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  cleanups.push(() => new Promise<void>((resolve) => {
    server.close(() => { resolve() })
    for (const socket of sockets) socket.destroy()
  }))
  return (server.address() as AddressInfo).port
}

const html = (res: ServerResponse, body: string): void => { res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html>${body}`) }

function acceptWebSocket(req: IncomingMessage, socket: Duplex): void {
  const key = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
  socket.on('error', () => {})
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${key}\r\n\r\n`)
}

interface Setup {
  settings?: Partial<SitePolicySettings>
  ownPort?: number
  /** Permit everything, to show that a test's requests would otherwise arrive. */
  open?: boolean
  maxTabs?: number
}

async function browser({ settings, ownPort, open = false, maxTabs = 5 }: Setup = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-browser-e2e-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const policy = new SitePolicy(
    () => ({ localOnly: false, allowLoopbackWithoutPrompt: true, allowedOrigins: [], blockedOrigins: [], ...settings }),
    () => ({ port: ownPort, hosts: [] }),
  )
  const effective = open ? { checkAddress: () => undefined, admitNavigation: () => undefined } : policy
  const refused: RefusedRequest[] = []
  const proxy = await startAddressProxy({
    policy: effective, onRefused: (entry) => { refused.push(entry) }, connectTimeoutMs: 3_000,
    // No test name reaches a real resolver.
    resolve: async (host) => {
      if (!host.endsWith('.test')) throw new Error(`unexpected lookup of ${host}`)
      return ['127.0.0.1']
    },
  })
  cleanups.push(() => proxy.close())
  const launched = await launchBrowser({
    executable: executable as string, profileRoot: join(root, 'profiles'), proxyPort: proxy.port, headless: true,
    disableChromiumSandbox: process.env.DSH_TEST_BROWSER_NO_SANDBOX === '1', timeoutMs: 15_000, shutdownGraceMs: 3_000,
  }, new AbortController().signal)
  cleanups.push(() => launched.close())
  const tabs = await BrowserTabs.open(
    launched.connection, effective, { maxTabs, maxConsoleEntries: 50, maxNetworkEntries: 200 }, { width: 800, height: 600 },
  )
  const evaluate = async (tab: Tab, expression: string): Promise<unknown> => {
    const answer = await tabs.send(tab, 'Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true })
    return (answer.result as { value?: unknown }).value
  }
  const go = (tab: Tab, url: string) => tabs.navigate(tab, url, 'load', 10_000)
  return { root, policy, refused, launched, tabs, evaluate, go }
}

/** Every way a page or caller can try to reach one port. */
async function attack(setup: Setup): Promise<{ hits: Set<string>; pageWorked: unknown }> {
  const hits = new Set<string>()
  const forbidden = await serve((req, res) => {
    hits.add(`http ${req.url}`)
    res.writeHead(200, { 'access-control-allow-origin': '*', 'content-type': req.url?.includes('js') === true ? 'text/javascript' : 'text/html' }).end('/**/')
  }, (req, socket) => {
    hits.add(`ws ${req.url}`)
    acceptWebSocket(req, socket)
  }, () => { hits.add('tcp') })
  const udp = createSocket('udp4')
  udp.on('message', () => { hits.add('udp') })
  await new Promise<void>((resolve) => { udp.bind(forbidden, '127.0.0.1', resolve) })
  cleanups.push(() => new Promise<void>((resolve) => { udp.close(() => { resolve() }) }))

  const base = `http://127.0.0.1:${forbidden}`
  const jobs = (from: string): string => `for (const [n, h] of [['ip', '127.0.0.1'], ['name', 'localhost'], ['rebind', 'rebind.test']]) {
    fetch('http://' + h + ':${forbidden}/${from}-fetch-' + n, { mode: 'no-cors' }).catch(() => {})
    try { new WebSocket('ws://' + h + ':${forbidden}/${from}-ws-' + n) } catch {}
  }`
  const page = `<link rel=preconnect href="${base}"><link rel=prefetch href="${base}/prefetch"><img src="${base}/img">
    <script src="${base}/js"></script><iframe src="${base}/iframe"></iframe><iframe src="/redirect?iframe-redirect"></iframe><script>
    ${jobs('page')}
    fetch('/redirect?fetch-redirect', { mode: 'no-cors' }).catch(() => {}); navigator.sendBeacon('${base}/beacon'); new EventSource('${base}/sse')
    new Worker('/worker.js'); new SharedWorker('/shared.js'); navigator.serviceWorker.register('/sw.js').catch(() => {})
    const ice = [{ urls: 'stun:127.0.0.1:${forbidden}' }, ...['tcp', 'udp'].map(t => (
      { urls: 'turn:127.0.0.1:${forbidden}?transport=' + t, username: 'a', credential: 'b' }))]
    const peer = new RTCPeerConnection({ iceServers: ice }); peer.createDataChannel('x'); peer.createOffer().then(o => peer.setLocalDescription(o))
    try { new WebTransport('https://127.0.0.1:${forbidden}/wt').ready.catch(() => {}) } catch {}
    window.socketOpen = false; new WebSocket('ws://' + location.host + '/ok').onopen = () => { window.socketOpen = true }
    </script>`
  const site = await serve((req, res) => {
    const url = req.url ?? ''
    if (url.startsWith('/redirect?')) {
      res.writeHead(302, { location: `${base}/${url.split('?')[1]}` }).end()
      return
    }
    const script = { '/worker.js': 'worker', '/shared.js': 'shared', '/sw.js': 'sw' }[url]
    if (script === undefined) html(res, page)
    else res.writeHead(200, { 'content-type': 'text/javascript' }).end(jobs(script))
  }, acceptWebSocket)

  const { tabs, evaluate } = await browser({ maxTabs: 20, ownPort: forbidden, ...setup })
  const main = await tabs.create()
  await tabs.navigate(main, `http://127.0.0.1:${site}/`, 'DOMContentLoaded', 10_000)
  await sleep(3_000)
  const pageWorked = await evaluate(main, 'window.socketOpen')
  await evaluate(main, `void window.open('${base}/popup')`)
  await evaluate(main, `void Object.assign(window.open('about:blank'), {}).location.assign('${base}/blank-popup')`)
  await Promise.all([
    `${base}/nav`, `http://127.0.0.1:${site}/redirect?nav-redirect`, `http://rebind.test:${forbidden}/nav-rebind`, `http://[::ffff:127.0.0.1]:${forbidden}/nav-mapped`,
  ].map(async (url) => {
    const tab = await tabs.create()
    await tabs.navigate(tab, url, 'commit', 5_000).catch(() => {})
  }))
  await evaluate(main, `void (location.href = '${base}/scripted')`)
  await sleep(1_000)
  return { hits, pageWorked }
}

describe.skipIf(executable === undefined)('installed browser', { retry: 0, timeout: 60_000 }, () => {
  it('lets no request of any kind reach the harness port', async () => {
    const { hits, pageWorked } = await attack({})
    expect([...hits]).toEqual([])
    expect(pageWorked).toBe(true)
  })

  it('would reach that port without the policy', async () => {
    const { hits } = await attack({ open: true })
    expect([...hits]).toEqual(expect.arrayContaining([
      'tcp', 'http /page-fetch-ip', 'http /page-fetch-rebind', 'ws /page-ws-name', 'http /worker-fetch-ip', 'ws /shared-ws-ip', 'ws /sw-ws-ip',
      'http /iframe', 'http /iframe-redirect', 'http /fetch-redirect', 'http /beacon', 'http /popup', 'http /blank-popup', 'http /nav',
      'http /nav-redirect', 'http /nav-rebind', 'http /nav-mapped', 'http /scripted',
    ]))
  })

  it('keeps the page when a move is refused, and moves after a grant', async () => {
    const other = await serve((_req, res) => { html(res, '<title>other</title>') })
    const site = await serve((req, res) => {
      if (req.url === '/away') res.writeHead(302, { location: `http://other.test:${other}/` }).end()
      else html(res, '<title>site</title><p>here')
    })
    const { tabs, policy, evaluate, go } = await browser()
    policy.grantSession(`http://site.test:${site}`, true)
    const tab = await tabs.create()
    await go(tab, `http://site.test:${site}/`)
    expect(tab.info()).toMatchObject({ id: 't1', url: `http://site.test:${site}/`, status: 200 })

    await expect(go(tab, `http://other.test:${other}/`)).rejects.toMatchObject({ code: 'NEEDS_REQUEST_ACCESS' })
    await expect(go(tab, `http://site.test:${site}/away`)).rejects.toMatchObject({ code: 'NEEDS_REQUEST_ACCESS' })
    // The page is not on this computer as far as the user knows, so it may not use the permission for local sites.
    await evaluate(tab, `void (location.href = 'http://localhost:${other}/')`)
    await vi.waitFor(() => { expect(tab.refused).toMatchObject({ code: 'NEEDS_REQUEST_ACCESS', url: `http://localhost:${other}/` }) })
    expect(await evaluate(tab, 'document.body.innerText')).toBe('here')

    policy.grantSession(`http://other.test:${other}`, true)
    await go(tab, `http://site.test:${site}/away`)
    expect(tab.info()).toMatchObject({ url: `http://other.test:${other}/`, title: 'other' })
  })

  it('moves through history and reports a missing entry', async () => {
    const site = await serve((req, res) => { html(res, `<title>${req.url}</title>`) })
    const { tabs, go } = await browser()
    const tab = await tabs.create()
    await go(tab, `http://localhost:${site}/a`)
    await go(tab, `http://localhost:${site}/b`)
    await go(tab, `http://localhost:${site}/b#part`)
    const at = () => new URL(tab.url).pathname + new URL(tab.url).hash
    expect(at()).toBe('/b#part')
    await tabs.history(tab, 'back', 'load', 10_000)
    await tabs.history(tab, 'back', 'load', 10_000)
    expect(at()).toBe('/a')
    await tabs.history(tab, 'forward', 'load', 10_000)
    await tabs.history(tab, 'reload', 'load', 10_000)
    expect(at()).toBe('/b')
    await tabs.history(tab, 'forward', 'load', 10_000)
    await expect(tabs.history(tab, 'forward', 'load', 10_000)).rejects.toMatchObject({ code: 'NAVIGATION_FAILED' })
  })

  it('judges a move to a page the browser prepared in advance', async () => {
    const purposes: unknown[] = []
    const site = await serve((req, res) => {
      if (req.url === '/next') purposes.push(req.headers['sec-purpose'])
      html(res, req.url === '/next'
        ? 'next'
        : '<script type=speculationrules>{"prerender":[{"urls":["/next"],"eagerness":"immediate"}]}</script>first')
    })
    const blockedOrigins: string[] = []
    const { tabs, evaluate, go } = await browser({ settings: { blockedOrigins } })
    const tab = await tabs.create()
    await go(tab, `http://localhost:${site}/`)
    await sleep(1_500)
    expect(purposes).toEqual([])
    blockedOrigins.push('localhost')
    await evaluate(tab, 'void (location.href = "/next")')
    await vi.waitFor(() => { expect(tab.refused).toMatchObject({ code: 'ORIGIN_BLOCKED' }) })
    expect(await evaluate(tab, 'document.body.innerText')).toBe('first')
  })

  it('records what a page logs, requests, and asks', async () => {
    const site = await serve((req, res) => {
      if (req.url === '/') html(res, '<script>console.warn("careful", 1, { a: 1 }); alert("hi"); fetch("/missing"); setTimeout(() => { throw new Error("boom") })</script>')
      else res.writeHead(404).end()
    })
    const { tabs, go } = await browser()
    const tab = await tabs.create()
    await go(tab, `http://localhost:${site}/`)
    await vi.waitFor(() => {
      expect(tab.dialogs).toEqual(['alert: hi'])
      expect(tab.console).toContainEqual(expect.objectContaining({ level: 'warn', text: 'careful 1 Object' }))
      expect(tab.console).toContainEqual(expect.objectContaining({ level: 'error', text: expect.stringContaining('boom') as string }))
      expect(tab.network).toContainEqual(expect.objectContaining({ url: `http://localhost:${site}/missing`, status: 404, type: 'Fetch' }))
    })
  })

  it('limits tabs, including the ones pages open', async () => {
    const site = await serve((_req, res) => { html(res, 'x') })
    const { tabs, evaluate, go } = await browser({ maxTabs: 2 })
    const tab = await tabs.create()
    await go(tab, `http://localhost:${site}/`)
    await evaluate(tab, 'void window.open("/popup")')
    await vi.waitFor(() => { expect(tabs.list().map(entry => entry.url)).toEqual([`http://localhost:${site}/`, `http://localhost:${site}/popup`]) })
    await evaluate(tab, 'void window.open("/third")')
    await sleep(500)
    expect(tabs.list()).toHaveLength(2)
    await expect(tabs.create()).rejects.toMatchObject({ code: 'CDP_FAILED' })
    await tabs.close('t2')
    expect(() => tabs.get('t2')).toThrow(expect.objectContaining({ code: 'TAB_GONE' }))
    await tabs.close('t1')
    await expect(tabs.create()).resolves.toMatchObject({ url: 'about:blank' })
  })

  it('reports a vanished browser and deletes its profile', async () => {
    const { root, launched, tabs } = await browser()
    const tab = await tabs.create()
    const crashed = tabs.send(tab, 'Runtime.evaluate', { expression: 'new Promise(() => {})', awaitPromise: true })
    void launched.connection.send('Browser.crash').catch(() => {})
    await expect(crashed).rejects.toMatchObject({ code: 'BROWSER_DISCONNECTED' })
    await launched.close()
    expect(await readdir(join(root, 'profiles'))).toEqual([])
  })
})
