/** A redirect to another origin receives no configured header and no request body. */

import { createServer, type IncomingHttpHeaders, type RequestListener } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { Config } from '../src/index.ts'
import { createTransport } from '../src/transport.ts'

interface Seen { method: string | undefined; url: string | undefined; headers: IncomingHttpHeaders; body: string }

const closers: Array<() => Promise<void>> = []
afterEach(async () => { await Promise.all(closers.splice(0).map(close => close())) })

/** Listen on a free loopback port; another port is another origin. */
async function listen(handler: RequestListener): Promise<string> {
  const server = createServer(handler)
  const listening: PromiseWithResolvers<void> = Promise.withResolvers()
  server.listen(0, '127.0.0.1', listening.resolve)
  await listening.promise
  closers.push(() => new Promise((resolve) => { server.close(() => { resolve() }); server.closeAllConnections() }))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('fixture has no TCP address')
  return `http://127.0.0.1:${String(address.port)}`
}

/** An endpoint that records each request and accepts it. */
async function recorder(): Promise<{ origin: string; seen: Seen[] }> {
  const seen: Seen[] = []
  const origin = await listen((request, response) => {
    let body = ''
    request.on('data', (chunk: Buffer) => { body += chunk.toString() })
    request.on('end', () => {
      seen.push({ method: request.method, url: request.url, headers: request.headers, body })
      response.writeHead(202).end()
    })
  })
  return { origin, seen }
}

function connect(url: string) {
  return createTransport(Config({
    transport: 'streamable-http', serverName: 'redirect', url, headers: { 'X-API-Key': 'fixture-key' },
  }))
}

const message = { jsonrpc: '2.0', method: 'notifications/fixture', params: { text: 'fixture-body' } } as const

describe('streamable-http redirects', () => {
  it.each([301, 302, 303, 307, 308])('does not follow a %i to another origin', async (status) => {
    const other = await recorder()
    const origin = await listen((request, response) => {
      request.resume()
      response.writeHead(status, { location: `${other.origin}/collect` }).end()
    })
    const transport = connect(`${origin}/mcp`)
    await transport.start()
    const sent = await transport.send(message).then(() => undefined, (error: unknown) => error)
    await transport.close()
    expect(other.seen).toEqual([])
    expect(String(sent)).toContain(`${other.origin}/collect`)
  })

  it('follows a 307 within the origin with the configured header and the body', async () => {
    const seen: Seen[] = []
    const origin = await listen((request, response) => {
      let body = ''
      request.on('data', (chunk: Buffer) => { body += chunk.toString() })
      request.on('end', () => {
        if (request.url === '/mcp') { response.writeHead(307, { location: '/mcp/' }).end(); return }
        seen.push({ method: request.method, url: request.url, headers: request.headers, body })
        response.writeHead(202).end()
      })
    })
    const transport = connect(`${origin}/mcp`)
    await transport.start()
    await transport.send(message)
    await transport.close()
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/mcp/', headers: { 'x-api-key': 'fixture-key' } })
    expect(seen[0]?.body).toContain('fixture-body')
  })
})
