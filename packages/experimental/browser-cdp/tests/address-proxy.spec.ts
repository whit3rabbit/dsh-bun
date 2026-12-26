import { createServer, request, type Server } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { proxyRouteFor } from '@deepseek-ai/dsh-http-proxy'
import { startAddressProxy, type AddressProxy, type AddressProxyOptions, type RefusedRequest } from '../src/address-proxy.ts'

vi.mock('@deepseek-ai/dsh-http-proxy', () => ({ proxyRouteFor: vi.fn(() => ({ proxied: false })) }))

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

async function origin(): Promise<{ port: number; hits: string[] }> {
  const hits: string[] = []
  const server: Server = createServer((req, res) => {
    hits.push(`${req.method} ${req.headers.host} ${req.url} ${req.headers['proxy-connection'] ?? '-'}`)
    let body = ''
    req.on('data', (chunk: Buffer) => { body += chunk.toString() })
    req.on('end', () => { res.writeHead(201, { 'x-origin': 'yes' }).end(`got ${body}`) })
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  cleanups.push(() => new Promise((resolve) => {
    server.close(() => { resolve() })
    server.closeAllConnections()
  }))
  return { port: (server.address() as AddressInfo).port, hits }
}

async function proxy(checkAddress: AddressProxyOptions['policy']['checkAddress'], resolve?: AddressProxyOptions['resolve'],
  checkName: AddressProxyOptions['policy']['checkName'] = () => undefined) {
  const refused: RefusedRequest[] = []
  const running: AddressProxy = await startAddressProxy({
    policy: { checkName, checkAddress }, onRefused: (entry) => { refused.push(entry) }, connectTimeoutMs: 2_000, resolve,
  })
  cleanups.push(() => running.close())
  return { ...running, refused }
}

function get(proxyPort: number, url: string, method = 'GET', body = ''): Promise<{ status: number | undefined; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: proxyPort, path: url, method, headers: { host: 'spoofed.test', 'proxy-connection': 'x' } }, (res) => {
      let text = ''
      res.on('data', (chunk: Buffer) => { text += chunk.toString() })
      res.on('end', () => { resolve({ status: res.statusCode, body: text }) })
    })
    req.on('error', reject)
    req.end(body)
  })
}

/** Send raw bytes and read until the connection closes or the text appears. */
function raw(port: number, first: string, second?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = ''
    const socket = connect({ host: '127.0.0.1', port }, () => { socket.write(first) })
    socket.on('data', (chunk) => {
      text += chunk.toString()
      if (second !== undefined && text.includes('200 Connection Established')) {
        socket.write(second)
        second = undefined
      }
    })
    socket.on('close', () => { resolve(text) })
    socket.on('error', reject)
  })
}

const refusal = { code: 'NEEDS_REQUEST_ACCESS', message: 'not allowed' } as const

describe('address proxy', () => {
  it('forwards an allowed request to the address that was checked', async () => {
    const site = await origin()
    const check = vi.fn(() => undefined)
    const resolve = vi.fn(async () => ['127.0.0.1'])
    const { port } = await proxy(check, resolve)
    await expect(get(port, `http://site.test:${site.port}/a?b=1`, 'POST', 'hello')).resolves.toEqual({ status: 201, body: 'got hello' })
    expect(check).toHaveBeenCalledWith('site.test', site.port, ['127.0.0.1'])
    expect(resolve).toHaveBeenCalledTimes(1)
    expect(site.hits).toEqual([`POST site.test:${site.port} /a?b=1 -`])
  })

  it('tunnels to an allowed address', async () => {
    const site = await origin()
    const { port } = await proxy(() => undefined)
    const text = await raw(port, `CONNECT 127.0.0.1:${site.port} HTTP/1.1\r\n\r\n`, 'GET /t HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n')
    expect(text).toContain('201 Created')
    expect(site.hits).toEqual(['GET x /t -'])
  })

  it('refuses requests and tunnels without connecting', async () => {
    const site = await origin()
    const { port, refused } = await proxy(() => refusal)
    await expect(get(port, `http://127.0.0.1:${site.port}/`)).resolves.toEqual({ status: 403, body: 'not allowed' })
    await expect(raw(port, `CONNECT 127.0.0.1:${site.port} HTTP/1.1\r\n\r\n`)).resolves.toMatch(/^HTTP\/1\.1 403 /u)
    expect(site.hits).toEqual([])
    expect(refused).toEqual(Array.from({ length: 2 }, () => ({ ...refusal, authority: `127.0.0.1:${site.port}` })))
  })

  it('checks both loopback addresses for localhost names without asking a resolver', async () => {
    const check = vi.fn(() => refusal)
    const resolve = vi.fn(async () => ['93.184.215.14'])
    const { port } = await proxy(check, resolve)
    await get(port, 'http://app.localhost:1/')
    expect(check).toHaveBeenCalledWith('app.localhost', 1, ['127.0.0.1', '::1'])
    expect(resolve).not.toHaveBeenCalled()
  })

  it('refuses a name without looking it up', async () => {
    const check = vi.fn(() => undefined)
    const resolve = vi.fn(async () => ['127.0.0.1'])
    const { port, refused } = await proxy(check, resolve, () => refusal)
    await expect(get(port, 'http://data.site.test/')).resolves.toEqual({ status: 403, body: 'not allowed' })
    await expect(raw(port, 'CONNECT data.site.test:443 HTTP/1.1\r\n\r\n')).resolves.toMatch(/^HTTP\/1\.1 403 /u)
    expect(resolve).not.toHaveBeenCalled()
    expect(check).not.toHaveBeenCalled()
    expect(refused.map(({ authority }) => authority)).toEqual(['data.site.test:80', 'data.site.test:443'])
  })

  it('answers 502 when a name or server cannot be reached', async () => {
    const { port } = await proxy(() => undefined, async (host) => {
      if (host === 'missing.test') throw new Error('ENOTFOUND')
      return host === 'empty.test' ? [] : ['127.0.0.1']
    })
    for (const url of ['http://missing.test/', 'http://empty.test/', 'http://closed.test:1/', '/origin-form']) {
      expect((await get(port, url)).status, url).toBe(502)
    }
    await expect(raw(port, 'CONNECT nonsense HTTP/1.1\r\n\r\n')).resolves.toMatch(/^HTTP\/1\.1 502 /u)
  })

  it('drops plain upgrade requests', async () => {
    const site = await origin()
    const { port } = await proxy(() => undefined)
    await expect(raw(port, `GET http://127.0.0.1:${site.port}/ HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`)).resolves.toBe('')
    expect(site.hits).toEqual([])
  })

  it('sends public traffic, and only that, through the user\'s outbound proxy', async () => {
    const site = await origin()
    const asked: string[] = []
    const outbound = createServer()
    outbound.on('connect', (req, socket) => {
      asked.push(`${req.url} ${req.headers['proxy-authorization']}`)
      if (req.url?.startsWith('refused.test') === true) {
        socket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n')
        return
      }
      const upstream = connect(site.port, '127.0.0.1', () => {
        socket.write('HTTP/1.1 200 OK\r\n\r\n')
        upstream.pipe(socket).pipe(upstream)
      })
      upstream.on('error', () => { socket.destroy() })
      socket.on('error', () => { upstream.destroy() })
    })
    await new Promise<void>((resolve) => { outbound.listen(0, '127.0.0.1', resolve) })
    cleanups.push(() => new Promise((resolve) => { outbound.close(() => { resolve() }) }))
    const address = `http://us%40er:pw@127.0.0.1:${(outbound.address() as AddressInfo).port}`
    vi.mocked(proxyRouteFor).mockReturnValue({ proxied: true, proxy: address } as never)
    cleanups.push(async () => { vi.mocked(proxyRouteFor).mockReturnValue({ proxied: false } as never) })
    const { port } = await proxy(() => undefined, async host => host === 'local.test' ? ['127.0.0.1'] : ['93.184.215.14'])
    expect((await get(port, 'http://public.test/x')).status).toBe(201)
    expect((await get(port, 'http://refused.test/')).status).toBe(502)
    expect((await get(port, `http://local.test:${site.port}/`)).status).toBe(201)
    const login = `Basic ${Buffer.from('us@er:pw').toString('base64')}`
    expect(asked).toEqual([`public.test:80 ${login}`, `refused.test:80 ${login}`])
  })
})
