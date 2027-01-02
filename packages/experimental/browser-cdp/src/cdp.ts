/** Chrome DevTools Protocol client over a message transport. @module */

import type { Readable, Writable } from 'node:stream'
import { BrowserError } from './error.ts'

/** Carries whole protocol messages to and from one browser. */
export interface CdpTransport {
  /** Send one JSON message. */
  send(message: string): void
  /** Install the single receiver of messages and of the closing notice. */
  listen(onMessage: (message: string) => void, onClose: () => void): void
  /** Drop the connection. */
  close(): void
}

/** One protocol event: its method and parameters. */
export type CdpListener = (method: string, params: Record<string, unknown>) => void

/** Where and how long one command may run. */
export interface CdpSendOptions {
  /** Attached target session; omitted for the browser itself. */
  sessionId?: string | undefined
  /** Stops waiting for the answer. The browser may still perform the command. */
  signal?: AbortSignal | undefined
  /** Replaces the connection's default deadline. */
  timeoutMs?: number | undefined
}

/** A deadline that does not run while its session is held. */
class PausableTimer {
  private handle: NodeJS.Timeout | undefined
  private startedAt = 0

  constructor(private left: number, private readonly expire: () => void) {}

  start(): void {
    if (this.handle !== undefined) return
    this.startedAt = Date.now()
    this.handle = setTimeout(this.expire, this.left)
  }

  stop(): void {
    if (this.handle === undefined) return
    clearTimeout(this.handle)
    this.handle = undefined
    this.left = Math.max(0, this.left - (Date.now() - this.startedAt))
  }
}

interface PendingCommand {
  settle: (outcome: { result: Record<string, unknown> } | { error: Error }) => void
}

interface WireMessage {
  id?: number
  method?: string
  params?: Record<string, unknown>
  sessionId?: string
  result?: Record<string, unknown>
  error?: { message?: string }
}

const MAX_PIPE_MESSAGE_BYTES = 256 * 1_024 * 1_024

/**
 * Frame messages with NUL bytes over the two pipes `--remote-debugging-pipe` uses.
 * @param output - the browser's fd 3, which receives commands.
 * @param input - the browser's fd 4, which carries answers and events.
 * @returns the transport; it closes when either pipe does.
 */
export function pipeTransport(output: Writable, input: Readable): CdpTransport {
  let closed = false
  return {
    send(message) { if (!closed) output.write(`${message}\0`) },
    listen(onMessage, onClose) {
      // Screencast frames span many chunks, so parts are joined once, when their terminator arrives.
      let parts: Buffer[] = []
      let buffered = 0
      const close = (): void => {
        if (closed) return
        closed = true
        parts = []
        buffered = 0
        onClose()
      }
      input.on('data', (chunk: Buffer) => {
        let start = 0
        for (let end = chunk.indexOf(0); end !== -1; end = chunk.indexOf(0, start)) {
          const piece = chunk.subarray(start, end)
          buffered += piece.byteLength
          if (buffered > MAX_PIPE_MESSAGE_BYTES) {
            output.destroy()
            input.destroy()
            close()
            return
          }
          parts.push(piece)
          const text = Buffer.concat(parts).toString('utf8')
          parts = []
          buffered = 0
          onMessage(text)
          if (closed) return
          start = end + 1
        }
        if (start < chunk.length) {
          const tail = chunk.subarray(start)
          buffered += tail.byteLength
          if (buffered > MAX_PIPE_MESSAGE_BYTES) {
            output.destroy()
            input.destroy()
            close()
            return
          }
          parts.push(tail)
        }
      })
      for (const stream of [input, output]) {
        stream.on('error', close)
        stream.on('close', close)
      }
      input.on('end', close)
    },
    close() {
      output.destroy()
      input.destroy()
    },
  }
}

/** One protocol connection: numbered commands, target sessions, and events. */
export class CdpConnection {
  private nextId = 0
  private open = true
  private readonly pending = new Map<number, PendingCommand>()
  private readonly listeners = new Map<string | undefined, Set<CdpListener>>()
  private readonly timers = new Map<string | undefined, Set<PausableTimer>>()
  private readonly holds = new Map<string | undefined, number>()
  private readonly closing = Promise.withResolvers<void>()
  /** Resolves when the browser is gone; never rejects. */
  readonly closed: Promise<void> = this.closing.promise

  /**
   * @param transport - connected message transport, owned by this connection.
   * @param defaultTimeoutMs - deadline of a command that sets none.
   */
  constructor(private readonly transport: CdpTransport, private readonly defaultTimeoutMs: number) {
    transport.listen((message) => { this.receive(message) }, () => { this.disconnected() })
  }

  /**
   * Run one command.
   * @param method - protocol method.
   * @param params - its parameters.
   * @param options - target session, cancellation, and deadline.
   * @returns the command's result object.
   * @throws {BrowserError} `CDP_FAILED`, `CDP_TIMEOUT`, or `BROWSER_DISCONNECTED`; rejects with `signal.reason` on cancellation.
   */
  send(method: string, params: Record<string, unknown> = {}, options: CdpSendOptions = {}): Promise<Record<string, unknown>> {
    const { sessionId, signal, timeoutMs = this.defaultTimeoutMs } = options
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted()
      if (!this.open) throw disconnectedError()
      const id = ++this.nextId
      const settle: PendingCommand['settle'] = (outcome) => {
        stopTimer()
        signal?.removeEventListener('abort', aborted)
        this.pending.delete(id)
        if ('error' in outcome) reject(outcome.error)
        else resolve(outcome.result)
      }
      const aborted = (): void => {
        const reason: unknown = signal?.reason
        settle({ error: reason instanceof Error ? reason : new DOMException('browser operation canceled', 'AbortError') })
      }
      const stopTimer = this.timer(sessionId, timeoutMs, () => {
        settle({ error: new BrowserError(`The browser did not answer ${method} within ${timeoutMs} ms`, 'CDP_TIMEOUT') })
      })
      signal?.addEventListener('abort', aborted, { once: true })
      this.pending.set(id, { settle })
      this.transport.send(JSON.stringify({ id, method, params, ...sessionId === undefined ? {} : { sessionId } }))
    })
  }

  /**
   * Run a callback after a delay that does not pass while the session is held.
   * @param sessionId - attached session, or undefined for the browser itself.
   * @param delayMs - time until the callback.
   * @param expire - called once.
   * @returns cancels the callback.
   */
  timer(sessionId: string | undefined, delayMs: number, expire: () => void): () => void {
    let timers = this.timers.get(sessionId)
    if (timers === undefined) this.timers.set(sessionId, timers = new Set())
    const cancel = (): void => {
      timer.stop()
      timers.delete(timer)
      if (timers.size === 0 && this.timers.get(sessionId) === timers) this.timers.delete(sessionId)
    }
    const timer = new PausableTimer(delayMs, () => {
      cancel()
      expire()
    })
    timers.add(timer)
    if (!this.holds.has(sessionId)) timer.start()
    return cancel
  }

  /**
   * Stop the deadlines of a session, because a person decides how long its page stays blocked.
   * @param sessionId - attached session.
   * @returns lets them run on; further calls do nothing.
   */
  hold(sessionId: string): () => void {
    this.holds.set(sessionId, (this.holds.get(sessionId) ?? 0) + 1)
    for (const timer of this.timers.get(sessionId) ?? []) timer.stop()
    let released = false
    return () => {
      if (released) return
      released = true
      const left = (this.holds.get(sessionId) ?? 1) - 1
      if (left > 0) {
        this.holds.set(sessionId, left)
        return
      }
      this.holds.delete(sessionId)
      for (const timer of this.timers.get(sessionId) ?? []) timer.start()
    }
  }

  /**
   * Observe events of one target session, or of the browser itself.
   * @param sessionId - attached session, or undefined for browser events.
   * @param listener - receives every event of that session.
   * @returns the disposer.
   */
  on(sessionId: string | undefined, listener: CdpListener): () => void {
    let set = this.listeners.get(sessionId)
    if (set === undefined) this.listeners.set(sessionId, set = new Set())
    set.add(listener)
    return () => {
      set.delete(listener)
      if (set.size === 0 && this.listeners.get(sessionId) === set) this.listeners.delete(sessionId)
    }
  }

  /** Drop the connection and fail every waiting command. */
  close(): void {
    this.transport.close()
    this.disconnected()
  }

  private receive(text: string): void {
    let message: WireMessage
    try {
      const parsed: unknown = JSON.parse(text)
      if (typeof parsed !== 'object' || parsed === null) throw new SyntaxError('CDP message is not an object')
      message = parsed
    } catch {
      this.close()
      return
    }
    if (message.id !== undefined) {
      const command = this.pending.get(message.id)
      if (message.error === undefined) command?.settle({ result: message.result ?? {} })
      else command?.settle({ error: new BrowserError(message.error.message ?? 'The browser rejected the operation', 'CDP_FAILED') })
      return
    }
    if (message.method === undefined) return
    for (const listener of [...this.listeners.get(message.sessionId) ?? []]) listener(message.method, message.params ?? {})
  }

  private disconnected(): void {
    if (!this.open) return
    this.open = false
    for (const command of [...this.pending.values()]) command.settle({ error: disconnectedError() })
    this.listeners.clear()
    this.closing.resolve()
  }
}

function disconnectedError(): BrowserError {
  return new BrowserError('The browser is no longer running. The next browser call starts a new one with no open tabs.', 'BROWSER_DISCONNECTED')
}
