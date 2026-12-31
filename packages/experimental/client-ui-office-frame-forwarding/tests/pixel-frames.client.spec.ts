// @vitest-environment jsdom
/** Pixel views draw Remote replies on a canvas and answer the viewport contract of a frame-forwarding channel. */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { FrameRxId } from '@deepseek-ai/dsh-frame-forwarding/types'
import type { FrameRxEvent } from '@deepseek-ai/dsh-frame-forwarding/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { officeLease } from './helpers/office-lease.client.ts'
import { mountEnvironment } from './helpers/mount-environment.client.ts'
import { OfficeConnection } from '../src/client/connection.ts'
import { PixelFrameReceiver, type PixelFrame } from '../src/client/pixel-frames.ts'
import type { OfficeDocumentId, OfficeOpenRequest } from '../src/types.ts'

let env: ReturnType<typeof mountEnvironment>
beforeEach(() => { env = mountEnvironment() })
afterEach(() => { env.restore(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const red: PixelFrame = { width: 1, height: 1, rgba: Uint8Array.of(255, 0, 0, 255) }
const window = { x: 100, y: 200, width: 300, height: 400 }

function fixture(frameRate = 100) {
  const element = document.createElement('div'), failure = vi.fn(), events: FrameRxEvent[] = []
  document.body.append(element)
  const rx = new PixelFrameReceiver(brandString<FrameRxId>('view'), frameRate)
  rx.onEvent((event) => { events.push(event) })
  const canvas = () => element.querySelector('canvas')
  return { element, failure, events, rx, canvas, mount: () => rx.mount(element, failure) }
}

test('a mounted view publishes its device size, and a new version only when something changed', async () => {
  const f = fixture()
  f.mount(); await env.flush()
  expect(f.rx.viewport).toMatchObject({ width: 1600, height: 1000, deviceScaleFactor: 2, visible: true })
  const { version } = f.rx.viewport!
  env.resize(); await env.flush()
  expect(f.rx.viewport!.version).toBe(version)
  f.rx.setVisible(false)
  expect(f.rx.viewport).toMatchObject({ visible: false, version: version + 1 })
  f.rx.setVisible(true)
  const viewport = await f.rx.setContentWindow(window)
  expect(viewport.version).toBe(version + 3)
  expect(await f.rx.setContentWindow({ ...window })).toBe(viewport)
  expect(() => f.rx.mount(f.element, f.failure)).toThrow('already has a mount')
})

test('a painted window follows the document while it scrolls and drops an older generation', async () => {
  const f = fixture()
  f.mount(); await env.flush()
  const { version } = await f.rx.setContentWindow(window)
  f.rx.setContentView({ x: 100, y: 200, scale: 2 })
  f.rx.present(red, { generation: version, window })
  expect(f.rx.submittedWindow).toEqual(window)
  expect(f.events.at(-1)).toEqual({ kind: 'content', submittedGeneration: version })
  expect(f.canvas()!.style).toMatchObject({ width: '600px', height: '800px', transform: 'translate(0px, 0px)' })
  f.rx.setContentView({ x: 150, y: 210, scale: 2 })
  expect(f.canvas()!.style.transform).toBe('translate(-100px, -20px)')
  f.rx.present(red, { generation: version - 1, window: { ...window, x: 0 } })
  expect(f.rx.submittedWindow).toEqual(window)
  expect(env.putImageData).toHaveBeenCalledOnce()
})

test('unmounting restores the element, withdraws the content, and allows another mount', async () => {
  const f = fixture()
  f.element.style.isolation = 'auto'
  const unmount = f.mount(); await env.flush()
  f.rx.present(red, { generation: 1, window })
  unmount(); unmount()
  expect(f.canvas()).toBeNull()
  expect(f.element.style.isolation).toBe('auto')
  expect(f.events.slice(-2)).toMatchObject([{ kind: 'content' }, { kind: 'viewport', viewport: { visible: false } }])
  expect(f.events.at(-2)).toHaveProperty('submittedGeneration', undefined)
  const { version } = f.rx.viewport!
  f.rx.present(red, { generation: version, window })
  expect(env.putImageData).toHaveBeenCalledOnce()
  expect(() => { f.rx.setVisible(true) }).toThrow('require mount')
  f.mount(); await env.flush()
  expect(f.rx.viewport!.version).toBeGreaterThan(version)
})

test('a canvas that cannot draw ends the mount and reports why', async () => {
  const f = fixture()
  f.mount(); await env.flush()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValueOnce(null)
  f.rx.present(red, { generation: 1, window })
  expect(f.failure).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'This browser provides no 2D canvas.' }))
  expect(f.canvas()).toBeNull()
})

test('a slideshow pulls one frame at a time, announces the first image, and stops after the request in flight', async () => {
  const f = fixture(), loaded = vi.fn()
  f.element.addEventListener('loadeddata', loaded, true)
  f.mount(); await env.flush()
  const requests: { force: boolean; reply: (frame: PixelFrame | undefined) => void }[] = []
  const read = (force: boolean) => new Promise<PixelFrame | undefined>((reply) => { requests.push({ force, reply }) })
  await f.rx.stream(true, read)
  await vi.waitFor(() => { expect(requests).toHaveLength(1) })
  await new Promise(resolve => setTimeout(resolve, 40))
  expect(requests).toHaveLength(1)
  requests[0]!.reply(red)
  await vi.waitFor(() => { expect(requests).toHaveLength(2) })
  expect(requests.map(({ force }) => force)).toEqual([true, false])
  expect(loaded).toHaveBeenCalledOnce()
  expect(f.rx.submittedWindow).toBeUndefined()
  expect(f.canvas()!.style.width).toBe('100%')
  requests[1]!.reply({ width: 1, height: 1, rgba: new Uint8Array() })
  await vi.waitFor(() => { expect(requests).toHaveLength(3) })
  expect(env.putImageData).toHaveBeenCalledOnce()
  let stopped = false
  const stopping = f.rx.stream(false, read).then(() => { stopped = true })
  await Promise.resolve()
  expect(stopped).toBe(false)
  requests[2]!.reply(red)
  await stopping
  expect(requests).toHaveLength(3)
})

test('a failed slideshow request reaches the view as a producer error', async () => {
  const f = fixture()
  f.mount(); await env.flush()
  await f.rx.stream(true, async () => { throw new Error('engine stopped') })
  await vi.waitFor(() => { expect(f.events.at(-1)).toMatchObject({ kind: 'error', source: 'producer', error: 'engine stopped' }) })
})

test('closing ends the view once and later listeners hear nothing', async () => {
  const f = fixture(), log = vi.spyOn(console, 'error').mockImplementation(() => {})
  f.rx.onEvent(() => { throw new Error('listener failed') })
  expect(log).toHaveBeenCalled()
  await expect(f.rx.ready()).resolves.toBe(f.rx.connectionId)
  await f.rx.close(); await f.rx.close()
  await expect(f.rx.closed).resolves.toBe('closed')
  expect(f.events.at(-1)).toMatchObject({ kind: 'state', channel: { state: 'closed' } })
  await expect(f.rx.ready()).rejects.toThrow('closed')
  expect(f.mount).toThrow('closed')
  const late = vi.fn()
  f.rx.onEvent(late)()
  expect(late).not.toHaveBeenCalled()
})

test('a document with pixel frames paints and plays through Remote replies without frame forwarding', async () => {
  const id = brandString<OfficeDocumentId>('doc')
  const nativeView = { rx: brandString<FrameRxId>('view'), frameTimeoutMs: 1000, pixels: { frameRate: 100 } }
  const pixels = { ...red, rgba: new Blob([Uint8Array.from(red.rgba)]) }
  const pagePreview = vi.fn(async () => ({ ok: true as const, value: { documentId: id, nativeView, ...pixels } }))
  const presentationFrame = vi.fn(async () => ({ ok: true as const, value: { documentId: id, nativeView, ...pixels } }))
  const presentation = vi.fn(async () => ({ ok: true as const, value: { documentId: id, nativeView } }))
  const remote = {
    async *open() {
      yield { kind: 'opened', document: { documentId: id, nativeView, rendering: { operationTimeoutMs: 1000 },
        info: { documentType: 'presentation', renderBackend: 'raster', width: 100, height: 100, part: 0, rectangles: '', parts: [] } } }
    },
    pagePreview, presentationFrame, presentation, paint: vi.fn(), release: vi.fn(async () => ({ ok: true, value: {} })),
  }
  const connection = new OfficeConnection(undefined, remote as never, officeLease)
  await connection.open({ sessionId: brandString<import('@deepseek-ai/dsh-session/types').SessionId>('session'), address: 'a',
    owner: brandString<OfficeOpenRequest['owner']>('tab'), revision: 1, path: 'slides.pptx' })
  const session = connection.frameForwardingSession(id)!, element = document.createElement('div')
  document.body.append(element)
  const unmount = session.mount(element, vi.fn(), true); await env.flush()
  const { version } = await session.rx.setContentWindow(window)
  await connection.requestFrame(id, { ...window, pixelWidth: 1, pixelHeight: 1 }, version)
  expect(pagePreview).toHaveBeenCalledExactlyOnceWith(id, { ...window, pixelWidth: 1, pixelHeight: 1 })
  expect(remote.paint).not.toHaveBeenCalled()
  expect(session.rx.submittedWindow).toEqual(window)
  unmount()

  const send = connection.document(() => id), waiting = vi.fn(), failure = vi.fn()
  const playback = session.startPlayback(element, (control, signal) => send.playback(session, control, signal), failure, waiting)
  await env.flush(); await playback.ready
  await vi.waitFor(() => { expect(waiting).toHaveBeenCalledWith(false) })
  expect(presentationFrame).toHaveBeenNthCalledWith(1, id, { force: true })
  expect(presentation).not.toHaveBeenCalled()
  await playback.resize(10, 10)
  expect(presentation).toHaveBeenCalledExactlyOnceWith(id, { action: 'resize', pixelWidth: 10, pixelHeight: 10 })
  await playback.stop()
  const calls = presentationFrame.mock.calls.length
  await new Promise(resolve => setTimeout(resolve, 40))
  expect(presentationFrame).toHaveBeenCalledTimes(calls)
  expect(failure).not.toHaveBeenCalled()
  await session.close()
})
