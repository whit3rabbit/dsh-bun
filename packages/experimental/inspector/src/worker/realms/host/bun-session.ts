/** Host inspector session over Bun's CDP WebSocket, for the methods `node:inspector` does not implement on Bun. */

import { WebSocket, type RawData } from 'ws'
import { isPlainObject } from '../../../shared/json.ts'
import { InspectorError } from '../../../shared/error.ts'
import type { HostInspectorNotification, NativeInspectorSession } from './bridge.ts'

type Fields = Readonly<Record<string, unknown>>

interface PendingRequest {
  readonly resolve: (result: Fields) => void
  readonly reject: (error: Error) => void
}

/** REPL transform of `Bun.Transpiler`; the installed Bun types omit `replMode`. */
type ReplTranspiler = new (options: { loader: 'ts'; replMode: true }) => { transformSync(code: string): string }

const RETURN_RECEIVER = 'function () { return this }'

/** The transform ends every asynchronous evaluation with this call. */
const ASYNC_REPL_END = /\}\)\(\);\s*$/
/** Settles a failed evaluation as a value: Bun reports a rejection its inspector awaits as unhandled, which can end the Host. */
const SETTLE_REJECTION = '})().then(undefined, (error) => ({ rejected: true, error }))'
const UNWRAP_RESULT = 'function () { if (this.rejected === true) throw this.error; return this.value }'

/**
 * One connection to the inspector the Host opened with `inspector.open()`.
 *
 * Bun answers most of the protocol itself. This session adds what the Worker relies on and Bun leaves out: the default
 * mark of the execution context, `Runtime.awaitPromise`, and top-level `await` in REPL evaluations. It refuses
 * `throwOnSideEffect`, which Bun ignores, because DevTools uses it to evaluate an expression while it is being typed.
 */
export class BunInspectorSession implements NativeInspectorSession {
  private readonly listeners = new Set<(message: HostInspectorNotification) => void>()
  private readonly pending = new Map<number, PendingRequest>()
  private readonly unsent: string[] = []
  private socket: WebSocket | undefined
  private failure: Error | undefined
  private nextId = 0

  /**
   * @param url - Loopback WebSocket URL of the Host inspector.
   */
  constructor(private readonly url: string) {}

  connectToMainThread(): void {
    const socket = new WebSocket(this.url)
    this.socket = socket
    socket.on('open', () => {
      for (const frame of this.unsent.splice(0)) socket.send(frame)
    })
    socket.on('message', (data) => { this.receive(data) })
    socket.on('error', (error) => { this.fail(error) })
    socket.on('close', () => { this.fail(unavailable('the inspector connection closed')) })
  }

  disconnect(): void {
    this.fail(unavailable('the inspector session is closed'))
    this.listeners.clear()
    this.socket?.close()
  }

  on(event: 'inspectorNotification', listener: (message: HostInspectorNotification) => void): this {
    void event
    this.listeners.add(listener)
    return this
  }

  post(method: string, params: Fields | undefined, callback: (error: Error | null, result?: Fields) => void): void {
    void this.dispatch(method, params ?? {}).then(
      (result) => { callback(null, result) },
      (error: unknown) => { callback(error instanceof Error ? error : new Error(String(error))) },
    )
  }

  private dispatch(method: string, params: Fields): Promise<Fields> {
    if (params.throwOnSideEffect === true) {
      return Promise.reject(new InspectorError(
        'Side-effect-free evaluation is not available on Bun',
        'INSPECTOR_UNSUPPORTED_ON_BUN',
      ))
    }
    if (method === 'Runtime.awaitPromise') {
      const { promiseObjectId, ...rest } = params
      return this.send('Runtime.callFunctionOn', {
        ...rest, objectId: promiseObjectId, functionDeclaration: RETURN_RECEIVER, awaitPromise: true,
      })
    }
    if (method === 'Runtime.evaluate' && params.replMode === true && typeof params.expression === 'string') {
      const expression = asyncReplExpression(params.expression)
      if (expression !== undefined) return this.evaluateAsync(expression, params)
    }
    return this.send(method, params)
  }

  private async evaluateAsync(expression: string, params: Fields): Promise<Fields> {
    const { returnByValue, generatePreview, ...rest } = params
    const wrapped = await this.send('Runtime.evaluate', { ...rest, expression, awaitPromise: true })
    const objectId = isPlainObject(wrapped.result) ? wrapped.result.objectId : undefined
    if (wrapped.exceptionDetails !== undefined || objectId === undefined) return wrapped
    try {
      return await this.send('Runtime.callFunctionOn', {
        objectId, functionDeclaration: UNWRAP_RESULT, returnByValue, generatePreview, objectGroup: params.objectGroup,
      })
    } finally {
      this.send('Runtime.releaseObject', { objectId }).catch(() => {
        // Only a closed connection rejects here, and closing it releases the object.
      })
    }
  }

  private send(method: string, params: Fields): Promise<Fields> {
    if (this.failure !== undefined) return Promise.reject(this.failure)
    const socket = this.socket
    if (socket === undefined) return Promise.reject(unavailable('the inspector session is not connected'))
    return new Promise((resolve, reject) => {
      const id = ++this.nextId
      this.pending.set(id, { resolve, reject })
      const frame = JSON.stringify({ id, method, params })
      if (socket.readyState === WebSocket.OPEN) socket.send(frame)
      else this.unsent.push(frame)
    })
  }

  private receive(data: RawData): void {
    const message: unknown = JSON.parse(rawText(data))
    if (!isPlainObject(message)) return
    if (typeof message.id === 'number') {
      const request = this.pending.get(message.id)
      this.pending.delete(message.id)
      if (request === undefined) return
      if (isPlainObject(message.error)) request.reject(new Error(String(message.error.message)))
      else request.resolve(isPlainObject(message.result) ? message.result : {})
      return
    }
    if (typeof message.method !== 'string') return
    const params = isPlainObject(message.params) ? message.params : {}
    const notification = { method: message.method, params: markDefaultContext(message.method, params) }
    for (const listener of [...this.listeners]) listener(notification)
  }

  private fail(error: Error): void {
    this.failure ??= error
    this.unsent.length = 0
    for (const request of this.pending.values()) request.reject(this.failure)
    this.pending.clear()
  }
}

/** Bun reports only the main context and leaves out the `auxData` that marks it as the default. */
function markDefaultContext(method: string, params: Fields): Fields {
  if (method !== 'Runtime.executionContextCreated' || !isPlainObject(params.context)) return params
  if (params.context.auxData !== undefined) return params
  return { ...params, context: { ...params.context, auxData: { isDefault: true } } }
}

/**
 * Rewrite a REPL expression that uses top-level `await`, which Bun's evaluator parses as a syntax error.
 * @param expression - Source text typed into the Console.
 * @returns An expression that resolves to `{ value }`, to `{ rejected, error }`, or to nothing when the source has no
 *   result; `undefined` when Bun can evaluate the source unchanged.
 */
function asyncReplExpression(expression: string): string | undefined {
  if (!/\bawait\b/.test(expression)) return undefined
  const { Bun: bun } = globalThis as { Bun?: { Transpiler: ReplTranspiler } }
  if (bun === undefined) return undefined
  try {
    const code = new bun.Transpiler({ loader: 'ts', replMode: true }).transformSync(expression)
    return code.includes('(async () =>') ? code.replace(ASYNC_REPL_END, SETTLE_REJECTION) : undefined
  } catch (_syntaxError) {
    // The unchanged source reports the syntax error with its own position.
    return undefined
  }
}

function unavailable(reason: string): Error {
  return new InspectorError(`Host inspector is unavailable: ${reason}`, 'INSPECTOR_HOST_UNAVAILABLE')
}

function rawText(data: RawData): string {
  const bytes = data instanceof ArrayBuffer ? Buffer.from(data) : Array.isArray(data) ? Buffer.concat(data) : data
  return bytes.toString('utf8')
}
