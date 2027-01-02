import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { CdpConnection, pipeTransport } from '../src/cdp.ts'

function connected(timeoutMs = 1_000) {
  const toBrowser = new PassThrough()
  const fromBrowser = new PassThrough()
  const connection = new CdpConnection(pipeTransport(toBrowser, fromBrowser), timeoutMs)
  let written = ''
  toBrowser.on('data', (chunk: Buffer) => { written += chunk.toString() })
  const sent = () => written.split('\0').filter(Boolean).map(text => JSON.parse(text) as Record<string, unknown>)
  const reply = (message: unknown) => { fromBrowser.write(`${JSON.stringify(message)}\0`) }
  return { connection, fromBrowser, sent, reply }
}

describe('CDP connection', () => {
  it('pairs answers with commands and joins messages split across chunks', async () => {
    const { connection, fromBrowser, sent } = connected()
    const first = connection.send('A.one', { x: 1 }, { sessionId: 's' })
    const second = connection.send('A.two')
    await vi.waitFor(() => { expect(sent()).toHaveLength(2) })
    expect(sent()).toEqual([{ id: 1, method: 'A.one', params: { x: 1 }, sessionId: 's' }, { id: 2, method: 'A.two', params: {} }])
    const bytes = Buffer.from('{"id":2,"result":{"text":"é"}}\0{"id":1,"result":{}}\0')
    for (const byte of bytes) fromBrowser.write(Buffer.from([byte]))
    await expect(second).resolves.toEqual({ text: 'é' })
    await expect(first).resolves.toEqual({})
  })

  it('delivers events only to their session', async () => {
    const { connection, reply } = connected()
    const page = vi.fn()
    const browser = vi.fn()
    const off = connection.on('s', page)
    connection.on(undefined, browser)
    reply({ method: 'P.x', params: { a: 1 }, sessionId: 's' })
    reply({ method: 'T.y' })
    await vi.waitFor(() => { expect(browser).toHaveBeenCalledWith('T.y', {}) })
    expect(page).toHaveBeenCalledExactlyOnceWith('P.x', { a: 1 })
    off()
    reply({ method: 'P.x', sessionId: 's' })
    reply({ method: 'T.z' })
    await vi.waitFor(() => { expect(browser).toHaveBeenCalledTimes(2) })
    expect(page).toHaveBeenCalledTimes(1)
  })

  it('reports rejection, deadline, and cancellation', async () => {
    const { connection, reply } = connected(20)
    const rejected = connection.send('A.bad')
    reply({ id: 1, error: { message: 'no such node' } })
    await expect(rejected).rejects.toMatchObject({ code: 'CDP_FAILED', message: 'no such node' })
    await expect(connection.send('A.slow')).rejects.toMatchObject({ code: 'CDP_TIMEOUT' })
    const reason = new Error('stopped')
    const controller = new AbortController()
    const canceled = connection.send('A.long', {}, { signal: controller.signal, timeoutMs: 5_000 })
    controller.abort(reason)
    await expect(canceled).rejects.toBe(reason)
    await expect(connection.send('A.late', {}, { signal: controller.signal })).rejects.toBe(reason)
  })

  it('lets no deadline of a held session pass', async () => {
    const { connection, reply } = connected(60)
    const order: string[] = []
    const slow = connection.send('A.slow', {}, { sessionId: 's' }).finally(() => { order.push('slow') })
    const failing = expect(slow).rejects.toMatchObject({ code: 'CDP_TIMEOUT' })
    const first = connection.hold('s')
    const second = connection.hold('s')
    const late = connection.send('A.late', {}, { sessionId: 's' })
    const expired = vi.fn()
    connection.timer('s', 10, expired)
    connection.timer('s', 10, expired)()
    await expect(connection.send('A.other', {}, { sessionId: 'x' })).rejects.toMatchObject({ code: 'CDP_TIMEOUT' })
    await new Promise((resolve) => { setTimeout(resolve, 80) })
    first()
    first()
    expect(order).toEqual([])
    expect(expired).not.toHaveBeenCalled()
    reply({ id: 2, result: { ok: 1 } })
    await expect(late).resolves.toEqual({ ok: 1 })
    second()
    await failing
    expect(expired).toHaveBeenCalledOnce()
  })

  it('fails waiting and later commands when the browser goes away', async () => {
    const { connection, fromBrowser } = connected()
    const waiting = connection.send('A.one')
    fromBrowser.end()
    await expect(waiting).rejects.toMatchObject({ code: 'BROWSER_DISCONNECTED' })
    await connection.closed
    await expect(connection.send('A.two')).rejects.toMatchObject({ code: 'BROWSER_DISCONNECTED' })
  })

  it('closes cleanly on malformed JSON instead of throwing', async () => {
    const { connection, fromBrowser } = connected()
    const waiting = connection.send('A.one')
    fromBrowser.write('{not-json\0')
    await expect(waiting).rejects.toMatchObject({ code: 'BROWSER_DISCONNECTED' })
    await connection.closed
  })
})
