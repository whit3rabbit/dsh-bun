import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseViewerMessage, Screencast, sendInput } from '../src/live-view.ts'
import type { BrowserTabs, Tab } from '../src/tabs.ts'
import type { BrowserViewerMessage } from '../src/types.ts'

function setup() {
  let emit: ((method: string, params: Record<string, unknown>) => void) | undefined
  const sent: [string, Record<string, unknown>][] = []
  const allowDialogQuestions = vi.fn()
  const tabs = {
    allowDialogQuestions,
    onEvent: (_tab: Tab, listener: typeof emit) => { emit = listener; return () => { emit = undefined } },
    send: vi.fn(async (_tab: Tab, method: string, params: Record<string, unknown> = {}) => { sent.push([method, params]); return {} }),
  } as Partial<BrowserTabs> as BrowserTabs
  const tab = { viewport: { width: 800, height: 600 } } as Tab
  const frame = (text: string, sessionId: number) => emit?.('Page.screencastFrame', { data: Buffer.from(text).toString('base64'), sessionId })
  const acks = () => sent.filter(([method]) => method === 'Page.screencastFrameAck').map(([, params]) => params.sessionId)
  const navigated = (frame: Record<string, unknown>) => emit?.('Page.frameNavigated', { frame })
  return { tabs, tab, allowDialogQuestions, sent, frame, navigated, acks, observed: () => emit !== undefined }
}

describe('Screencast', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('asks for the next picture only after a viewer drew this one', () => {
    const { tabs, tab, sent, frame, acks, observed } = setup()
    const cast = new Screencast(tabs, tab, 70)
    const seen: string[] = []
    const viewer = cast.join((picture) => { seen.push(picture.toString()) })
    expect(sent.at(-1)).toEqual(['Page.startScreencast', { format: 'jpeg', quality: 70 }])
    frame('a', 1)
    expect([seen, acks()]).toEqual([['a'], []])
    viewer.ready()
    viewer.ready()
    expect(acks()).toEqual([1])
    viewer.leave()
    viewer.leave()
    expect(observed()).toBe(false)
    expect(sent.at(-1)).toEqual(['Page.stopScreencast', {}])
    const total = sent.length
    vi.advanceTimersByTime(5_000)
    expect(sent).toHaveLength(total)
  })

  it('asks again with capped backoff until a picture arrives, and once more for each new page', () => {
    const { tabs, tab, sent, frame, navigated } = setup()
    const cast = new Screencast(tabs, tab, 70)
    const requests = () => sent.filter(([method]) => method === 'Page.startScreencast').length
    const viewer = cast.join(() => {})
    expect(requests()).toBe(1)
    vi.advanceTimersByTime(800)
    expect(requests()).toBe(3)
    vi.advanceTimersByTime(60_000)
    expect(requests()).toBe(6)
    frame('a', 1)
    navigated({ parentId: 'top' })
    vi.advanceTimersByTime(5_000)
    expect(requests()).toBe(6)
    navigated({})
    expect(requests()).toBe(7)
    viewer.leave()
    vi.advanceTimersByTime(5_000)
    expect(requests()).toBe(7)
  })

  it('lets a slow viewer skip to the newest picture and shows a late one the last', () => {
    const { tabs, tab, frame, acks } = setup()
    const cast = new Screencast(tabs, tab, 70)
    const fast: string[] = []
    const slow: string[] = []
    const late: string[] = []
    const first = cast.join((picture) => { fast.push(picture.toString()) })
    const second = cast.join((picture) => { slow.push(picture.toString()) })
    for (const [index, name] of ['a', 'b', 'c'].entries()) {
      frame(name, index)
      first.ready()
    }
    expect([fast, slow, acks()]).toEqual([['a', 'b', 'c'], ['a'], [0, 1, 2]])
    second.ready()
    expect(slow).toEqual(['a', 'c'])
    cast.join((picture) => { late.push(picture.toString()) })
    expect(late).toEqual(['c'])
  })

  it('goes on when the viewer that still owed an answer leaves', () => {
    const { tabs, tab, frame, acks } = setup()
    const cast = new Screencast(tabs, tab, 70)
    const gone = cast.join(() => {})
    cast.join(() => {})
    frame('a', 7)
    gone.leave()
    expect(acks()).toEqual([7])
  })
})

describe('viewer messages', () => {
  it('accepts known messages and nothing else', () => {
    expect(parseViewerMessage('{"type":"ready"}')).toEqual({ type: 'ready' })
    expect(parseViewerMessage('{"type":"mouse","event":"down","x":1,"y":2,"button":"left","clicks":1}')).toMatchObject({ event: 'down', button: 'left', buttons: 0 })
    for (const text of ['', '{', 'null', '{}', '{"type":"Page.navigate"}', '{"type":"mouse","event":"down","x":"1","y":2}', '{"type":"key","event":"press","key":"a"}', '{"type":"text"}']) {
      expect(parseViewerMessage(text), text).toBeUndefined()
    }
  })

  it('become browser input inside the page area', () => {
    const { tabs, tab, sent } = setup()
    const mouse = { type: 'mouse', button: 'left', buttons: 1, clicks: 1, modifiers: 0, deltaX: 0, deltaY: 40 } as const
    const key = { type: 'key', code: 'KeyZ', keyCode: 90, text: '' } as const
    const messages: BrowserViewerMessage[] = [
      { type: 'ready' }, { ...mouse, event: 'down', x: -5, y: 9_999 }, { ...mouse, event: 'wheel', x: 3, y: 4 },
      { ...key, event: 'down', key: 'z', modifiers: 0, text: 'z' }, { ...key, event: 'down', key: 'Z', modifiers: 12 }, { ...key, event: 'up', key: 'z', modifiers: 0 },
      { type: 'text', text: 'é' },
    ]
    for (const message of messages) sendInput(tabs, tab, message)
    expect(sent).toMatchObject([
      ['Input.dispatchMouseEvent', { type: 'mousePressed', x: 0, y: 599, button: 'left', clickCount: 1 }],
      ['Input.dispatchMouseEvent', { type: 'mouseWheel', x: 3, y: 4, button: 'none', deltaY: 40 }],
      ['Input.dispatchKeyEvent', { type: 'keyDown', text: 'z', commands: [] }],
      ['Input.dispatchKeyEvent', { type: 'rawKeyDown', commands: ['redo'] }],
      ['Input.dispatchKeyEvent', { type: 'keyUp' }],
      ['Input.insertText', { text: 'é' }],
    ])
  })

  it('start nothing while a dialog blocks the page, but let go of what is held', () => {
    const { tabs, tab, sent, allowDialogQuestions } = setup()
    const mouse = { type: 'mouse', button: 'left', buttons: 1, clicks: 1, modifiers: 0, deltaX: 0, deltaY: 0, x: 1, y: 1 } as const
    sendInput(tabs, tab, { ...mouse, event: 'down' })
    expect(allowDialogQuestions).toHaveBeenCalledOnce()
    tab.openDialog = { settled: Promise.resolve(), end: () => {} }
    sendInput(tabs, tab, { ...mouse, event: 'up' })
    sendInput(tabs, tab, { ...mouse, event: 'down' })
    sendInput(tabs, tab, { type: 'text', text: 'x' })
    sendInput(tabs, tab, { type: 'key', event: 'down', key: 'a', code: 'KeyA', keyCode: 65, modifiers: 0, text: 'a' })
    expect(sent.map(([, params]) => params.type)).toEqual(['mousePressed', 'mouseReleased'])
    expect(allowDialogQuestions).toHaveBeenCalledOnce()
  })
})
