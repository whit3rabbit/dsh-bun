/** One browser per live Agent, started by the first call that needs it, and the people who watch it. @module */

import { homedir } from 'node:os'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SessionResources } from '@deepseek-ai/dsh-experimental-browser-use-runtime'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { requestSiteAccess } from './access.ts'
import { attachBrowser, probeBrowserEndpoint } from './attach.ts'
import { startAddressProxy, type AddressResolver } from './address-proxy.ts'
import type { ResolvedConfig } from './config.ts'
import { findBrowser, isExecutableFile } from './executable.ts'
import { askAboutDialog } from './dialogs.ts'
import { BrowserError } from './error.ts'
import { launchBrowser, type OwnedBrowser } from './launch.ts'
import { Screencast, type Viewer } from './live-view.ts'
import { PageActions } from './page.ts'
import { effectivePort, SitePolicy } from './policy.ts'
import { BrowserTabs, type Tab, type Viewport } from './tabs.ts'
import type { BrowserStatus, BrowserView, EndpointTestResult } from './types.ts'
import { UploadCopies } from './uploads.ts'

/** Size of an image, and the page area it showed. */
export interface ShownImage extends Viewport {
  readonly viewport: Viewport
}

/** A running browser and the operations on it. */
export interface AgentBrowser {
  readonly tabs: BrowserTabs
  readonly page: PageActions
  /** Last image shown to the model, whose pixels its coordinates mean. */
  readonly images: WeakMap<Tab, ShownImage>
  readonly uploads: UploadCopies
}

/** A tab somebody watches. */
export interface ShownTab {
  readonly tabs: BrowserTabs
  readonly tab: Tab
  readonly place: Viewer
}

/** The fields of the Web app's command line that name the harness; other profiles do not provide it. */
interface WebAddresses {
  readonly trustedHosts?: readonly string[]
  readonly publicUrl?: string
}

/** The field of the optional Inspector that names its unauthenticated debugging port. */
interface InspectorPort {
  readonly port?: number
}

/** Every Agent's browser and site policy. */
export class BrowserSessions {
  private readonly policies = new WeakMap<Agent, SitePolicy>()
  private readonly resources: SessionResources<AgentBrowser>
  /** Browsers that run now. A viewer finds them here without starting one. */
  private readonly running = new Map<SessionId, AgentBrowser>()
  /** Idempotent closers for running browsers, so a user can stop one without closing the Session. */
  private readonly stoppers = new Map<SessionId, () => Promise<void>>()
  private readonly watchers = new Map<SessionId, Set<() => void>>()
  /** Last page the agent wrote, kept while somebody watches the Session. */
  private readonly written = new Map<SessionId, { id: number; path: string }>()
  private writes = 0
  /** Ends every browser that started with the current engine settings. */
  private engine = new AbortController()
  private readonly screencasts = new WeakMap<Tab, Screencast>()
  private lastStatus: BrowserStatus | undefined

  /**
   * @param ctx - provider context.
   * @param config - resolved plugin configuration.
   * @param profileRoot - directory for throwaway profiles.
   * @param resolve - name resolution; replaced only by tests.
   */
  constructor(
    private readonly ctx: Context,
    private readonly config: ResolvedConfig,
    private readonly profileRoot: string,
    private readonly resolve?: AddressResolver,
  ) {
    this.resources = new SessionResources<AgentBrowser>(ctx, {
      label: 'browser-cdp', get exclusive() { return config.cdpEndpoint.get() !== '' }, open: (agent, signal) => this.open(agent, signal),
    })
  }

  /**
   * Site policy of an Agent. It exists before the browser does and ends with the Agent.
   * @param agent - live Agent.
   * @returns the Agent's policy.
   */
  policy(agent: Agent): SitePolicy {
    let policy = this.policies.get(agent)
    if (policy === undefined) {
      const { config } = this
      policy = new SitePolicy(
        () => ({
          localOnly: config.localOnly.get(),
          allowLoopbackWithoutPrompt: config.allowLoopbackWithoutPrompt.get(),
          allowedOrigins: config.allowedOrigins.get(),
          blockedOrigins: config.blockedOrigins.get(),
        }),
        () => ({ ports: this.controlPorts(), hosts: this.harnessHosts() }),
      )
      this.policies.set(agent, policy)
    }
    return policy
  }

  /**
   * Get permission for a site, from the user when it is not allowed yet.
   * @param agent - live Agent that will open it.
   * @param url - address on the site.
   * @param request - the agent's own explanation, and whether the user opened the address.
   * @param signal - cancellation.
   * @returns the permitted origin.
   */
  requestAccess(
    agent: Agent, url: string, request: { reason?: string | undefined; byUser: boolean }, signal: AbortSignal,
  ): Promise<string> {
    return requestSiteAccess(this.ctx, {
      timeoutMs: this.config.approvalTimeoutMs, entryId: this.ctx.fiber.entry?.options.id, resolve: this.resolve,
    }, { agent, policy: this.policy(agent), url, ...request, signal })
  }

  /**
   * Use an Agent's browser after its earlier calls finish.
   * @param agent - live Agent.
   * @param signal - cancellation of the call.
   * @param operation - work on the browser.
   * @returns the operation's result.
   */
  run<R>(agent: Agent, signal: AbortSignal, operation: (browser: AgentBrowser, signal: AbortSignal) => Promise<R>): Promise<R> {
    return this.resources.run(agent, signal, operation)
  }

  /**
   * Find the running browser of a Session. It never starts one.
   * @param sessionId - Session to look up.
   * @returns the browser, or undefined.
   */
  peek(sessionId: SessionId): AgentBrowser | undefined {
    return this.running.get(sessionId)
  }

  /**
   * Describe the browser of a Session for viewers.
   * @param sessionId - Session to describe, live or not.
   * @returns its tabs, or none when no browser runs.
   */
  view(sessionId: SessionId): BrowserView {
    const tabs = this.running.get(sessionId)?.tabs
    const page = this.written.get(sessionId)
    const written = page === undefined ? {} : { written: page }
    const availability = this.lastStatus?.available === false ? { available: false } : {}
    if (tabs === undefined) return { running: false, tabs: [], ...availability, ...written }
    const current = tabs.current === undefined ? {} : { current: tabs.current.id }
    return { running: true, ...availability, ...written, ...current, tabs: tabs.views() }
  }

  /**
   * Observe the browser of a Session, also before it starts.
   * @param sessionId - Session to observe.
   * @param listener - called after its browser started or ended, or a tab changed.
   * @returns the disposer.
   */
  watch(sessionId: SessionId, listener: () => void): () => void {
    let listeners = this.watchers.get(sessionId)
    if (listeners === undefined) this.watchers.set(sessionId, listeners = new Set())
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      if (listeners.size > 0 || this.watchers.get(sessionId) !== listeners) return
      this.watchers.delete(sessionId)
      this.written.delete(sessionId)
    }
  }

  /**
   * Show a tab to a person.
   * @param sessionId - Session that owns the browser.
   * @param tabId - tab to show.
   * @param send - receives each JPEG picture.
   * @returns the tab and the person's place, or undefined when it is not open.
   */
  show(sessionId: SessionId, tabId: string, send: (picture: Buffer) => void): ShownTab | undefined {
    const tabs = this.running.get(sessionId)?.tabs
    const tab = tabs?.find(tabId)
    if (tabs === undefined || tab === undefined) return undefined
    let screencast = this.screencasts.get(tab)
    if (screencast === undefined) this.screencasts.set(tab, screencast = new Screencast(tabs, tab, this.config.screencastQuality))
    return { tabs, tab, place: screencast.join(send) }
  }

  /**
   * Tell the people who watch a Session that its agent wrote a page.
   * @param sessionId - Session of the agent.
   * @param path - absolute path of the file.
   */
  wrote(sessionId: SessionId, path: string): void {
    if (!this.watchers.has(sessionId)) return
    this.written.set(sessionId, { id: ++this.writes, path })
    this.changed(sessionId)
  }

  /**
   * Tell whether a call can get a browser.
   * @returns true when one is installed, and when the settings name one: a call that cannot start it reports why.
   */
  async available(): Promise<boolean> {
    const { config } = this
    if (config.cdpEndpoint.get() !== '') {
      this.recordStatus({ available: true, mode: 'cdp', target: config.cdpEndpoint.get() })
      return true
    }
    if (config.executablePath.get() !== '') {
      await this.checkStatus()
      // Keep tools mounted when the user explicitly configured a path; the call reports why it failed.
      return true
    }
    return (await this.checkStatus()).available
  }

  /**
   * Detect the browser status for Settings and the sidebar without starting a browser.
   * @returns availability, mode, target path/endpoint, and any error.
   */
  async checkStatus(): Promise<BrowserStatus> {
    const { config } = this
    const endpoint = config.cdpEndpoint.get()
    let status: BrowserStatus
    if (endpoint !== '') {
      status = { available: true, mode: 'cdp', target: endpoint }
    } else {
      const configured = config.executablePath.get()
      const mode = configured !== '' ? 'executable' : 'auto'
      status = await this.installed().then(
        (target): BrowserStatus => ({ available: true, mode, target }),
        (error: unknown): BrowserStatus => ({
          available: false,
          mode,
          ...configured !== '' ? { target: configured } : {},
          error: error instanceof Error ? error.message : String(error),
        }),
      )
    }
    this.recordStatus(status)
    return status
  }

  /**
   * Probe a local debugging endpoint without attaching a Session or creating tabs.
   * @param endpoint - debugging address to test.
   * @param signal - cancellation.
   * @returns test outcome.
   */
  testEndpoint(endpoint: string, signal: AbortSignal): Promise<EndpointTestResult> {
    return probeBrowserEndpoint(endpoint, this.config.operationTimeoutMs, signal)
  }

  /**
   * Stop the running browser of a Session without closing the Session itself.
   * @param sessionId - Session whose browser should close.
   */
  async stop(sessionId: SessionId): Promise<void> {
    await this.stoppers.get(sessionId)?.()
  }

  private recordStatus(status: BrowserStatus): void {
    const prevAvailable = this.lastStatus?.available
    this.lastStatus = status
    if (prevAvailable !== undefined && prevAvailable !== status.available) {
      for (const id of [...this.watchers.keys()]) this.changed(id)
    }
  }

  /** End every browser, because the settings that choose one changed. The next call of an Agent opens another. */
  restart(): void {
    const { engine } = this
    this.engine = new AbortController()
    engine.abort(new BrowserError('The browser settings changed, which closed the browser. The next browser call opens another with no open tabs.', 'BROWSER_DISCONNECTED'))
  }

  /**
   * End every browser.
   * @returns when all processes exited.
   */
  dispose(): Promise<void> {
    return this.resources.dispose()
  }

  private changed(sessionId: SessionId): void {
    for (const listener of [...this.watchers.get(sessionId) ?? []]) listener()
  }

  /** Ports of this computer that control the agent: the harness, its Inspector, and the browser it is attached to. */
  private controlPorts(): number[] {
    const inspector = this.ctx.get('inspector') as InspectorPort | undefined
    const endpoint = this.config.cdpEndpoint.get()
    const endpointPort = endpoint !== '' && URL.canParse(endpoint) ? effectivePort(new URL(endpoint)) : undefined
    return [this.ctx.get('webServer')?.port, inspector?.port, endpointPort]
      .filter(port => port !== undefined)
  }

  /**
   * Host names that lead to the harness. Read here rather than set by the bundle's configuration, which a profile patch
   * for any other field would replace.
   */
  private harnessHosts(): string[] {
    const startup = this.ctx.get('webStartup') as WebAddresses | undefined
    const { trustedHosts = [], publicUrl } = startup ?? {}
    return [...this.config.harnessHosts, ...trustedHosts, ...publicUrl === undefined ? [] : [new URL(publicUrl).origin]]
  }

  private installed(): Promise<string> {
    return findBrowser(this.config.executablePath.get() || undefined, {
      platform: process.platform, env: process.env, home: homedir(), usable: isExecutableFile,
    })
  }

  /** Start a browser, or attach to the one the settings name. */
  private async acquire(proxyPort: number, signal: AbortSignal): Promise<OwnedBrowser> {
    const { config } = this
    const endpoint = config.cdpEndpoint.get()
    if (endpoint !== '') return await attachBrowser({ endpoint, proxyPort, timeoutMs: config.operationTimeoutMs }, signal)
    return await launchBrowser({
      executable: await this.installed(), profileRoot: this.profileRoot, proxyPort, headless: config.headless.get(),
      disableChromiumSandbox: config.disableChromiumSandbox, timeoutMs: config.operationTimeoutMs,
      shutdownGraceMs: config.shutdownGraceMs,
    }, signal)
  }

  private async open(agent: Agent, ownerSignal: AbortSignal) {
    const { config, engine } = this
    const signal = AbortSignal.any([ownerSignal, engine.signal])
    const policy = this.policy(agent)
    const uploads = new UploadCopies(this.profileRoot)
    const proxy = await startAddressProxy({ policy, connectTimeoutMs: config.operationTimeoutMs, resolve: this.resolve })
    try {
      const browser = await this.acquire(proxy.port, signal)
      let value: AgentBrowser | undefined
      const forget = (): void => {
        if (value === undefined || this.running.get(agent.id) !== value) return
        this.running.delete(agent.id)
        this.stoppers.delete(agent.id)
        this.changed(agent.id)
      }
      const outdated = (): void => { browser.connection.close() }
      void browser.connection.closed.then(() => {
        engine.signal.removeEventListener('abort', outdated)
        forget()
      })
      let closing: Promise<void> | undefined
      const close = (): Promise<void> => closing ??= (async () => {
        forget()
        // A profile that cannot be deleted must not keep the proxy listening.
        try {
          await browser.close()
        } finally {
          await Promise.all([proxy.close(), uploads.dispose()])
        }
      })()
      try {
        const viewport = { width: config.viewportWidth, height: config.viewportHeight }
        const tabs = await BrowserTabs.open(browser.connection, policy, config, viewport, browser.contextId)
        tabs.answerDialogs((dialog, ended) => askAboutDialog(this.ctx, {
          agent, dialog, timeoutMs: config.approvalTimeoutMs, signal: ended,
        }))
        signal.throwIfAborted()
        engine.signal.addEventListener('abort', outdated, { once: true })
        value = { tabs, page: new PageActions(tabs), images: new WeakMap<Tab, ShownImage>(), uploads }
        this.running.set(agent.id, value)
        this.stoppers.set(agent.id, close)
        tabs.onChange(() => { this.changed(agent.id) })
        this.changed(agent.id)
        return { value, close, ended: browser.connection.closed }
      } catch (error: unknown) {
        await browser.close()
        throw error
      }
    } catch (error: unknown) {
      await proxy.close()
      throw error
    }
  }
}
