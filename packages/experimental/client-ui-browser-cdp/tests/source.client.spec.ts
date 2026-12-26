import { expect, it, vi } from 'vitest'
import { createBrowserSource, type BrowserStream } from '../src/client/source.ts'
import type { BrowserView } from '../src/types.ts'

const view = (...ids: string[]): BrowserView => ({
  running: true, tabs: ids.map(id => ({ id, url: '', title: '', loading: false, width: 1, height: 1 })),
})
const settle = () => new Promise((resolve) => { setTimeout(resolve, 0) })

function setup() {
  const streams: { push: (view: BrowserView) => void; fail: () => void; signal: AbortSignal; dispose: ReturnType<typeof vi.fn> }[] = []
  let reset: (() => void) | undefined
  const source = createBrowserSource({
    open: (signal): BrowserStream => {
      const { readable, writable } = new TransformStream<BrowserView, BrowserView>()
      const writer = writable.getWriter()
      const dispose = vi.fn()
      streams.push({ push: (value) => { void writer.write(value) }, fail: () => { writer.abort(new Error('lost')).catch(() => {}) }, signal, dispose })
      return Object.assign((async function* () { yield* readable })(), { dispose })
    },
    subscribeReset: (listener) => { reset = listener; return () => { reset = undefined } },
  })
  return { source, streams, reset: () => reset?.(), subscribed: () => reset !== undefined }
}

it('shares one stream and forgets the tabs when nobody reads', async () => {
  const { source, streams, subscribed } = setup()
  const reader = vi.fn()
  const first = source.subscribe(reader)
  const second = source.subscribe(() => {})
  expect(streams).toHaveLength(1)
  streams[0]?.push(view('t1'))
  await settle()
  expect(source.getSnapshot().view?.tabs).toHaveLength(1)
  expect(reader).toHaveBeenCalledTimes(1)
  first()
  first()
  expect(streams[0]?.signal.aborted).toBe(false)
  second()
  expect(streams[0]?.dispose).toHaveBeenCalled()
  expect(subscribed()).toBe(false)
  expect(source.getSnapshot().view).toBeNull()
})

it('opens another stream after a reset, and shows nothing after a failure', async () => {
  const { source, streams, reset } = setup()
  source.subscribe(() => {})
  reset()
  expect(streams[0]?.signal.aborted).toBe(true)
  streams[1]?.push(view('t1'))
  await settle()
  expect(source.getSnapshot().view?.tabs).toHaveLength(1)
  streams[1]?.fail()
  await settle()
  expect(source.getSnapshot().view).toBeNull()
})
