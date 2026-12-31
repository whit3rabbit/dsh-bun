/**
 * Shares one lazily started language server per provider and canonical workspace. File reads and process
 * launches must target the same host. Disposal unregisters providers and stops their servers.
 * @see [What a query does](../README.md#what-a-query-does)
 * @module @deepseek-ai/dsh-lsp-stdio
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { LspError, type LspProviderId } from '@deepseek-ai/dsh-lsp'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type {
  LspDiagnostic,
  LspFileChange,
  LspFileEdits,
  LspFileRequest,
  LspProvider,
  LspProviderQuery,
  LspQueryResult,
  LspRenameRequest,
} from '@deepseek-ai/dsh-lsp'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import { abortable, abortError } from './abort.ts'
import { canonicalizeWorkspace, readHostSource } from './host.ts'
import type { HostSource, HostWorkspace } from './host.ts'
import { LspInstance } from './instance.ts'
import type { ConnectionSpawner } from './connection.ts'
import type { InstanceSpec } from './instance.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

/** Cordis plugin name for loader diagnostics. */
export const name = 'lsp-stdio'

/** Services required by this plugin. */
export const inject = ['fs', 'lsp', 'subprocess']

const DEFAULT_MAX_MESSAGE_BYTES = 16_000_000
const DEFAULT_MAX_STDERR_BYTES = 1_000_000
const DEFAULT_MAX_DOCUMENT_BYTES = 4_000_000
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 5_000
const DEFAULT_KILL_GRACE_MS = 2_000
/** Longer than a pause between two turns of a session, because a large project takes minutes to load again. */
const DEFAULT_IDLE_TIMEOUT_MS = 30 * 60_000

/** One configured local language server and its host bounds. */
export interface LspLocalServerConfig {
  /** Executable to spawn (absolute, or resolved on PATH at load). */
  command: string
  /** Lowercase leading-dot extension → LSP language id (e.g. `{ '.ts': 'typescript' }`). */
  extensionToLanguage: Record<string, string>
  /** Arguments passed to the executable (no shell). Default `[]`. */
  args?: string[]
  /** Extra env vars merged on top of the scrubbed ambient env. Default `{}`. */
  env?: Record<string, string>
  /** Static `initialize` options forwarded to the server. Default `null`. */
  initializationOptions?: unknown
  /** Static answer to every `workspace/configuration` item. Default `null`. */
  configuration?: unknown
  /** Largest single framed message accepted from the server (bytes). Default 16000000. */
  maxMessageBytes?: number
  /** Largest stderr tail retained for diagnostics (bytes). Default 1000000. */
  maxStderrBytes?: number
  /** Largest source file this host will open (bytes). Default 4000000. */
  maxDocumentBytes?: number
  /** Graceful `shutdown`/`exit` budget before escalation (ms). Default 5000. */
  shutdownTimeoutMs?: number
  /** Request-cancel and SIGTERM→SIGKILL grace (ms). Default 2000. */
  killGraceMs?: number
  /** Time without a request after which a workspace's server is stopped (ms); `0` keeps it. Default 1800000. */
  idleTimeoutMs?: number
}

/** Plugin configuration: provider id → local language-server configuration. */
export interface Config {
  /** Non-empty table of stable provider ids to independent local server configurations. */
  servers: Record<string, LspLocalServerConfig>
}

/** One server config after schemastery fills every default. */
type ResolvedServerConfig = Required<LspLocalServerConfig>
type WorkspaceKey = HostWorkspace['target']['targetKey']

const LspLocalServerConfig: z<LspLocalServerConfig> = z.object({
  command: z.string().required(),
  args: z.array(String).default([]),
  env: z.dict(String).default({}),
  extensionToLanguage: z.dict(String).required(),
  initializationOptions: z.any().default(null),
  configuration: z.any().default(null),
  maxMessageBytes: z.number().default(DEFAULT_MAX_MESSAGE_BYTES),
  maxStderrBytes: z.number().default(DEFAULT_MAX_STDERR_BYTES),
  maxDocumentBytes: z.number().default(DEFAULT_MAX_DOCUMENT_BYTES),
  shutdownTimeoutMs: z.number().max(MAX_TIMER_DELAY_MS).default(DEFAULT_SHUTDOWN_TIMEOUT_MS),
  killGraceMs: z.number().max(MAX_TIMER_DELAY_MS).default(DEFAULT_KILL_GRACE_MS),
  idleTimeoutMs: z.number().min(0).max(MAX_TIMER_DELAY_MS).default(DEFAULT_IDLE_TIMEOUT_MS),
})

export const Config: z<Config> = z.object({
  servers: z.dict(LspLocalServerConfig).required(),
})

/** Propagate teardown failures only after every sibling has settled. */
function throwTeardownFailures(results: readonly PromiseSettledResult<void>[], message: string): void {
  const failures: unknown[] = []
  for (const result of results) {
    if (result.status === 'rejected') failures.push(result.reason)
  }
  if (failures.length === 1) throw failures[0]
  if (failures.length > 1) throw new AggregateError(failures, message)
}

/**
 * A coded query failure whose instance teardown also failed. It keeps the query failure's `name`
 * and `code` so tool results route on the query outcome; `cause` aggregates both failures. It does
 * not keep the query failure's class, so route on `name` and `code`, not `instanceof`.
 */
class LspQueryTeardownError extends HarnessError {
  constructor(query: HarnessError, teardown: unknown, cause: AggregateError) {
    super(`${query.message}; language server teardown also failed: ${messageOf(teardown)}`, query.code, { cause })
    this.name = query.name
  }
}

/**
 * Combine a query failure with the teardown failure of its instance. A `HarnessError` query
 * failure keeps its identity on the combined error; any other query failure has no identity to keep
 * and both surface as an `AggregateError`.
 */
function queryAndTeardownFailure(query: unknown, teardown: unknown): Error {
  const both = new AggregateError([query, teardown], 'LSP operation and teardown failed')
  return query instanceof HarnessError ? new LspQueryTeardownError(query, teardown, both) : both
}

/** Read a thrown value's message for a combined failure report. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Register the configured stdio LSP providers. Resolves every executable at load (after credential
 * scrubbing) before publishing any provider; each process launches lazily on its first matching
 * query.
 * @param ctx - the plugin context carrying `fs`, `lsp`, and `subprocess`.
 * @param config - the resolved plugin configuration (schemastery has filled every default).
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const entries = Object.entries(config.servers)
  if (entries.length === 0) throw new Error('lsp-stdio: servers must contain at least one server')

  const setupAbort = new AbortController()
  const stopSetupCancellation = ctx.on('internal/plugin', (fiber) => {
    // An async plugin callback must observe its own disposal before Cordis can
    // run effect cleanup, because unload otherwise waits for this callback.
    if (fiber === ctx.fiber && fiber.isDisposed) {
      setupAbort.abort(new Error('lsp-stdio setup disposed'))
    }
  })

  // Resolve every server-local setting before registration so a bad later command or bound cannot
  // publish an earlier provider. Registry-level mapping conflicts are rolled back below.
  const providers = await (async () => {
    const lookups = entries.map(async ([providerId, rawConfig]) => {
      if (providerId.trim() === '') throw new Error('lsp-stdio: server ids must be non-empty strings')
      const resolved = rawConfig as ResolvedServerConfig
      validateServerConfig(providerId, resolved)
      const executable = await ctx.subprocess.resolveExecutable(
        resolved.command,
        resolved.env,
        setupAbort.signal,
      )
      setupAbort.signal.throwIfAborted()
      return new LocalLspProvider(
        providerId,
        ctx.fs,
        resolved,
        executable,
        spec => ctx.subprocess.spawn(spec),
        (error) => {
          ctx.logger.warn(`lsp-stdio: stopping the idle server "${providerId}" failed`)
          ctx.logger.warn(error)
        },
      )
    })
    try {
      return await Promise.all(lookups)
    } catch (error: unknown) {
      setupAbort.abort(error)
      await Promise.allSettled(lookups)
      throw error
    } finally {
      stopSetupCancellation()
    }
  })()

  ctx.effect(() => {
    const disposers: Array<() => void> = []
    try {
      for (const provider of providers) disposers.push(ctx.lsp.registerProvider(provider))
    } catch (error) {
      for (const dispose of disposers.reverse()) dispose()
      throw error
    }
    return async () => {
      // Remove every route before process teardown so no new query can enter a draining provider.
      for (const dispose of disposers.reverse()) dispose()
      const results = await Promise.allSettled(providers.map(provider => provider.disposeAll()))
      throwTeardownFailures(results, 'lsp-stdio provider teardown failed')
    }
  }, 'lsp-stdio.registerProviders')
}

/** Validate one resolved server entry before any provider in the table is registered. */
function validateServerConfig(providerId: string, resolved: ResolvedServerConfig): void {
  // Teardown budgets feed `deadline()`, whose `<= 0` is the internal no-timeout sentinel; a
  // nonpositive value would let a server that ignores shutdown hang disposal forever. Fail at load.
  assertTimer(providerId, 'shutdownTimeoutMs', resolved.shutdownTimeoutMs)
  assertTimer(providerId, 'killGraceMs', resolved.killGraceMs)
  if (resolved.idleTimeoutMs !== 0) assertTimer(providerId, 'idleTimeoutMs', resolved.idleTimeoutMs)
  // Byte caps must be positive: a nonpositive stderr cap defeats the retained-tail bound
  // (`slice(-0)` keeps everything), `maxMessageBytes: 0` makes every response fatal, and a bad
  // document cap fails later in the read path instead of at load.
  assertPositiveInteger(providerId, 'maxStderrBytes', resolved.maxStderrBytes)
  assertPositiveInteger(providerId, 'maxMessageBytes', resolved.maxMessageBytes)
  assertPositiveInteger(providerId, 'maxDocumentBytes', resolved.maxDocumentBytes)
}

/** Reject a timer value Node would clamp instead of scheduling as configured. */
function assertTimer(providerId: string, name: string, value: number): void {
  if (!Number.isInteger(value) || value < 1 || value > MAX_TIMER_DELAY_MS) {
    throw new Error(`lsp-stdio: servers.${providerId}.${name} must be a positive integer no greater than ${MAX_TIMER_DELAY_MS}`)
  }
}

/** Reject a nonpositive or non-integer config value at load, so misconfiguration fails loud. */
function assertPositiveInteger(providerId: string, name: string, value: number): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`lsp-stdio: servers.${providerId}.${name} must be a positive integer`)
  }
}

/** A pooled generic provider: one server process per canonical workspace, created on demand. */
class LocalLspProvider implements LspProvider {
  readonly id: LspProviderId
  readonly extensionToLanguage: Readonly<Record<string, string>>
  /** One live instance per stable canonical workspace identity. */
  private readonly instances = new Map<WorkspaceKey, LspInstance>()
  /** The `workspaceRoot` spellings that requests used for each live instance. */
  private readonly roots = new Map<WorkspaceKey, Set<string>>()
  /** The armed idle stop of each workspace whose queue is empty. */
  private readonly idleTimers = new Map<WorkspaceKey, NodeJS.Timeout>()
  private readonly endListeners = new Set<(workspaceRoots: readonly string[]) => void>()
  /** One complete source-read→open→query→close serialization tail per canonical workspace. */
  private readonly queues = new Map<WorkspaceKey, Promise<void>>()
  /** Workspace canonicalizations that have not entered a provider-owned queue yet. */
  private readonly workspaceLookups = new Set<Promise<void>>()
  private readonly lifetime = new AbortController()
  private disposed = false

  constructor(
    providerId: string,
    private readonly fs: Context['fs'],
    private readonly config: ResolvedServerConfig,
    private readonly executable: string,
    private readonly spawner: ConnectionSpawner,
    private readonly reportIdleStopFailure: (error: unknown) => void,
  ) {
    this.id = brandString<LspProviderId>(providerId)
    this.extensionToLanguage = config.extensionToLanguage
  }

  /** Read the disposed flag through a method so a `query()` await cannot narrow it to a literal. */
  private isDisposed(): boolean {
    return this.disposed
  }

  /** Reject work that cannot publish or use a provider-owned instance. */
  private assertActive(signal?: AbortSignal): void {
    /* v8 ignore next -- the seam unregisters this provider before disposal; direct in-flight calls
       exercise the post-await check instead. */
    if (this.isDisposed()) throw new LspError('lsp-stdio provider is disposed', 'LSP_DISPOSED')
    if (signal?.aborted) throw abortError(signal)
  }

  /** Fuse caller cancellation with provider disposal for every filesystem and protocol await. */
  private querySignal(signal?: AbortSignal): AbortSignal {
    return signal === undefined
      ? this.lifetime.signal
      : AbortSignal.any([signal, this.lifetime.signal])
  }

  query(request: LspProviderQuery, signal?: AbortSignal): Promise<LspQueryResult> {
    return this.run(request, signal, (instance, source, querySignal) => instance.query(request, source, querySignal))
  }

  diagnose(request: LspFileRequest & { readonly languageId: string }, signal?: AbortSignal): Promise<readonly LspDiagnostic[]> {
    return this.run(request, signal, (instance, source, querySignal) => instance.diagnose(request.languageId, source, querySignal))
  }

  rename(request: LspRenameRequest & { readonly languageId: string }, signal?: AbortSignal): Promise<readonly LspFileEdits[]> {
    return this.run(request, signal, (instance, source, querySignal) => instance.rename(request, source, querySignal))
  }

  async filesChanged(workspaceRoot: string, changes: readonly LspFileChange[], signal?: AbortSignal): Promise<void> {
    this.assertActive(signal)
    const querySignal = this.querySignal(signal)
    const { target: { targetKey } } = await this.lookUpWorkspace(workspaceRoot, querySignal)
    this.assertActive(querySignal)
    // A server that is not running yet reads the files when it starts.
    await this.enqueue(targetKey, querySignal, async () => { await this.instances.get(targetKey)?.filesChanged(changes, querySignal) })
  }

  onServerEnd(listener: (workspaceRoots: readonly string[]) => void): () => void {
    // Wrapped, so that registering one function twice gives two independent registrations.
    const registration = (workspaceRoots: readonly string[]): void => { listener(workspaceRoots) }
    this.endListeners.add(registration)
    return () => void this.endListeners.delete(registration)
  }

  /** Canonicalize a workspace, visibly to disposal, which waits for it. */
  private async lookUpWorkspace(workspaceRoot: string, signal: AbortSignal): Promise<HostWorkspace> {
    const workspaceResult = canonicalizeWorkspace(this.fs, workspaceRoot, signal)
    const workspaceLookup = workspaceResult.then(() => undefined, () => undefined)
    this.workspaceLookups.add(workspaceLookup)
    try {
      return await workspaceResult
    } finally {
      this.workspaceLookups.delete(workspaceLookup)
    }
  }

  /** Read one source and use it with the workspace's server, replacing a server that died once. */
  private async run<T>(
    request: LspFileRequest,
    signal: AbortSignal | undefined,
    use: (instance: LspInstance, source: HostSource, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    // Honor an already-aborted signal before provider I/O so a canceled request never starts a server.
    this.assertActive(signal)
    const querySignal = this.querySignal(signal)
    const workspace = await this.lookUpWorkspace(request.workspaceRoot, querySignal)
    this.assertActive(querySignal)
    const workspaceKey = workspace.target.targetKey
    return this.enqueue(workspaceKey, querySignal, async () => {
      this.assertActive(querySignal)
      // Read inside the workspace queue but before spawning: a queued query sees current bytes when
      // its turn starts, while an invalid source still cannot leave an idle process pooled.
      const source = await readHostSource(this.fs, request.filePath, workspace, this.config.maxDocumentBytes, querySignal)
      // Disposal may have snapshotted the instance map while host I/O was pending. Re-check before a
      // synchronous get-or-create so every spawned process remains owned by teardown.
      this.assertActive(querySignal)
      let instance = this.instanceFor(workspaceKey, workspace, request.workspaceRoot)
      let canRetryTransport = true
      for (;;) {
        const [queryOutcome] = await Promise.allSettled([
          use(instance, source, querySignal),
        ])
        let teardownOutcome: PromiseSettledResult<void> | undefined
        if (instance.dead) {
          ;[teardownOutcome] = await Promise.allSettled([instance.dispose()])
          // A dead instance is never reusable, even when its final quiescence observation fails.
          this.evictIfCurrent(workspaceKey, instance)
        }
        if (teardownOutcome?.status === 'rejected') {
          if (queryOutcome.status === 'rejected') {
            throw queryAndTeardownFailure(queryOutcome.reason, teardownOutcome.reason)
          }
          throw teardownOutcome.reason
        }
        if (queryOutcome.status === 'fulfilled') return queryOutcome.value
        // A selected child can have died while idle or fail during the next write. Queries are
        // read-only, so replace that transport once and retry transparently after clean disposal.
        if (!canRetryTransport || !instance.isTransportFailure(queryOutcome.reason)) {
          throw queryOutcome.reason
        }
        canRetryTransport = false
        this.assertActive(querySignal)
        instance = this.instanceFor(workspaceKey, workspace, request.workspaceRoot)
      }
    })
  }

  /** Serialize one complete query lifecycle for a canonical workspace. */
  private enqueue<T>(workspace: WorkspaceKey, signal: AbortSignal | undefined, run: () => Promise<T>): Promise<T> {
    clearTimeout(this.idleTimers.get(workspace))
    this.idleTimers.delete(workspace)
    const previous = this.queues.get(workspace) ?? Promise.resolve()
    const result = abortable(previous, signal).then(run)
    // The tail follows the actual prior work even when this caller aborts its wait. It never rejects,
    // so later callers serialize without inheriting an earlier query's outcome.
    const tail = previous.then(() => result).then(() => undefined, () => undefined)
    this.queues.set(workspace, tail)
    void tail.then(() => {
      if (this.queues.get(workspace) !== tail) return
      this.queues.delete(workspace)
      this.stopWhenIdle(workspace)
    })
    return result
  }

  /** Arm the idle stop of a workspace whose queue has just emptied. Its next request disarms it. */
  private stopWhenIdle(workspace: WorkspaceKey): void {
    const instance = this.instances.get(workspace)
    if (instance === undefined || this.config.idleTimeoutMs === 0 || this.isDisposed()) return
    this.idleTimers.set(workspace, setTimeout(() => {
      this.idleTimers.delete(workspace)
      this.evictIfCurrent(workspace, instance)
      // In the queue, so that a new request waits for this process to end and disposal waits for both.
      this.enqueue(workspace, undefined, () => instance.dispose()).catch(this.reportIdleStopFailure)
    }, this.config.idleTimeoutMs))
  }

  /** Return or synchronously publish the one instance for a canonical workspace. */
  private instanceFor(workspaceKey: WorkspaceKey, workspace: HostWorkspace, workspaceRoot: string): LspInstance {
    this.assertActive()
    const existing = this.instances.get(workspaceKey)
    if (existing !== undefined) {
      this.roots.get(workspaceKey)?.add(workspaceRoot)
      return existing
    }
    const created = this.createInstance(workspace)
    this.instances.set(workspaceKey, created)
    this.roots.set(workspaceKey, new Set([workspaceRoot]))
    return created
  }

  /** Drop the slot iff it still contains this instance, and tell the listeners that its server ended. */
  private evictIfCurrent(workspace: WorkspaceKey, instance: LspInstance): void {
    /* v8 ignore next -- mismatch requires another query to replace the slot before this finally runs. */
    if (this.instances.get(workspace) !== instance) return
    this.instances.delete(workspace)
    const roots = [...this.roots.get(workspace) ?? []]
    this.roots.delete(workspace)
    for (const listener of this.endListeners) listener(roots)
  }

  private createInstance(workspace: HostWorkspace): LspInstance {
    const spec: InstanceSpec = {
      command: this.executable,
      args: this.config.args,
      cwd: workspace.canonicalPath,
      workspaceUri: workspace.fileUrl,
      env: this.config.env,
      configuration: this.config.configuration,
      initializationOptions: this.config.initializationOptions,
      maxMessageBytes: this.config.maxMessageBytes,
      maxStderrBytes: this.config.maxStderrBytes,
      shutdownTimeoutMs: this.config.shutdownTimeoutMs,
      killGraceMs: this.config.killGraceMs,
    }
    return new LspInstance(spec, this.spawner)
  }

  /** Dispose every live instance and block further queries. */
  async disposeAll(): Promise<void> {
    this.disposed = true
    this.lifetime.abort(new LspError('lsp-stdio provider is disposed', 'LSP_DISPOSED'))
    const live = [...this.instances.values()]
    const draining = [...this.queues.values()]
    const resolving = [...this.workspaceLookups]
    this.instances.clear()
    this.roots.clear()
    for (const timer of this.idleTimers.values()) clearTimeout(timer)
    this.idleTimers.clear()
    const results = await Promise.allSettled([
      ...live.map(instance => instance.dispose()),
      ...draining,
      ...resolving,
    ])
    this.queues.clear()
    this.workspaceLookups.clear()
    throwTeardownFailures(results, 'lsp-stdio instance teardown failed')
  }
}
