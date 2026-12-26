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
import type { Refusal, SitePolicy } from './policy.ts'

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

/** Resolve and judge one destination. The returned addresses are the only ones the caller may connect to. */
async function admit(host: string, port: number, options: AddressProxyOptions): Promise<readonly string[]> {
  const pass = (refusal: Refusal | undefined): void => {
    if (refusal === undefined) return
    options.onRefused?.({ ...refusal, authority: `${host}:${port}` })
    throw new RefusedError(refusal)
  }
  pass(options.policy.checkName(host, port))
  const name = host.replace(/^\[|\]$/gu, '')
  let addresses: readonly string[] = [name]
  if (isIP(name) === 0) {
    // RFC 6761 reserves these names for this computer, whatever a resolver says.
    addresses = /(?:^|\.)localhost\.?$/iu.test(name)
      ? ['127.0.0.1', '::1']
      : await withDeadline((options.resolve ?? systemResolver)(name), options.connectTimeoutMs)
  }
  if (addresses.length === 0) throw new ConnectFailure(`${name} has no address`)
  pass(options.policy.checkAddress(host, port, addresses))
  return addresses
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

/** Connect to the first address that answers. */
async function dial(addresses: readonly string[], port: number, timeoutMs: number): Promise<Socket> {
  let failure: unknown
  for (const address of addresses) {
    try {
      return await dialOne(connect({ host: address, port }), 'connect', timeoutMs)
    } catch (error: unknown) {
      failure = error
    }
  }
  throw failure instanceof Error ? failure : new ConnectFailure('no address answered')
}

function dialOne(socket: Socket, ready: 'connect' | 'secureConnect', timeoutMs: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.destroy(new ConnectFailure(`connection timed out after ${timeoutMs} ms`)) }, timeoutMs)
    socket.once('error', (error) => {
      clearTimeout(timer)
      reject(error)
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
  try {
    if (target === null) throw new ConnectFailure('malformed CONNECT target')
    const host = target[1] as string
    const port = Number(target[2])
    const addresses = await admit(host, port, options)
    const upstream = track(await reach(new URL(`https://${host}:${port}`), host, port, addresses, options.connectTimeoutMs))
    upstream.on('error', () => { client.destroy() })
    upstream.once('close', () => { client.destroy() })
    client.once('close', () => { upstream.destroy() })
    if (client.destroyed) {
      upstream.destroy()
      return
    }
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    if (head.length > 0) upstream.write(head)
    upstream.pipe(client)
    client.pipe(upstream)
  } catch (error: unknown) {
    client.end(`HTTP/1.1 ${error instanceof RefusedError ? '403 Forbidden' : '502 Bad Gateway'}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
  }
}

async function forwardRequest(
  req: IncomingMessage, res: ServerResponse, options: AddressProxyOptions, track: (socket: Socket) => Socket,
): Promise<void> {
  try {
    const url = URL.canParse(req.url ?? '') ? new URL(req.url as string) : undefined
    if (url?.protocol !== 'http:') throw new ConnectFailure('not a proxy request')
    const port = Number(url.port || 80)
    const addresses = await admit(url.hostname, port, options)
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
