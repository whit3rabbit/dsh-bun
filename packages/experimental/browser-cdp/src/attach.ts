/** Use a Chromium browser somebody else started, inside a browser context of our own. @module */

import { get } from 'node:http'
import { WebSocket } from 'ws'
import { CdpConnection, type CdpTransport } from './cdp.ts'
import { BrowserError } from './error.ts'
import type { OwnedBrowser } from './launch.ts'

/**
 * Debugging addresses that are accepted: unencrypted, and on this computer. The protocol has no sign-in, and a browser
 * elsewhere could not reach the address proxy.
 */
export const LOCAL_ENDPOINT = /^(?:http|ws):\/\/(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d{1,5})?(?:\/\S*)?$/u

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
    const address = new URL(endpoint)
    const socket = address.protocol === 'ws:' ? endpoint : await debuggerAddress(address, startup)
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

/** Ask the browser for its socket. Only the path is taken from the answer, so it cannot name another computer. */
async function debuggerAddress(endpoint: URL, signal: AbortSignal): Promise<string> {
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
  const { webSocketDebuggerUrl } = JSON.parse(text) as { webSocketDebuggerUrl?: unknown }
  if (typeof webSocketDebuggerUrl !== 'string') throw /* plain-error: attachBrowser wraps it */ new Error('the address is not a debugging port')
  return `ws://${endpoint.host}${new URL(webSocketDebuggerUrl).pathname}`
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
