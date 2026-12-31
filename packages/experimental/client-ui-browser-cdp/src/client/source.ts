/** The browser of one Session, streamed from the Host while something reads it. */

import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { BrowserView } from '../types.ts'

/** What the panel reads; `view` is null until the first state arrives. */
export interface BrowserSnapshot {
  readonly view: BrowserView | null
}

/** One open Host stream. */
export interface BrowserStream extends AsyncIterable<BrowserView> {
  dispose: () => void
}

/** Pause before a stream that ended is opened again. The Host ends it when the browser plugin restarts. */
const REOPEN_MS = 1_000

/** What a source needs from the transport. */
export interface BrowserSourceDeps {
  /**
   * @param signal - ends the stream.
   * @returns the Host stream.
   */
  readonly open: (signal: AbortSignal) => BrowserStream
  /**
   * @param listener - called after the transport connected again, which ended the open stream.
   * @returns the unsubscribe function.
   */
  readonly subscribeReset: (listener: () => void) => () => void
  /** Called when the last subscriber leaves so callers can evict cached per-session entries. */
  readonly onIdle?: () => void
}

/**
 * Share one Host stream among all readers of a Session. The first reader opens it and the last one closes it.
 * @param deps - transport.
 * @returns the observable.
 */
export function createBrowserSource(deps: BrowserSourceDeps): HostObservable<BrowserSnapshot> {
  let snapshot: BrowserSnapshot = { view: null }
  const readers = new Set<() => void>()
  let reading: AbortController | undefined
  let stopReset: (() => void) | undefined
  let reopen: ReturnType<typeof setTimeout> | undefined
  const publish = (view: BrowserView | null): void => {
    snapshot = { view }
    for (const reader of [...readers]) reader()
  }
  const read = async (signal: AbortSignal): Promise<void> => {
    const stream = deps.open(signal)
    signal.addEventListener('abort', () => { stream.dispose() }, { once: true })
    for await (const view of stream) {
      if (signal.aborted) return
      publish(view)
    }
  }
  const begin = (): void => {
    clearTimeout(reopen)
    reading?.abort()
    const lifetime = reading = new AbortController()
    void (async () => {
      try {
        await read(lifetime.signal)
      } catch (_ended) {
        // A failed stream leaves nothing to show until the next one opens.
      }
      if (lifetime.signal.aborted) return
      reopen = setTimeout(begin, REOPEN_MS)
      publish(null)
    })()
  }
  return {
    getSnapshot: () => snapshot,
    subscribe(reader) {
      readers.add(reader)
      if (readers.size === 1) {
        stopReset = deps.subscribeReset(begin)
        begin()
      }
      return () => {
        if (!readers.delete(reader) || readers.size > 0) return
        stopReset?.()
        clearTimeout(reopen)
        reading?.abort()
        // The next reader must not see tabs that closed meanwhile.
        snapshot = { view: null }
        deps.onIdle?.()
      }
    },
  }
}
