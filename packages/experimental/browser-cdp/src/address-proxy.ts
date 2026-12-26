/**
 * Loopback HTTP proxy that every request of one browser goes through. Chromium's request interception does not see
 * WebSockets and its host rules cannot judge resolved addresses, so this is where addresses are enforced.
 * @module
 */

import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http'
import { lookup } from 'node:dns/promises'
import { connect, isIP, type AddressInfo, type Socket } from 'node:net'
import { connect as connectTls } from 'node:tls'
import type { Duplex } from 'node:stream'
import { proxyRouteFor } from '@deepseek-ai/dsh-http-proxy'
import { isPublicAddress } from '@deepseek-ai/dsh-public-address'
import { isLoopbackHost, type Refusal, type SitePolicy } from './policy.ts'

/** Resolve a host name to every address it has. */
export type AddressResolver = (host: string) => Promise<readonly string[]>

/** One request the proxy refused. */
export interface RefusedRequest extends Refusal {
  /** Requested host and port. */
  readonly authority: string
}

/** How the proxy decides and reports. */
export interface AddressProxyOptions {
  readonly policy: Pick<SitePolicy, 'checkName' | 'checkAddress'>
  /** Told about each refused request. */
  readonly onRefused?: ((request: RefusedRequest) => void) | undefined
  /** Deadline for resolving a name and for connecting, each. */
  readonly connectTimeoutMs: number
  /** Name resolution; the system resolver unless a test replaces it. */
  readonly resolve?: AddressResolver | undefined
}

/** A running proxy. */
export interface AddressProxy {
  /** Loopback port. */
  readonly port: number
  /** Stop listening and drop every connection. */
  close(): Promise<void>
}

/** Wait before the next address of a name is tried beside the ones still connecting, as RFC 8305 recommends. */
const NEXT_ADDRESS_MS = 250

/** Longest start of a tunnel read to learn which page opened it. */
const MAX_HANDSHAKE_BYTES = 65_536

/** Headers that concern one connection only and must not be forwarded. */
const HOP_HEADERS = new Set(['connection', 'proxy-connection', 'proxy-authorization', 'proxy-authenticate', 'keep-alive', 'te', 'trailer', 'upgrade'])

const systemResolver: AddressResolver = async host => (await lookup(host, { all: true, order: 'verbatim' })).map(answer => answer.address)

/** A connection that was not made. It stays in this file: the browser only gets an HTTP status. */
class ConnectFailure extends /* plain-error: internal to the proxy, answered with an HTTP status */ Error {}

class RefusedError extends ConnectFailure {
  constructor(readonly refusal: Refusal) { super(refusal.message) }
}

/**
 * Start a proxy for one browser.
 * @param options - policy, reporting, and deadline.
 * @returns the listening proxy; the caller closes it with its browser.
 */
export async function startAddressProxy(options: AddressProxyOptions): Promise<AddressProxy> {
  const sockets = new Set<Duplex>()
  const track = <T extends Duplex>(socket: T): T => {
    sockets.add(socket)
    socket.once('close', () => { sockets.delete(socket) })
    return socket
  }
  const server = createServer((req, res) => { void forwardRequest(req, res, options, track) })
  server.on('connection', (socket) => { track(socket) })
  server.on('connect', (req: IncomingMessage, socket: Duplex, head: Buffer) => { void openTunnel(req, socket, head, options, track) })
  // Chromium tunnels WebSockets through CONNECT. A plain upgrade request comes from something else.
  server.on('upgrade', (_req: IncomingMessage, socket: Duplex) => { socket.destroy() })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  return {
    port: (server.address() as AddressInfo).port,
    async close() {
      const closed = new Promise<void>((resolve) => { server.close(() => { resolve() }) })
      for (const socket of sockets) socket.destroy()
      await closed
    },
  }
}

/** Tell a request's sender why it was refused, and whoever watches the proxy. */
function pass(refusal: Refusal | undefined, authority: string, options: AddressProxyOptions): void {
  if (refusal === undefined) return
  options.onRefused?.({ ...refusal, authority })
  throw new RefusedError(refusal)
}

/**
 * Resolve and judge one destination. The returned addresses are the only ones the caller may connect to; there are none
 * when only the user's outbound proxy can resolve the name.
 */
async function admit(
  url: URL, host: string, port: number, options: AddressProxyOptions, fromThisComputer: boolean,
): Promise<readonly string[]> {
  const authority = `${host}:${port}`
  pass(options.policy.checkName(host, port), authority, options)
  const name = host.replace(/^\[|\]$/gu, '')
  let addresses: readonly string[] = [name]
  if (isIP(name) === 0) {
    // RFC 6761 reserves these names for this computer, whatever a resolver says.
    addresses = /(?:^|\.)localhost\.?$/iu.test(name)
      ? ['127.0.0.1', '::1']
      : await withDeadline((options.resolve ?? systemResolver)(name), options.connectTimeoutMs).catch((error: unknown) => {
        if (proxyRouteFor(url).proxied) return []
        throw error
      })
    if (addresses.length === 0 && !proxyRouteFor(url).proxied) throw new ConnectFailure(`${name} has no address`)
  }
  pass(options.policy.checkAddress(host, port, addresses, fromThisComputer), authority, options)
  return addresses
}

/**
 * Whether a request is known to come from a page on this computer or from the caller itself. Chromium sets these headers;
 * a page cannot change them.
 */
function startedHere(headers: Record<string, string | string[] | undefined>): boolean {
  const site = headers['sec-fetch-site']
  if (site === 'none' || site === 'same-origin' || site === 'same-site') return true
  const page = String(headers.origin ?? headers.referer ?? '')
  return URL.canParse(page) && isLoopbackHost(new URL(page).hostname.replace(/^\[|\]$/gu, ''))
}

/**
 * Read the request that starts a tunnel. Chromium opens an unencrypted WebSocket with one, which names the page.
 * @returns the bytes read, and the headers when they are readable.
 */
function readHandshake(client: Duplex, head: Buffer): Promise<{ bytes: Buffer; headers: Record<string, string> }> {
  return new Promise((resolve, reject) => {
    let bytes = head
    const finish = (): boolean => {
      const end = bytes.indexOf('\r\n\r\n')
      const readable = bytes.length === 0 || /^[A-Z]/u.test(bytes.toString('latin1', 0, 1))
      if (end === -1 && readable && bytes.length < MAX_HANDSHAKE_BYTES) return false
      client.off('data', read)
      client.off('close', closed)
      client.pause()
      const lines = readable && end !== -1 ? bytes.toString('latin1', 0, end).split('\r\n').slice(1) : []
      resolve({ bytes, headers: Object.fromEntries(lines.map((line) => {
        const colon = line.indexOf(':')
        return [line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim()]
      })) })
      return true
    }
    const read = (chunk: Buffer): void => {
      bytes = Buffer.concat([bytes, chunk])
      finish()
    }
    const closed = (): void => { reject(new ConnectFailure('the browser closed the tunnel')) }
    if (finish()) return
    client.on('data', read)
    client.once('close', closed)
  })
}

async function withDeadline<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([work, new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => { reject(new ConnectFailure(`timed out after ${timeoutMs} ms`)) }, timeoutMs)
    })])
  } finally {
    clearTimeout(timer)
  }
}

/** Connect to the first address that answers. A silent one delays the others only briefly. */
function dial(addresses: readonly string[], port: number, timeoutMs: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const connecting = new Set<Socket>()
    let next = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    let connected = false
    const start = (): void => {
      clearTimeout(timer)
      const address = addresses[next++]
      if (address === undefined) {
        reject(new ConnectFailure('no address to connect to'))
        return
      }
      const socket = connect({ host: address, port })
      connecting.add(socket)
      if (next < addresses.length) timer = setTimeout(start, NEXT_ADDRESS_MS)
      dialOne(socket, 'connect', timeoutMs).then(() => {
        if (connected) return
        connected = true
        clearTimeout(timer)
        connecting.delete(socket)
        for (const slower of connecting) slower.destroy()
        resolve(socket)
      }, (error: unknown) => {
        connecting.delete(socket)
        if (connected) return
        if (next < addresses.length) start()
        else if (connecting.size === 0) reject(error instanceof Error ? error : new ConnectFailure('no address answered'))
      })
    }
    start()
  })
}

function dialOne(socket: Socket, ready: 'connect' | 'secureConnect', timeoutMs: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.destroy(new ConnectFailure(`connection timed out after ${timeoutMs} ms`)) }, timeoutMs)
    socket.once('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    socket.once('close', () => {
      clearTimeout(timer)
      reject(new ConnectFailure('the connection was closed'))
    })
    socket.once(ready, () => {
      clearTimeout(timer)
      resolve(socket)
    })
  })
}

/** Open a tunnel through the user's own outbound proxy, which resolves the name itself. */
async function dialThrough(proxy: URL, authority: string, timeoutMs: number): Promise<Socket> {
  const secure = proxy.protocol === 'https:'
  const host = proxy.hostname.replace(/^\[|\]$/gu, '')
  const defaultPort = secure ? 443 : 80
  const port = Number(proxy.port || defaultPort)
  // An address is not a valid server name.
  const servername = isIP(host) === 0 ? host : ''
  const socket = secure
    ? await dialOne(connectTls(port, host, { servername }), 'secureConnect', timeoutMs)
    : await dialOne(connect({ host, port }), 'connect', timeoutMs)
  const credentials = proxy.username === ''
    ? ''
    : `Proxy-Authorization: Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}\r\n`
  socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n${credentials}\r\n`)
  await withDeadline(readTunnelAnswer(socket), timeoutMs).catch((error: unknown) => {
    socket.destroy()
    throw error
  })
  return socket
}

function readTunnelAnswer(socket: Socket): Promise<void> {
  return new Promise((resolve, reject) => {
    let answer = Buffer.alloc(0)
    const failed = (): void => { reject(new ConnectFailure('the outbound proxy closed the connection')) }
    const read = (chunk: Buffer): void => {
      answer = Buffer.concat([answer, chunk])
      const end = answer.indexOf('\r\n\r\n')
      if (end === -1 && answer.length < 65_536) return
      socket.off('data', read)
      socket.off('close', failed)
      socket.pause()
      if (end === -1 || !/^HTTP\/1\.[01] 2\d\d/u.test(answer.toString('latin1', 0, 16))) {
        reject(new ConnectFailure('the outbound proxy refused the connection'))
        return
      }
      if (answer.length > end + 4) socket.unshift(answer.subarray(end + 4))
      resolve()
    }
    socket.on('data', read)
    socket.once('close', failed)
  })
}

/** Connect to an admitted destination, through the user's outbound proxy when one applies to a public address. */
async function reach(url: URL, host: string, port: number, addresses: readonly string[], timeoutMs: number): Promise<Socket> {
  const route = addresses.every(isPublicAddress) ? proxyRouteFor(url) : { proxied: false as const }
  return route.proxied ? await dialThrough(new URL(route.proxy), `${host}:${port}`, timeoutMs) : await dial(addresses, port, timeoutMs)
}

async function openTunnel(
  req: IncomingMessage, client: Duplex, head: Buffer, options: AddressProxyOptions, track: (socket: Socket) => Socket,
): Promise<void> {
  client.on('error', () => { client.destroy() })
  const target = /^(.+):(\d{1,5})$/u.exec(req.url ?? '')
  const tunnel = { established: false }
  const establish = (): void => {
    if (!tunnel.established) client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    tunnel.established = true
  }
  try {
    if (target === null) throw new ConnectFailure('malformed CONNECT target')
    const host = target[1] as string
    const port = Number(target[2])
    const url = new URL(`https://${host}:${port}`)
    const addresses = await admit(url, host, port, options, true)
    let first = head
    if (options.policy.checkAddress(host, port, addresses) !== undefined) {
      // Only pages of this computer may use this address, and the tunnel's first request says which page opened it.
      establish()
      const { bytes, headers } = await withDeadline(readHandshake(client, head), options.connectTimeoutMs)
      pass(options.policy.checkAddress(host, port, addresses, startedHere(headers)), `${host}:${port}`, options)
      first = bytes
    }
    const upstream = track(await reach(url, host, port, addresses, options.connectTimeoutMs))
    upstream.on('error', () => { client.destroy() })
    upstream.once('close', () => { client.destroy() })
    client.once('close', () => { upstream.destroy() })
    if (client.destroyed) {
      upstream.destroy()
      return
    }
    establish()
    if (first.length > 0) upstream.write(first)
    upstream.pipe(client)
    client.pipe(upstream)
  } catch (error: unknown) {
    if (tunnel.established) client.destroy()
    else client.end(`HTTP/1.1 ${error instanceof RefusedError ? '403 Forbidden' : '502 Bad Gateway'}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
  }
}

async function forwardRequest(
  req: IncomingMessage, res: ServerResponse, options: AddressProxyOptions, track: (socket: Socket) => Socket,
): Promise<void> {
  try {
    const url = URL.canParse(req.url ?? '') ? new URL(req.url as string) : undefined
    if (url?.protocol !== 'http:') throw new ConnectFailure('not a proxy request')
    const port = Number(url.port || 80)
    const addresses = await admit(url, url.hostname, port, options, startedHere(req.headers))
    const socket = track(await reach(url, url.hostname, port, addresses, options.connectTimeoutMs))
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([name]) => !HOP_HEADERS.has(name)))
    const upstream = httpRequest({
      createConnection: () => socket, method: req.method, path: `${url.pathname}${url.search}`,
      headers: { ...headers, host: url.host, connection: 'close' },
    }, (answer) => {
      res.writeHead(answer.statusCode ?? 502, Object.fromEntries(Object.entries(answer.headers).filter(([name]) => !HOP_HEADERS.has(name))))
      answer.pipe(res)
      answer.once('error', () => { res.destroy() })
    })
    // A tunnel through an outbound proxy arrives paused, so that nothing is lost before the client listens.
    upstream.once('socket', () => { socket.resume() })
    upstream.once('error', () => {
      if (res.headersSent) res.destroy()
      else res.writeHead(502).end()
    })
    res.once('close', () => { upstream.destroy() })
    req.pipe(upstream)
  } catch (error: unknown) {
    res.writeHead(error instanceof RefusedError ? 403 : 502, { 'content-type': 'text/plain; charset=utf-8' })
    res.end(error instanceof RefusedError ? error.message : 'The page could not be reached.')
  }
}
