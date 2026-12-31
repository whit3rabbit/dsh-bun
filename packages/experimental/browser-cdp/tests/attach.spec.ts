/** Addresses attach mode accepts, and answers from something that is not a browser. */

import { createServer, type RequestListener } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocketServer } from 'ws'
import { attachBrowser, isValidLocalEndpoint, probeBrowserEndpoint } from '../src/attach.ts'
import { Config } from '../src/config.ts'

const cleanups: (() => void)[] = []
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup() })

async function serve(answer: RequestListener) {
  const server = createServer(answer)
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  cleanups.push(() => { server.closeAllConnections(); server.close() })
  return { server, port: (server.address() as AddressInfo).port }
}

const attach = (endpoint: string, timeoutMs = 2_000, signal = new AbortController().signal) =>
  attachBrowser({ endpoint, proxyPort: 9, timeoutMs }, signal)

describe('debugging address', () => {
  it.each([
    '', 'http://127.0.0.1:9222', 'http://localhost:9222/', 'http://[::1]:9222', 'ws://127.0.0.1:9222/devtools/browser/a-b',
  ])('accepts %j', (cdpEndpoint) => {
    expect(Config({ cdpEndpoint }).cdpEndpoint.get()).toBe(cdpEndpoint)
  })
  it.each([
    'http://example.com:9222', 'https://127.0.0.1:9222', 'wss://localhost', 'http://localhost.example.com:9222', 'http://127.0.0.1@example.com/',
    'http://localhost:80@example.com', '127.0.0.1:9222', 'file:///etc/hosts', 'http://192.168.0.2:9222',
    'http://127.0.0.1:99999', 'http://127.999.0.1:9222', 'ws://127.0.0.1:9222', 'ws://127.0.0.1:9222/',
  ])('refuses %j', (cdpEndpoint) => {
    expect(isValidLocalEndpoint(cdpEndpoint)).toBe(false)
    expect(() => Config({ cdpEndpoint })).toThrow()
  })
})

describe('attachBrowser', () => {
  it.each<[string, RequestListener, RegExp]>([
    ['another server', (_req, res) => { res.writeHead(404).end() }, /status 404/u],
    ['another JSON document', (_req, res) => { res.end('{}') }, /not a debugging port/u],
    ['an endless answer', (_req, res) => { res.end('x'.repeat(100_000)) }, /too long/u],
    ['silence', () => {}, /No browser could be used/u],
  ])('reports %s', async (_case, answer, message) => {
    const { port } = await serve(answer)
    await expect(attach(`http://127.0.0.1:${port}`, 300)).rejects.toMatchObject({ code: 'BROWSER_UNAVAILABLE', message: expect.stringMatching(message) as string })
  })

  it('stays with the configured computer, whatever address the answer names', async () => {
    const { server, port } = await serve((_req, res) => { res.end(JSON.stringify({ webSocketDebuggerUrl: 'ws://browser.example:1/devtools/browser/x' })) })
    const sockets = new WebSocketServer({ server })
    cleanups.push(() => { for (const client of sockets.clients) client.terminate(); sockets.close() })
    const sent: { method: string; params: unknown }[] = []
    let path: string | undefined
    sockets.on('connection', (socket, request) => {
      path = request.url
      socket.on('message', (data: Buffer) => {
        const { id, method, params } = JSON.parse(data.toString()) as { id: number; method: string; params: unknown }
        sent.push({ method, params })
        socket.send(JSON.stringify({ id, result: { product: 'Chrome/1', browserContextId: 'ctx' } }))
      })
    })
    const browser = await attach(`http://127.0.0.1:${port}`)
    expect(path).toBe('/devtools/browser/x')
    expect(browser).toMatchObject({ product: 'Chrome/1', contextId: 'ctx' })
    await Promise.all([browser.close(), browser.close()])
    await browser.connection.closed
    expect(sent).toEqual([
      { method: 'Browser.getVersion', params: {} },
      { method: 'Target.createBrowserContext', params: { disposeOnDetach: true, proxyServer: 'http://127.0.0.1:9', proxyBypassList: '<-loopback>' } },
      // Never Browser.close: the browser is somebody else's.
      { method: 'Target.disposeBrowserContext', params: { browserContextId: 'ctx' } },
    ])
  })

  it('rejects with the reason of a cancellation', async () => {
    const { port } = await serve(() => {})
    const stop = new AbortController()
    const attached = attach(`http://127.0.0.1:${port}`, 5_000, stop.signal)
    stop.abort(new Error('stopped'))
    await expect(attached).rejects.toThrow('stopped')
  })

  it('probes http and ws endpoints without creating a context', async () => {
    const { server, port } = await serve((_req, res) => {
      res.end(JSON.stringify({ Browser: 'Chrome/136.0', webSocketDebuggerUrl: 'ws://127.0.0.1:1/devtools/browser/x' }))
    })
    const sockets = new WebSocketServer({ server })
    cleanups.push(() => { for (const client of sockets.clients) client.terminate(); sockets.close() })
    const sent: string[] = []
    sockets.on('connection', (socket) => {
      socket.on('message', (data: Buffer) => {
        const { id, method } = JSON.parse(data.toString()) as { id: number; method: string }
        sent.push(method)
        socket.send(JSON.stringify({ id, result: { product: 'Chrome/136.0' } }))
      })
    })
    const signal = new AbortController().signal
    await expect(probeBrowserEndpoint(`http://127.0.0.1:${port}`, 1_000, signal)).resolves.toEqual({ ok: true, product: 'Chrome/136.0' })
    await expect(probeBrowserEndpoint(`ws://127.0.0.1:${port}/devtools/browser/x`, 1_000, signal)).resolves.toEqual({ ok: true, product: 'Chrome/136.0' })
    expect(sent).toEqual(['Browser.getVersion'])
    await expect(probeBrowserEndpoint(`ws://127.0.0.1:${port}`, 1_000, signal)).resolves.toMatchObject({ ok: false, error: expect.stringMatching(/\/devtools\/browser/u) as string })
    const bad = await serve((_req, res) => { res.writeHead(404).end() })
    await expect(probeBrowserEndpoint(`http://127.0.0.1:${bad.port}`, 1_000, signal)).resolves.toMatchObject({ ok: false, error: expect.stringMatching(/status 404/u) as string })
  })
})
