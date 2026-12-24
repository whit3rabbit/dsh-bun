/** The Inspector with a Bun Host: a real `bun` process evaluated and paused through its Worker. */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { once } from 'node:events'
import { request as httpRequest } from 'node:http'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { InspectorEndpoint } from '../src/host/bridge/controller.ts'
import { TestCdpClient } from './fixtures/cdp-client.host.ts'

const EVENT_WAIT = { timeout: 5_000 }

describe('Inspector on a Bun Host', () => {
  let host: ChildProcessWithoutNullStreams
  let endpoint: InspectorEndpoint
  let cdp: TestCdpClient
  let stderr = ''

  beforeAll(async () => {
    host = spawn('bun', [fileURLToPath(new URL('./fixtures/debug-host.ts', import.meta.url))])
    host.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
    const [line] = await Promise.race([
      once(createInterface({ input: host.stdout }), 'line') as Promise<[string]>,
      once(host, 'exit').then(() => { throw new Error(`Bun Host exited: ${stderr}`) }),
    ])
    endpoint = JSON.parse(line) as InspectorEndpoint
    cdp = await TestCdpClient.connect(endpoint.webSocketDebuggerUrl)
    await cdp.call('Runtime.enable')
  }, 30_000)

  afterAll(async () => {
    await cdp?.close()
    if (host.exitCode !== null) return
    const exited = once(host, 'exit')
    host.stdin.write('stop\n')
    const [code] = await exited as [number]
    // A rejection the Inspector left unhandled would end the Host with code 1.
    expect(code, stderr).toBe(0)
  }, 30_000)

  const evaluate = async (expression: string, params: Record<string, unknown> = {}) =>
    (await cdp.call('Runtime.evaluate', { expression, replMode: true, ...params })).result

  it('evaluates expressions, keeps declarations, and expands objects', async () => {
    expect(await evaluate('let answer = 41; answer + 1')).toMatchObject({ result: { type: 'number', value: 42 } })
    expect(await evaluate('answer')).toMatchObject({ result: { value: 41 } })
    const object = await evaluate('({ nested: { value: 7 } })')
    const { objectId } = object?.result as { objectId: string }
    const properties = await cdp.call('Runtime.getProperties', { objectId, ownProperties: true })
    expect(properties.result?.result).toContainEqual(expect.objectContaining({ name: 'nested' }))
    expect(cdp.events).toContainEqual(expect.objectContaining({
      method: 'Runtime.executionContextCreated',
      params: { context: expect.objectContaining({ name: 'Host', auxData: { isDefault: true } }) as unknown },
    }))
  })

  it('reports thrown errors with their exception details', async () => {
    expect(await evaluate('null.missing')).toMatchObject({
      exceptionDetails: { exception: { className: 'TypeError' } },
    })
  })

  it('supports top-level await, including a rejection that must not end the Host', async () => {
    expect(await evaluate('const awaited = await Promise.resolve(3); awaited + 1')).toMatchObject({ result: { value: 4 } })
    expect(await evaluate('awaited')).toMatchObject({ result: { value: 3 } })
    expect(await evaluate('await Promise.resolve({ deep: 1 })', { returnByValue: true })).toMatchObject({ result: { value: { deep: 1 } } })
    expect(await evaluate('await Promise.reject(new RangeError("refused"))')).toMatchObject({
      exceptionDetails: { exception: { className: 'RangeError' } },
    })
    expect(await evaluate('await await')).toMatchObject({ exceptionDetails: { exception: { className: 'SyntaxError' } } })
  })

  it('awaits a promise by its object id', async () => {
    const promise = await evaluate('new Promise(resolve => setTimeout(() => resolve(9), 5))')
    const { objectId: promiseObjectId } = promise?.result as { objectId: string }
    expect((await cdp.call('Runtime.awaitPromise', { promiseObjectId, returnByValue: true })).result).toMatchObject({ result: { value: 9 } })
  })

  it('refuses an evaluation that must not have side effects', async () => {
    const refused = await cdp.call('Runtime.evaluate', { expression: 'globalThis.typed = true', throwOnSideEffect: true })
    expect(refused.error?.message).toContain('not available on Bun')
    expect(await evaluate('globalThis.typed')).toMatchObject({ result: { type: 'undefined' } })
  })

  it('pauses the Host at a breakpoint, reads the frame, and resumes', async () => {
    await cdp.call('Debugger.enable')
    const running = evaluate('(function paused(value) { const local = value * 2; debugger; return local })(21)')
    const paused = await vi.waitFor(() => {
      const event = cdp.events.find(candidate => candidate.method === 'Debugger.paused')
      expect(event).toBeDefined()
      return event!
    }, EVENT_WAIT)
    const [frame] = paused.params?.callFrames as [{ callFrameId: string; functionName: string }]
    expect(frame.functionName).toBe('paused')
    const local = await cdp.call('Debugger.evaluateOnCallFrame', {
      callFrameId: frame.callFrameId, expression: 'local', returnByValue: true,
    })
    expect(local.result?.result).toMatchObject({ value: 42 })
    expect((await cdp.call('Debugger.resume')).error).toBeUndefined()
    expect(await running).toMatchObject({ result: { value: 42 } })
  })

  it('answers discovery and CDP only under a loopback host name', async () => {
    type Status = number | undefined
    const status = (path: string, host: string, headers = {}) => new Promise<Status>((resolve, reject) => {
      const request = httpRequest(new URL(path, endpoint.httpUrl), { headers: { ...headers, host } }, (response) => {
        response.resume()
        resolve(response.statusCode)
      })
      request.on('upgrade', (response, socket) => {
        socket.destroy()
        resolve(response.statusCode)
      })
      request.on('error', reject)
      request.end()
    })
    const upgrade = {
      connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'AAAAAAAAAAAAAAAAAAAAAA==',
    }
    const target = new URL(endpoint.webSocketDebuggerUrl)
    expect(await status('/json/list', target.host)).toBe(200)
    expect(await status('/json/list', `rebound.example:${target.port}`)).toBe(403)
    expect(await status(target.pathname, target.host, upgrade)).toBe(101)
    expect(await status(target.pathname, `rebound.example:${target.port}`, upgrade)).toBe(403)
  })
})
