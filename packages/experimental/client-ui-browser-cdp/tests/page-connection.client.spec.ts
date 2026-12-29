// @vitest-environment jsdom
import { BROWSER_VIEW_GONE, BROWSER_VIEW_PATH } from '@deepseek-ai/dsh-browser-cdp/types'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { connectPage, pageAddress } from '../src/client/page-connection.ts'
import { FakeSocket } from './fixtures.client.ts'

const released = vi.fn()

beforeEach(() => {
  vi.useFakeTimers()
  FakeSocket.all = []
  vi.stubGlobal('WebSocket', FakeSocket)
  vi.stubGlobal('createImageBitmap', async (data: string) => {
    if (data === 'damaged') throw new Error('damaged')
    return { data, close: released }
  })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); released.mockClear() })

function connect() {
  const draw = vi.fn((_picture: ImageBitmap) => true)
  const connected = vi.fn()
  return { draw, connected, connection: connectPage('ws://host/', { draw, connected }) }
}

it('names the tab on the page\'s own Host or the one its shell gives', () => {
  expect(pageAddress('s 1', 't1')).toBe(`${document.baseURI.replace('http', 'ws')}${BROWSER_VIEW_PATH.slice(1)}?session=s+1&tab=t1`)
  vi.stubGlobal('__DSH_TRANSPORT__', { streamBaseUrl: 'https://dsh.test/base/' })
  expect(pageAddress('s', 't')).toBe('wss://dsh.test/base/api/browser.view?session=s&tab=t')
})

it('asks for the next picture after drawing one, also after a damaged one', async () => {
  const { draw } = connect()
  const socket = FakeSocket.last
  socket.open()
  socket.receive('one')
  await vi.advanceTimersByTimeAsync(0)
  expect(draw).toHaveBeenCalledWith(expect.objectContaining({ data: 'one' }))
  expect(released).toHaveBeenCalledTimes(1)
  socket.receive('damaged')
  await vi.advanceTimersByTimeAsync(0)
  expect(socket.sent).toEqual([{ type: 'ready' }, { type: 'ready' }])
  expect(draw).toHaveBeenCalledTimes(1)
})

it('connects again after a loss, but not to a tab that is gone', async () => {
  const { connection, connected } = connect()
  connection.send({ type: 'text', text: 'too early' })
  FakeSocket.last.open()
  FakeSocket.last.close(1006)
  connection.send({ type: 'text', text: 'too late' })
  expect(connected.mock.calls).toEqual([[false]])
  await vi.advanceTimersByTimeAsync(1_000)
  expect(FakeSocket.all).toHaveLength(2)
  expect(FakeSocket.all.flatMap(socket => socket.sent)).toEqual([])
  FakeSocket.last.close(BROWSER_VIEW_GONE)
  await vi.advanceTimersByTimeAsync(5_000)
  expect(FakeSocket.all).toHaveLength(2)
})

it('requires a drawn picture on each socket before forwarding input', async () => {
  const { connection, connected } = connect()
  const input = { type: 'text', text: 'typed' } as const
  for (let attempt = 0; attempt < 2; attempt++) {
    const socket = FakeSocket.last
    socket.open()
    connection.send(input)
    socket.receive('damaged')
    await vi.advanceTimersByTimeAsync(0)
    connection.send(input)
    expect(socket.sent).toEqual([{ type: 'ready' }])
    socket.receive('fresh')
    await vi.advanceTimersByTimeAsync(0)
    expect(connected).toHaveBeenLastCalledWith(true)
    connection.send(input)
    expect(socket.sent).toEqual([{ type: 'ready' }, { type: 'ready' }, input])
    socket.close(1006)
    await vi.advanceTimersByTimeAsync(1_000)
  }
  connection.close()
})

it('stays closed', async () => {
  const { connection } = connect()
  FakeSocket.last.close(1006)
  connection.close()
  await vi.advanceTimersByTimeAsync(5_000)
  expect(FakeSocket.all).toHaveLength(1)
})
