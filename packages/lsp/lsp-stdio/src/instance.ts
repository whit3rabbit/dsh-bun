/**
 * One language-server instance: a connection plus the initialize handshake, the serialized abortable
 * query queue, the transient `didOpen`→request→`didClose` lifecycle, and bounded teardown. One
 * instance owns one `(provider id, canonical workspace)` process. Queries serialize through a single
 * queue so a cancellation that fails to stop the server can terminate it without killing unrelated
 * work; distinct instances run in parallel.
 * @module @deepseek-ai/dsh-lsp-stdio/instance
 */

import { LspError } from '@deepseek-ai/dsh-lsp'
import type {
  LspDiagnostic,
  LspFileChange,
  LspFileEdits,
  LspOperation,
  LspProviderQuery,
  LspQueryResult,
  LspRenameRequest,
} from '@deepseek-ai/dsh-lsp'
import { deadline } from '@deepseek-ai/dsh-timeout'
import { abortable, abortError } from './abort.ts'
import { LspConnection } from './connection.ts'
import type { ConnectionSpawner, ConnectionSpec, ConnectionWriter } from './connection.ts'
import type { HostSource } from './host.ts'
import type { WireServerCapabilities } from './protocol.ts'
import {
  initializeCapabilities,
  negotiatePositionEncoding,
  normalizeDiagnosticReport,
  normalizeDiagnostics,
  normalizeHover,
  normalizeLocations,
  normalizeWorkspaceEdit,
  requestMethod,
  supportsCapability,
  supportsOperation,
  supportsTransientOpen,
} from './translate.ts'

/** Everything an instance needs beyond the connection spec. */
export interface InstanceSpec extends ConnectionSpec {
  /** Canonical workspace file URI supplied by the filesystem provider. */
  readonly workspaceUri: string
  /** Static `initialize` options forwarded to the server. */
  readonly initializationOptions: unknown
  /** Graceful `shutdown`/`exit` budget before escalation (ms). */
  readonly shutdownTimeoutMs: number
}

/**
 * A single initialized server process. Not exported as a provider — the provider single-flights and
 * pools these. `query()` serializes; `dispose()` rejects queued work and tears the process down.
 */
export class LspInstance {
  private readonly connection: LspConnection
  /** The serialization tail: each query awaits the prior one, so lifecycles never interleave. */
  private queue: Promise<unknown> = Promise.resolve()
  private disposed = false
  /** The version of the latest `didOpen`. Never reused, so a report names the text it is about. */
  private version = 0
  /** The one teardown transaction shared by abort, failure, and explicit disposal. */
  private teardownPromise: Promise<void> | undefined
  /** Set once the process closes, so the pool can synchronously skip a dead instance. */
  private processClosed = false
  /** The server's negotiated capabilities once `initialize` succeeds; a failed handshake rejects every query. */
  private readonly ready: Promise<WireServerCapabilities>

  /**
   * @param spec - the launch, initialize, and teardown parameters.
   * @param spawner - the subprocess seam's spawn function.
   * @param writer - optional connection writer used by transport conformance tests.
   */
  constructor(private readonly spec: InstanceSpec, spawner: ConnectionSpawner, writer?: ConnectionWriter) {
    this.connection = new LspConnection(spec, spawner, (method, params) => this.answerServerRequest(method, params), writer)
    this.ready = this.initialize()
    // A handshake rejection must not surface as an unhandled rejection before the first query awaits
    // it; queries attach the real handler.
    this.ready.catch(() => {})
    void this.connection.closed.then(() => { this.processClosed = true })
  }

  /** Synchronous liveness check: true once the process has closed or the instance was disposed. */
  get dead(): boolean {
    return this.processClosed || this.disposed || this.connection.failed
  }

  /**
   * Test whether a caught query error came from this instance's transport.
   * @param error - error caught by the provider.
   * @returns `true` only for the connection's retained fatal transport cause.
   */
  isTransportFailure(error: unknown): boolean {
    return this.connection.failedWith(error)
  }

  /**
   * Run one query through the serialized queue.
   * @param request - the resolved provider query.
   * @param source - the pre-validated, already-read host source (the provider reads before spawning).
   * @param signal - optional cancellation for this query's full lifecycle.
   * @returns the normalized result.
   */
  query(request: LspProviderQuery, source: HostSource, signal?: AbortSignal): Promise<LspQueryResult> {
    const { operation, position } = request
    return this.serialize(signal, () => this.withDocument(request.languageId, source, signal, (capabilities) => {
      if (!supportsOperation(capabilities, operation)) throw unsupported(operation)
    }, async (textDocument) => {
      const payload = await this.sendRequest(requestMethod(operation), {
        textDocument,
        position: { line: position.line, character: position.character },
        // findReferences always includes declarations: the caller gets no flag and impact analysis
        // never omits the defining site.
        ...(operation === 'findReferences' ? { context: { includeDeclaration: true } } : {}),
      }, signal)
      return this.normalize(operation, payload)
    }))
  }

  /**
   * Report the problems in one document through the serialized queue. A server that supports pulling is
   * asked. Any other publishes a report after `didOpen`, and only one that names this open's version
   * counts: servers also publish an empty, unversioned report when a document closes, which would
   * otherwise pass for "no problems" in the next one.
   * @param languageId - the document's language id.
   * @param source - the pre-validated, already-read host source.
   * @param signal - optional cancellation; bounds the wait for a server that never publishes.
   * @returns the normalized diagnostics.
   */
  diagnose(languageId: string, source: HostSource, signal?: AbortSignal): Promise<LspDiagnostic[]> {
    return this.serialize(signal, async () => {
      const version = this.version + 1
      const published = this.connection.waitForNotification('textDocument/publishDiagnostics',
        params => (params as { version?: unknown } | null)?.version === version)
      try {
        return await this.withDocument(languageId, source, signal, () => {}, async (textDocument, capabilities) => {
          if (supportsCapability(capabilities.diagnosticProvider)) {
            return normalizeDiagnosticReport(await this.sendRequest('textDocument/diagnostic', { textDocument }, signal))
          }
          return normalizeDiagnostics((await abortable(published.params, signal) as { diagnostics?: unknown }).diagnostics)
        })
      } finally {
        published.stop()
      }
    })
  }

  /**
   * Ask for the edits that rename a symbol, through the serialized queue.
   * @param request - the symbol, its new name, and the document's language id.
   * @param source - the pre-validated, already-read host source.
   * @param signal - optional cancellation.
   * @returns the proposed edits by file.
   */
  rename(request: LspRenameRequest & { readonly languageId: string }, source: HostSource, signal?: AbortSignal): Promise<LspFileEdits[]> {
    const { position, newName } = request
    return this.serialize(signal, () => this.withDocument(request.languageId, source, signal, (capabilities) => {
      if (!supportsCapability(capabilities.renameProvider)) throw unsupported('rename')
    }, async textDocument => normalizeWorkspaceEdit(await this.sendRequest('textDocument/rename', {
      textDocument, position: { line: position.line, character: position.character }, newName,
    }, signal))))
  }

  /**
   * Tell the server about files that changed on disk, after the queries already queued. A failure is
   * not reported: the next query meets the same broken server and replaces it, and a new server reads
   * the files anew.
   * @param changes - the changed files.
   * @param signal - optional cancellation.
   */
  filesChanged(changes: readonly LspFileChange[], signal?: AbortSignal): Promise<void> {
    return this.serialize(signal, async () => {
      try {
        await abortable(this.ready, signal)
        await abortable(this.connection.notify('workspace/didChangeWatchedFiles', {
          changes: changes.map(({ uri, type }) => ({ uri, type: FILE_CHANGE_TYPES[type] })),
        }), signal)
      } catch (error) {
        if (signal?.aborted) throw error
      }
    })
  }

  /** Run one document lifecycle at a time, and report a transport failure by its settled cause. */
  private serialize<T>(signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
    // Serialize behind prior work, but observe abort DURING the queue wait too: if an earlier query
    // hangs (e.g. a signal-less service caller), a later tool's timeout must still be able to give up
    // rather than block on the shared tail forever.
    const run = abortable(this.queue, signal)
      .then(work)
      .catch(async (error: unknown) => {
        if (!this.isTransportFailure(error)) throw error
        await this.awaitTeardownAttempt()
        throw this.connection.settledFailure(error)
      })
    // Keep the tail alive regardless of this query's outcome so the next caller still serializes. The
    // tail follows the ACTUAL prior work (this.queue), not the abortable view, so a caller giving up
    // on the wait does not deserialize the queue.
    this.queue = this.queue.then(() => run).then(() => undefined, () => undefined)
    return run
  }

  private async initialize(): Promise<WireServerCapabilities> {
    const initializeResult = await this.connection.request('initialize', {
      // A subprocess provider may run in another PID namespace or machine;
      // the host PID would let the server monitor an unrelated process.
      processId: null,
      rootUri: this.spec.workspaceUri,
      workspaceFolders: [{ uri: this.spec.workspaceUri, name: 'workspace' }],
      capabilities: CLIENT_CAPABILITIES,
      initializationOptions: this.spec.initializationOptions,
    })
    const capabilities = initializeCapabilities(initializeResult)
    // An omitted encoding defaults to utf-16; any other value is a protocol error we reject here.
    negotiatePositionEncoding(capabilities.positionEncoding)
    await this.connection.notify('initialized', {})
    return capabilities
  }

  /**
   * Open the document, let `use` work with it, and close it again.
   * @param languageId - the document's language id.
   * @param source - the text to open.
   * @param signal - optional cancellation for the full lifecycle.
   * @param check - throws when the server lacks what `use` needs, before the document opens.
   * @param use - sends the request about the open document.
   */
  private async withDocument<T>(
    languageId: string,
    source: HostSource,
    signal: AbortSignal | undefined,
    check: (capabilities: WireServerCapabilities) => void,
    use: (textDocument: { uri: string }, capabilities: WireServerCapabilities) => Promise<T>,
  ): Promise<T> {
    if (this.disposed) throw new LspError('LSP instance was disposed', 'LSP_DISPOSED')
    /* v8 ignore next -- the abortable queue wait rejects a pre-aborted signal before this runs; this is a belt-and-suspenders guard. */
    if (signal?.aborted) throw abortError(signal)
    // Observe abort during the handshake wait, and never pool a poisoned instance: if the wait ends
    // in failure — an abort on a still-pending handshake, OR `initialize` rejecting (utf-8
    // negotiation, malformed result) without the process exiting — tear the instance down so a
    // permanently-rejecting/pending `ready` can't make every later query for this workspace fail.
    let capabilities: WireServerCapabilities
    try {
      capabilities = await abortable(this.ready, signal)
    } catch (error) {
      if (!this.dead) {
        await this.awaitTeardownAttempt()
      }
      throw error
    }
    check(capabilities)
    if (!supportsTransientOpen(capabilities.textDocumentSync)) {
      throw new LspError('server does not support the transient textDocument/didOpen this host requires', 'LSP_UNSUPPORTED_OPERATION')
    }

    const uri = source.fileUrl
    let opened = false
    try {
      /* v8 ignore next -- guards an abort landing between the ready wait and didOpen; not deterministically reproducible. */
      if (signal?.aborted) throw abortError(signal)
      try {
        await abortable(this.connection.notify('textDocument/didOpen', {
          textDocument: { uri, languageId, version: ++this.version, text: source.text },
        }), signal)
      } catch (error) {
        // A canceled backpressured write or failed stdin leaves the protocol stream unusable before
        // `opened` can arm the didClose cleanup. Teardown here makes the pool evict the instance.
        await this.awaitTeardownAttempt()
        throw error
      }
      opened = true
      return await use({ uri }, capabilities)
    } finally {
      // A disposed or closed instance (e.g. an aborted request whose server ignored
      // `$/cancelRequest`) is already tearing down; sending didClose would race that teardown and let
      // the next queued query's document lifecycle overlap the still-active request.
      if (opened && !this.dead) {
        try {
          await this.connection.notify('textDocument/didClose', { textDocument: { uri } })
        } catch (_closeFailure: unknown) {
          // A close-write failure does not replace the settled result/error, but the instance can no
          // longer be trusted. The provider re-awaits this teardown and owns failure reporting.
          await this.awaitTeardownAttempt()
        }
      }
    }
  }

  private async sendRequest(method: string, params: unknown, signal?: AbortSignal): Promise<unknown> {
    const requestId = this.connection.peekNextId()
    const send = this.connection.request(method, params)
    if (signal === undefined) return send
    return this.raceAbort(send, requestId, signal)
  }

  /**
   * Race a pending request against abort. On abort, send `$/cancelRequest` and give the server a
   * bounded grace to acknowledge; if it does not settle in time, invalidate and tear down the
   * instance so the still-active request cannot overlap the next queued query's document lifecycle.
   */
  private async raceAbort(send: Promise<unknown>, requestId: number, signal: AbortSignal): Promise<unknown> {
    try {
      return await abortable(send, signal)
    } catch (error) {
      if (!signal.aborted) throw error
      this.connection.cancel(requestId)
      // Wait, bounded, for the server to honor the cancellation. If it does not, the request is still
      // running: terminate the instance (disposal awaits process close) so nothing outlives the query.
      const grace = deadline(undefined, this.spec.killGraceMs, 'LSP_CANCEL_GRACE')
      try {
        // `settled` is true if the request finished (either outcome) before the grace elapsed.
        const settled = await Promise.race([
          send.then(markSettled, markSettled),
          new Promise<boolean>((resolve) => {
            /* v8 ignore next -- the cancel-grace deadline signal is freshly armed and not yet aborted here; defensive. */
            if (grace.signal.aborted) { resolve(false); return }
            grace.signal.addEventListener('abort', () => { resolve(false) }, { once: true })
          }),
        ])
        if (!settled) await this.awaitTeardownAttempt()
      } finally {
        grace[Symbol.dispose]()
      }
      throw error
    }
  }

  private normalize(operation: LspOperation, payload: unknown): LspQueryResult {
    if (operation === 'hover') {
      return { kind: 'hover', hover: normalizeHover(payload) }
    }
    // The filesystem provider owns URI syntax for the execution platform, which may differ from the
    // harness host. Preserve that coordinate through rendering instead of reparsing `spec.cwd` there.
    return { kind: 'locations', locations: normalizeLocations(payload), resolvedWorkspaceUri: this.spec.workspaceUri }
  }

  private answerServerRequest(method: string, params: unknown): Promise<unknown> {
    if (method === 'workspace/configuration') {
      // Answer every requested item with the one static configuration value.
      const record = params as { items?: unknown[] } | null
      /* v8 ignore next -- a configuration request always carries an items array; the empty fallback is defensive. */
      const items = Array.isArray(record?.items) ? record.items : []
      return Promise.resolve(items.map(() => this.spec.configuration))
    }
    if (LIFECYCLE_NOOP_METHODS.has(method)) {
      // Accept lifecycle bookkeeping requests with an empty result; we register nothing dynamic.
      return Promise.resolve(null)
    }
    if (method === 'workspace/applyEdit') {
      // This host never applies edits or runs commands.
      return Promise.reject(new Error('workspace/applyEdit is not permitted by this host'))
    }
    return Promise.reject(new Error(`unsupported server request: ${method}`))
  }

  /**
   * Reject queued work, attempt graceful `shutdown`/`exit`, then escalate SIGTERM→SIGKILL, awaiting
   * process close so nothing outlives disposal.
   */
  async dispose(): Promise<void> {
    await this.startTeardown()
  }

  /** Publish disposal once and make every caller await the same quiescence boundary. */
  private startTeardown(): Promise<void> {
    this.disposed = true
    this.teardownPromise ??= this.tearDown()
    return this.teardownPromise
  }

  /** Await teardown while leaving its memoized failure for provider-level finalization. */
  private async awaitTeardownAttempt(): Promise<void> {
    try {
      await this.startTeardown()
    } catch (_teardownFailure: unknown) {
      // LocalLspProvider re-awaits the same teardown and combines it with the query outcome.
    }
  }

  private async tearDown(): Promise<void> {
    const shutdownDeadline = deadline(undefined, this.spec.shutdownTimeoutMs, 'LSP_SHUTDOWN')
    try {
      await this.gracefulShutdown(shutdownDeadline.signal)
    } catch (_gracefulShutdownFailed) {
      // Graceful shutdown failed or timed out; managed-range cleanup below remains authoritative.
    } finally {
      shutdownDeadline[Symbol.dispose]()
    }
    await this.forceTerminate()
  }

  /** Best-effort LSP `shutdown`/`exit`, including process close, bounded by `signal`. */
  private async gracefulShutdown(signal: AbortSignal): Promise<void> {
    await abortable(this.connection.request('shutdown', null), signal)
    await this.connection.notify('exit', null)
    await abortable(this.connection.closed, signal)
  }

  /**
   * Terminate the provider-managed range, then await the direct server result
   * and whole-range quiescence. The awaits are unbounded on purpose because
   * quiescence, not another timer, is the postcondition disposal owes callers.
   */
  private async forceTerminate(): Promise<void> {
    this.connection.terminate()
    await Promise.all([
      this.connection.closed,
      this.connection.waitForManagedRangeExit(),
    ])
  }
}

/** Server→client request methods this host acknowledges with an empty result (no dynamic registration). */
const LIFECYCLE_NOOP_METHODS = new Set([
  'window/workDoneProgress/create',
  'client/registerCapability',
  'client/unregisterCapability',
])

/** The protocol's `FileChangeType` numbers. */
const FILE_CHANGE_TYPES = { created: 1, changed: 2, deleted: 3 } as const

/** The failure for a capability the server does not advertise. */
function unsupported(operation: string): LspError {
  return new LspError(`server does not support ${operation}`, 'LSP_UNSUPPORTED_OPERATION')
}

/** Mark a settled request in the cancel-grace race (either outcome means the request finished). */
function markSettled(): boolean {
  return true
}

/**
 * The client capabilities advertised at `initialize`: UTF-16 positions, workspace folders and
 * configuration, markdown/plaintext hover, link support for definition/implementation, versioned
 * diagnostics, and rename edits that only change text (file operations need `resourceOperations`). No
 * dynamic registration; the server's returned capabilities are authoritative.
 */
const CLIENT_CAPABILITIES = {
  general: { positionEncodings: ['utf-16'] },
  workspace: { workspaceFolders: true, configuration: true, workspaceEdit: { documentChanges: true } },
  textDocument: {
    synchronization: { dynamicRegistration: false },
    hover: { contentFormat: ['markdown', 'plaintext'] },
    definition: { linkSupport: true },
    implementation: { linkSupport: true },
    references: {},
    rename: {},
    diagnostic: {},
    publishDiagnostics: { versionSupport: true },
  },
} as const
