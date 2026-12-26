/** WebServer admission applies Connection source checks once before route dispatch. */
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http'
import { Context } from '@deepseek-ai/cordis'
import * as Token from '@deepseek-ai/dsh-host-authentication-token'
import { BrowserAuth } from '@deepseek-ai/dsh-host-authentication-token/src/browser-auth.ts'
import WebServer, { type WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { afterEach, expect, it, vi } from 'vitest'
import * as Connection from '../src/index.ts'
import { provideBrowserCredentials } from './browser-credentials.host.ts'

const roots: Context[] = []
afterEach(async () => { for (const root of roots.splice(0)) await root.fiber.dispose() })

async function mounted() {
  const ctx = new Context()
  roots.push(ctx)
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  const connection = ctx.plugin(Connection)
  await connection.await()
  return { ctx, connection, origin: ctx.webServer.getOrigin() }
}

/** Send headers a browser owns, which `fetch` may replace. */
function send(url: string, method: string, headers: Record<string, string>) {
  return new Promise<{ status: number | undefined; headers: IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const request = httpRequest(url, { method, headers }, (response) => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', (chunk: string) => { body += chunk })
      response.once('end', () => { resolve({ status: response.statusCode, headers: response.headers, body }) })
    })
    request.once('error', reject)
    request.end()
  })
}

/** Response headers that let a page on another origin read the response or pass a preflight. */
function corsGrants(headers: IncomingHttpHeaders): string[] {
  return Object.keys(headers).filter(name => name.startsWith('access-control-'))
}

it('checks anonymous route sources without authenticating their credentials', async () => {
  const { ctx, origin } = await mounted()
  const authenticate = vi.fn(() => ctx.connection.browserPeer)
  ctx.connection.authentication.register({ authenticate })
  const handler = vi.fn<WebRoute['handler']>((_request, response) => { response.end('public') })
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/public', auth: 'anonymous', handler }))
  for (const headers of [{ host: 'untrusted.example' }, { origin: 'http://untrusted.example' }, { 'sec-fetch-site': 'cross-site' }]) {
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const request = httpRequest(`${origin}/public`, { headers }, (response) => {
        response.resume()
        response.once('end', () => { resolve(response.statusCode) })
      })
      request.once('error', reject)
      request.end()
    })
    expect(status).toBe(403)
  }
  expect(handler).not.toHaveBeenCalled()
  const response = await fetch(`${origin}/public`, { headers: { cookie: 'irrelevant=value' } })
  expect(response.status).toBe(200)
  expect(await response.text()).toBe('public')
  expect(authenticate).not.toHaveBeenCalled()
  expect(handler.mock.calls[0]?.[2]).toBeUndefined()
})

it('authenticates once and passes the selected Peer to shared and custom RPC routes', async () => {
  const { ctx, origin } = await mounted()
  const peer = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const authenticate = vi.fn(() => peer)
  ctx.connection.authentication.register({ authenticate })
  const handler = vi.fn<Connection.ConnectionRpcHandler>(async (_endpoint, _payload, _signal, caller) => ({ ok: true, value: caller.id }))
  ctx.connection.rpc.intercept('/api', () => true, handler)
  await ctx.plugin({ inject: ['connection', 'webServer'], apply(owner: Context) {
    owner.connection.rpc.handle('/custom', handler)
  } }).await()
  for (const channel of ['/api', '/custom']) {
    const response = await fetch(`${origin}${channel}/fixture/read`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: 'one', method: 'fixture/read', payload: {} }),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ result: { ok: true, value: peer.id } })
  }
  expect(authenticate).toHaveBeenCalledTimes(2)
  expect(handler).toHaveBeenCalledTimes(2)
  expect(handler.mock.calls.every(call => call[3] === peer)).toBe(true)
})

it('withdraws authorization with Connection and leaves authenticated routes unavailable', async () => {
  const { ctx, connection, origin } = await mounted()
  const handler = vi.fn<WebRoute['handler']>((_request, response) => { response.end('private') })
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/private', handler }))
  expect((await fetch(`${origin}/private`)).status).toBe(401)
  await connection.dispose()
  expect((await fetch(`${origin}/private`)).status).toBe(503)
  expect(handler).not.toHaveBeenCalled()
})

it('refuses a signed-in browser page on another port of the same host', async () => {
  const { ctx, origin } = await mounted()
  provideBrowserCredentials(ctx)
  await ctx.plugin(Token, { cookieMaxAgeDays: 30 }).await()
  const auth = await BrowserAuth.create(ctx[Context.root], ctx.credentials, 30)
  const login = await send(auth.authenticatedUrl(`${origin}/`), 'GET', {})
  const cookie = login.headers['set-cookie']?.[0]?.split(';', 1)[0]
  if (cookie === undefined) throw new Error('token exchange minted no cookie')
  const handler = vi.fn<WebRoute['handler']>((_request, response) => { response.end('private') })
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/private', handler }))

  const own = await send(`${origin}/private`, 'GET', { cookie, origin, 'sec-fetch-site': 'same-origin' })
  expect(own).toMatchObject({ status: 200, body: 'private' })
  handler.mockClear()

  // SameSite ignores the port, so a browser attaches the session cookie to both requests.
  const page = { cookie, origin: 'http://127.0.0.1:1', 'sec-fetch-site': 'same-site' }
  const read = await send(`${origin}/private`, 'GET', page)
  expect(read).toMatchObject({ status: 403, body: 'forbidden' })
  const preflight = await send(`${origin}/private`, 'OPTIONS', {
    'origin': page.origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type',
  })
  expect(preflight.status).toBe(403)
  expect(handler).not.toHaveBeenCalled()
  expect([...corsGrants(own.headers), ...corsGrants(read.headers), ...corsGrants(preflight.headers)]).toEqual([])
})
