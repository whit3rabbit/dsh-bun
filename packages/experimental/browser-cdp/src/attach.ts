/** Use a Chromium browser somebody else started, inside a browser context of our own. @module */

import { get } from 'node:http'
import { isIP } from 'node:net'
import { WebSocket } from 'ws'
import { CdpConnection, type CdpTransport } from './cdp.ts'
import { BrowserError } from './error.ts'
import type { OwnedBrowser } from './launch.ts'
import type { EndpointTestResult } from './types.ts'

/**
 * Debugging addresses that are accepted: unencrypted, and on this computer. The protocol has no sign-in, and a browser
 * elsewhere could not reach the address proxy.
 */
export const LOCAL_ENDPOINT = /^(?:http|ws):\/\/(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d{1,5})?(?:\/\S*)?$/u

/**
 * Whether an address is a valid local unencrypted debugging endpoint.
 * Rejects invalid ports/octets that {@link LOCAL_ENDPOINT} alone matches, credentials, and bare `ws://` root addresses.
 * @param value - candidate debugging address.
 * @returns true when the address can be passed to `new URL()` and used to attach to a local Chromium browser.
 */
export function isValidLocalEndpoint(value: string): boolean {
  const trimmed = value.trim()
  if (trimmed === '' || !LOCAL_ENDPOINT.test(trimmed) || !URL.canParse(trimmed)) return false
  const url = new URL(trimmed)
  if ((url.protocol !== 'http:' && url.protocol !== 'ws:') || url.username !== '' || url.password !== '') return false
  const host = url.hostname.replace(/^\[|\]$/gu, '').toLowerCase()
  const loopback = host === 'localhost' || host === '::1' || (isIP(host) === 4 && host.startsWith('127.'))
  if (!loopback) return false
  if (url.protocol === 'ws:' && (url.pathname === '' || url.pathname === '/')) return false
  return true
}

/** How to attach. */
export interface AttachOptions {
  /** Address that matches {@link LOCAL_ENDPOINT}. */
  readonly endpoint: string
  /** Port of this Session's address proxy. */
  readonly proxyPort: number
  /** Deadline of the connection and default deadline of each command. */
  readonly timeoutMs: number
}

const MAX_VERSION_BYTES = 65_536

/**
 * Attach to a running browser. Its pages stay untouched: everything happens in a new context, which has no sign-ins,
 * sends its requests through the address proxy, and ends with the connection.
 * @param options - address, proxy, and deadline.
 * @param signal - cancellation before the caller owns the connection.
 * @returns the connection; closing it leaves the browser running.
 * @throws {BrowserError} `BROWSER_UNAVAILABLE` when no browser answers there.
 */
export async function attachBrowser(options: AttachOptions, signal: AbortSignal): Promise<OwnedBrowser> {
  signal.throwIfAborted()
  const { endpoint, timeoutMs } = options
  const startup = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
  let connection: CdpConnection | undefined
  try {
    if (!URL.canParse(endpoint)) throw /* plain-error: attachBrowser wraps it */ new Error('the address is not a valid URL')
    const address = new URL(endpoint)
    if (address.protocol === 'ws:' && (address.pathname === '' || address.pathname === '/')) {
      throw /* plain-error: attachBrowser wraps it */ new Error('a ws:// debugging address must include its /devtools/browser/... path, or use http://127.0.0.1:<port> instead')
    }
    const socket = address.protocol === 'ws:' ? endpoint : (await debuggerInfo(address, startup)).socket
    connection = new CdpConnection(await socketTransport(socket, startup), timeoutMs)
    const { product } = await connection.send('Browser.getVersion', {}, { signal })
    const { browserContextId } = await connection.send('Target.createBrowserContext', {
      disposeOnDetach: true, proxyServer: `http://127.0.0.1:${options.proxyPort}`, proxyBypassList: '<-loopback>',
    }, { signal })
    const owned = connection
    let closing: Promise<void> | undefined
    return {
      connection: owned,
      product: String(product),
      contextId: String(browserContextId),
      close: () => closing ??= owned.send('Target.disposeBrowserContext', { browserContextId }, { timeoutMs })
        // The browser drops the context itself once the connection ends.
        .then(() => {}, () => {}).finally(() => { owned.close() }),
    }
  } catch (cause: unknown) {
    connection?.close()
    signal.throwIfAborted()
    const reason = cause instanceof Error ? cause.message : String(cause)
    throw new BrowserError(`No browser could be used at ${endpoint}: ${reason}. It must run with --remote-debugging-port and its own --user-data-dir.`,
      'BROWSER_UNAVAILABLE', { cause })
  }
}

/**
 * Check whether a local debugging endpoint responds as a Chromium browser without creating a browser context or tabs.
 * @param endpoint - candidate debugging address.
 * @param timeoutMs - deadline of the probe.
 * @param signal - cancellation.
 * @returns success with the reported browser product, or a user-facing error message.
 */
export async function probeBrowserEndpoint(endpoint: string, timeoutMs: number, signal: AbortSignal): Promise<EndpointTestResult> {
  const trimmed = endpoint.trim()
  if (!isValidLocalEndpoint(trimmed)) {
    return { ok: false, error: 'Enter a valid local http:// debugging address (such as http://127.0.0.1:9222) or a ws:// address with its /devtools/browser/... path.' }
  }
  const startup = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
  let connection: CdpConnection | undefined
  try {
    const address = new URL(trimmed)
    if (address.protocol === 'http:') {
      const { browser } = await debuggerInfo(address, startup)
      return { ok: true, product: browser }
    }
    connection = new CdpConnection(await socketTransport(trimmed, startup), timeoutMs)
    const { product } = await connection.send('Browser.getVersion', {}, { signal: startup })
    return { ok: true, product: String(product) }
  } catch (cause: unknown) {
    signal.throwIfAborted()
    const reason = cause instanceof Error ? cause.message : String(cause)
    return { ok: false, error: `No browser could be used at ${trimmed}: ${reason}. Start it with --remote-debugging-port and its own --user-data-dir.` }
  } finally {
    connection?.close()
  }
}

/** Ask the browser for its socket and product. Only the path is taken from the answer, so it cannot name another computer. */
async function debuggerInfo(endpoint: URL, signal: AbortSignal): Promise<{ socket: string; browser: string }> {
  const text = await new Promise<string>((resolve, reject) => {
    // `fetch` would send this through a proxy set in the environment.
    get(new URL('/json/version', endpoint), { signal }, (answer) => {
      let body = ''
      answer.setEncoding('utf8')
      answer.on('data', (chunk: string) => {
        body += chunk
        if (body.length > MAX_VERSION_BYTES) answer.destroy(/* plain-error: attachBrowser wraps it */ new Error('the answer is too long'))
      })
      answer.on('error', reject)
      answer.on('end', () => {
        if (answer.statusCode === 200) resolve(body)
        else reject(/* plain-error: attachBrowser wraps it */ new Error(`the address answered with status ${answer.statusCode}`))
      })
    }).on('error', reject)
  })
  const parsed = JSON.parse(text) as { webSocketDebuggerUrl?: unknown; Browser?: unknown }
  if (typeof parsed.webSocketDebuggerUrl !== 'string') throw /* plain-error: attachBrowser wraps it */ new Error('the address is not a debugging port')
  const browser = typeof parsed.Browser === 'string' && parsed.Browser !== '' ? parsed.Browser : 'Chromium'
  return { socket: `ws://${endpoint.host}${new URL(parsed.webSocketDebuggerUrl).pathname}`, browser }
}

function socketTransport(address: string, signal: AbortSignal): Promise<CdpTransport> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(address, { perMessageDeflate: false, maxPayload: 256 * 1_024 * 1_024 })
    const aborted = (): void => {
      socket.terminate()
      reject(signal.reason instanceof Error ? signal.reason : /* plain-error: attachBrowser wraps it */ new Error('canceled'))
    }
    signal.addEventListener('abort', aborted, { once: true })
    // Stays registered: an unhandled later error would end this process, and the closing notice follows it.
    socket.on('error', reject)
    socket.once('open', () => {
      signal.removeEventListener('abort', aborted)
      resolve({
        send(message) { if (socket.readyState === WebSocket.OPEN) socket.send(message) },
        listen(onMessage, onClose) {
          socket.on('message', (data: Buffer) => { onMessage(data.toString('utf8')) })
          socket.once('close', onClose)
        },
        close() { socket.close() },
      })
    })
  })
}
