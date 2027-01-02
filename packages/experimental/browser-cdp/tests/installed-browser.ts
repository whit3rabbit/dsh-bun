/** An installed Chromium behind the real policy, for tests against local servers. */

import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Duplex } from 'node:stream'
import { afterEach } from 'vitest'
import { startAddressProxy, type RefusedRequest } from '../src/address-proxy.ts'
import { findBrowser, isExecutableFile } from '../src/executable.ts'
import { launchBrowser } from '../src/launch.ts'
import { SitePolicy, type SitePolicySettings } from '../src/policy.ts'
import { BrowserTabs, type Tab } from '../src/tabs.ts'

/** Browser under test, or undefined where none is installed. */
export const executable = await findBrowser(process.env.DSH_TEST_BROWSER, {
  platform: process.platform, env: process.env, home: homedir(), usable: isExecutableFile,
}).catch(() => undefined)

/** Work that runs after each test, newest first. */
export const cleanups: (() => Promise<unknown>)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

type Handler = (req: IncomingMessage, res: ServerResponse) => void

export async function serve(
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

export const html = (res: ServerResponse, body: string): void => { res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html>${body}`) }

export function acceptWebSocket(req: IncomingMessage, socket: Duplex): void {
  const key = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
  socket.on('error', () => {})
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${key}\r\n\r\n`)
}

export interface Setup {
  settings?: Partial<SitePolicySettings>
  ownPort?: number
  /** Permit everything, to show that a test's requests would otherwise arrive. */
  open?: boolean
  maxTabs?: number
  /** Told about each name before it is resolved. */
  onLookup?: (host: string) => void
}

export async function browser({ settings, ownPort, open = false, maxTabs = 5, onLookup }: Setup = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-browser-e2e-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const policy = new SitePolicy(
    () => ({ localOnly: false, allowLoopbackWithoutPrompt: true, allowedOrigins: [], blockedOrigins: [], ...settings }),
    () => ({ ports: ownPort === undefined ? [] : [ownPort], hosts: [] }),
  )
  const permit = () => undefined
  const effective = open ? { checkName: permit, checkAddress: permit, admitNavigation: permit, refuseSite: permit } : policy
  const refused: RefusedRequest[] = []
  const proxy = await startAddressProxy({
    policy: effective, onRefused: (entry) => { refused.push(entry) }, connectTimeoutMs: 3_000,
    // No test name reaches a real resolver. Chromium treats names under .test as private, so one test needs another.
    resolve: async (host) => {
      onLookup?.(host)
      if (!host.endsWith('.test') && host !== 'site.example.com') throw new Error(`unexpected lookup of ${host}`)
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
    launched.connection, effective,
    { maxTabs, operationTimeoutMs: 15_000, maxConsoleEntries: 50, maxNetworkEntries: 200 }, { width: 800, height: 600 },
  )
  const evaluate = async (tab: Tab, expression: string): Promise<unknown> => {
    const answer = await tabs.send(tab, 'Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true })
    return (answer.result as { value?: unknown }).value
  }
  const go = (tab: Tab, url: string) => tabs.navigate(tab, url, 'load', 10_000)
  return { root, policy, refused, launched, tabs, evaluate, go }
}
